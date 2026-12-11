/**
 * Business catalog: products/services with price and photo, shown to
 * customers from the business chat ("Ask about this" starts a message).
 * Photos follow the business-logo rule: re-checked as a real image and
 * made public, since a catalog is meant to be seen.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db";
import { businessCatalogItems, organizations, PERMISSIONS } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requirePermission, requireRole } from "../../role-middleware";
import { ObjectStorageService } from "../../ai_integrations/object_storage/objectStorage";
import { getObjectAclPolicy, setObjectAclPolicy } from "../../ai_integrations/object_storage/objectAcl";
import { logger } from "../../observability";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ITEMS = 500;

const itemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).optional().nullable(),
  pricePaise: z.number().int().nonnegative().max(1_000_000_000).optional().nullable(),
  // A sale price lower than the price (WhatsApp shows both, the price struck through).
  salePricePaise: z.number().int().nonnegative().max(1_000_000_000).optional().nullable(),
  itemCode: z.string().trim().max(64).optional().nullable().transform((v) => (v === undefined ? undefined : v || null)),
  link: z.string().trim().max(500).optional().nullable()
    .refine((v) => !v || /^https:\/\/\S+\.\S+/.test(v), "The link must start with https://")
    .transform((v) => (v === undefined ? undefined : v || null)),
  imageUrl: z.string().trim().max(2000).optional().nullable(),
  isAvailable: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
  // Section of the catalog; empty = none.
  // undefined = leave as is (edits); "" or null = remove the section.
  collection: z.string().trim().max(40).optional().nullable().transform((v) => (v === undefined ? undefined : v ? v : null)),
});

class CatalogInputError extends Error {}

/** A sale price must be below the price. */
function checkSale(price: number | null | undefined, sale: number | null | undefined) {
  if (sale == null) return;
  if (price == null) throw new CatalogInputError("Add the price before a sale price");
  if (sale >= price) throw new CatalogInputError("The sale price must be lower than the price");
}

async function publishImage(actorUserId: number, objectPath: string | null | undefined): Promise<string | null> {
  if (!objectPath) return null;
  if (!objectPath.startsWith("/objects/") || objectPath.includes("..")) throw new CatalogInputError("Invalid image");
  const file = await new ObjectStorageService().getObjectEntityFile(objectPath);
  const [meta] = await file.getMetadata();
  if (!meta.contentType || !IMAGE_TYPES.includes(meta.contentType)) throw new CatalogInputError("The photo must be a JPEG, PNG, WebP or GIF image");
  if (typeof meta.size === "number" && meta.size > MAX_IMAGE_BYTES) throw new CatalogInputError("The photo is larger than 5 MB");
  const existing = await getObjectAclPolicy(file);
  const { mayClaimUpload } = await import("../../ai_integrations/object_storage/upload-owner");
  // Re-saving an item keeps its own photo; a new photo must be the actor's upload.
  if (existing && existing.owner !== String(actorUserId) && existing.visibility !== "public") throw new CatalogInputError("This photo belongs to someone else");
  if (!existing && !(await mayClaimUpload(objectPath, actorUserId))) throw new CatalogInputError("This photo belongs to someone else");
  if (existing?.visibility === "public") return objectPath;
  await setObjectAclPolicy(file, { owner: String(actorUserId), visibility: "public" });
  return objectPath;
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof CatalogInputError) return res.status(400).json({ success: false, error: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ success: false, error: error.errors.map((e) => e.message).join("; ") });
  logger.error("Catalog", fallback, error instanceof Error ? error : new Error(String(error)));
  return res.status(500).json({ success: false, error: fallback });
}

export async function listCatalog(businessId: number, onlyAvailable: boolean) {
  return db.select().from(businessCatalogItems)
    .where(onlyAvailable ? and(eq(businessCatalogItems.businessId, businessId), eq(businessCatalogItems.isAvailable, true)) : eq(businessCatalogItems.businessId, businessId))
    .orderBy(asc(businessCatalogItems.sortOrder), asc(businessCatalogItems.id));
}

/** Like WhatsApp's multi-product message: up to 30 products in up to 10 sections; a carousel shows 2–10. */
export const MAX_PRODUCTS_PER_CARD = 30;
export const MAX_PRODUCT_SECTIONS = 10;
export const MAX_CAROUSEL_PRODUCTS = 10;

export type ProductMessageOptions = {
  /** Up to 10 titled groups (title up to 24 characters); together at most 30 products. */
  sections?: Array<{ title: string; itemIds: number[] }>;
  /** Optional bold line above (up to 60) and text (up to 1024). */
  header?: string;
  text?: string;
  /** "carousel": swipeable cards, 2–10 products, no sections. */
  layout?: "list" | "carousel";
};

/**
 * A product-card message built from the catalog as it is now: only this
 * business's items, only available ones, in the order asked. Null when none
 * are left (deleted or marked unavailable since).
 */
export async function productCardMessage(businessId: number, itemIds: number[], opts: ProductMessageOptions = {}): Promise<{ content: string; metadata: Record<string, unknown> } | null> {
  const fromSections = (opts.sections ?? []).flatMap((s) => s.itemIds);
  const wanted = Array.from(new Set([...itemIds, ...fromSections].filter((n) => Number.isSafeInteger(n) && n > 0))).slice(0, MAX_PRODUCTS_PER_CARD);
  if (!wanted.length) return null;
  const items = (await listCatalog(businessId, true)).filter((i) => wanted.includes(i.id));
  if (!items.length) return null;
  items.sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));
  const price = (p: number | null) => (p == null ? "price on request" : `₹${(p / 100).toLocaleString("en-IN")}`);
  const priceText = (i: { pricePaise: number | null; salePricePaise: number | null }) =>
    i.salePricePaise != null && i.pricePaise != null ? `${price(i.salePricePaise)} (was ${price(i.pricePaise)})` : price(i.pricePaise);
  const summary = items.length === 1
    ? `🛍️ ${items[0].name} — ${priceText(items[0])}`
    : `🛍️ ${items.length} products: ${items.map((i) => i.name).join(", ")}`.slice(0, 500);
  const content = opts.text?.trim() ? opts.text.trim().slice(0, 1024) : summary;
  const available = new Set(items.map((i) => i.id));
  // Sections keep only items still available; empty sections are dropped (WhatsApp drops unmatched items too).
  const sections = (opts.sections ?? [])
    .map((s) => ({ title: s.title.trim().slice(0, 24), itemIds: s.itemIds.filter((id) => available.has(id)) }))
    .filter((s) => s.itemIds.length > 0);
  return {
    content,
    metadata: {
      products: items.map(({ id, name, description, pricePaise, salePricePaise, itemCode, link, imageUrl }) => ({ id, name, description, pricePaise, salePricePaise, itemCode, link, imageUrl })),
      ...(sections.length ? { productSections: sections } : {}),
      ...(opts.header?.trim() ? { header: opts.header.trim().slice(0, 60) } : {}),
      ...(opts.layout === "carousel" ? { layout: "carousel" } : {}),
    },
  };
}

/** Item ids that don't belong to this business (for validating saved bots). */
export async function foreignOrMissingItems(businessId: number, itemIds: number[]): Promise<number[]> {
  if (!itemIds.length) return [];
  const own = new Set((await listCatalog(businessId, false)).map((i) => i.id));
  return itemIds.filter((id) => !own.has(id));
}

/** Send products: itemIds and/or titled sections (WhatsApp multi-product rules). */
export const productMessageSchema = z.object({
  itemIds: z.array(z.number().int().positive()).max(MAX_PRODUCTS_PER_CARD).optional(),
  sections: z.array(z.object({
    title: z.string().trim().min(1).max(24, "Section titles: up to 24 characters"),
    itemIds: z.array(z.number().int().positive()).min(1).max(MAX_PRODUCTS_PER_CARD),
  })).max(MAX_PRODUCT_SECTIONS, `Up to ${MAX_PRODUCT_SECTIONS} sections`).optional(),
  header: z.string().trim().max(60).optional(),
  text: z.string().trim().max(1024).optional(),
  layout: z.enum(["list", "carousel"]).optional(),
}).superRefine((v, ctx) => {
  const ids = [...(v.itemIds ?? []), ...(v.sections ?? []).flatMap((s) => s.itemIds)];
  const unique = new Set(ids);
  if (unique.size === 0) ctx.addIssue({ code: "custom", message: `Choose 1 to ${MAX_PRODUCTS_PER_CARD} products` });
  if (unique.size > MAX_PRODUCTS_PER_CARD) ctx.addIssue({ code: "custom", message: `Up to ${MAX_PRODUCTS_PER_CARD} products in one message` });
  if (v.layout === "carousel") {
    if (v.sections?.length) ctx.addIssue({ code: "custom", message: "A carousel has no sections" });
    if (unique.size < 2 || unique.size > MAX_CAROUSEL_PRODUCTS) ctx.addIssue({ code: "custom", message: `A carousel shows 2 to ${MAX_CAROUSEL_PRODUCTS} products` });
  }
});

export function registerCatalogRoutes(app: Express): void {
  const view = [requireAuth, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_VIEW)];
  const manage = [requireAuth, requireCompanyAccess("businessId"), requireRole("company_admin", "super_admin")];

  // Business team: the full catalog (agents send items from the inbox).
  app.get("/api/business/:businessId/catalog", ...view, async (req: Request, res: Response) => {
    try {
      res.json({ success: true, items: await listCatalog(Number(req.params.businessId), false) });
    } catch (error) { return fail(res, error, "Failed to load catalog"); }
  });

  app.post("/api/business/:businessId/catalog", ...manage, async (req: Request, res: Response) => {
    try {
      const businessId = Number(req.params.businessId);
      const input = itemSchema.parse(req.body ?? {});
      checkSale(input.pricePaise, input.salePricePaise);
      const existing = await listCatalog(businessId, false);
      if (existing.length >= MAX_ITEMS) throw new CatalogInputError(`A catalog can hold up to ${MAX_ITEMS} items`);
      const [item] = await db.insert(businessCatalogItems).values({
        businessId,
        name: input.name,
        description: input.description ?? null,
        pricePaise: input.pricePaise ?? null,
        salePricePaise: input.salePricePaise ?? null,
        itemCode: input.itemCode ?? null,
        link: input.link ?? null,
        imageUrl: await publishImage(req.user!.id, input.imageUrl),
        isAvailable: input.isAvailable ?? true,
        sortOrder: input.sortOrder ?? existing.length,
        collection: input.collection ?? null,
      }).returning();
      res.status(201).json({ success: true, item });
    } catch (error) { return fail(res, error, "Failed to add item"); }
  });

  app.patch("/api/business/:businessId/catalog/:itemId", ...manage, async (req: Request, res: Response) => {
    try {
      const businessId = Number(req.params.businessId);
      const input = itemSchema.partial().parse(req.body ?? {});
      if (input.pricePaise !== undefined || input.salePricePaise !== undefined) {
        const [cur] = await db.select().from(businessCatalogItems)
          .where(and(eq(businessCatalogItems.id, Number(req.params.itemId)), eq(businessCatalogItems.businessId, businessId)));
        // A new price at or below the old sale price ends the sale (first), then the sale must be below the price.
        if (cur && input.salePricePaise === undefined && input.pricePaise !== undefined && cur.salePricePaise != null && (input.pricePaise == null || cur.salePricePaise >= input.pricePaise)) input.salePricePaise = null;
        if (cur) checkSale(input.pricePaise !== undefined ? input.pricePaise : cur.pricePaise, input.salePricePaise !== undefined ? input.salePricePaise : cur.salePricePaise);
      }
      const patch: Record<string, unknown> = { ...input, updatedAt: new Date() };
      if (input.imageUrl !== undefined) patch.imageUrl = await publishImage(req.user!.id, input.imageUrl);
      const [item] = await db.update(businessCatalogItems).set(patch)
        .where(and(eq(businessCatalogItems.id, Number(req.params.itemId)), eq(businessCatalogItems.businessId, businessId))).returning();
      if (!item) return res.status(404).json({ success: false, error: "Item not found" });
      res.json({ success: true, item });
    } catch (error) { return fail(res, error, "Failed to update item"); }
  });

  app.delete("/api/business/:businessId/catalog/:itemId", ...manage, async (req: Request, res: Response) => {
    try {
      const [item] = await db.delete(businessCatalogItems)
        .where(and(eq(businessCatalogItems.id, Number(req.params.itemId)), eq(businessCatalogItems.businessId, Number(req.params.businessId)))).returning();
      if (!item) return res.status(404).json({ success: false, error: "Item not found" });
      res.json({ success: true });
    } catch (error) { return fail(res, error, "Failed to remove item"); }
  });

  // Team inbox: send product cards into a customer chat (24-hour rule applies, like any typed message).
  app.post("/api/business/:businessId/conversations/:conversationId/products",
    requireAuth, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_SEND), async (req: Request, res: Response) => {
      try {
        const businessId = Number(req.params.businessId);
        const parsed = productMessageSchema.safeParse(req.body ?? {});
        if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? `Choose 1 to ${MAX_PRODUCTS_PER_CARD} products` });
        const d = parsed.data;
        const allIds = [...(d.itemIds ?? []), ...(d.sections ?? []).flatMap((s) => s.itemIds)];
        if ((await foreignOrMissingItems(businessId, allIds)).length) return res.status(400).json({ success: false, error: "Some products aren't in your catalog" });
        const card = await productCardMessage(businessId, d.itemIds ?? [], { sections: d.sections, header: d.header, text: d.text, layout: d.layout });
        if (!card) return res.status(400).json({ success: false, error: "These products are not available right now" });
        const { sendBusinessAgentMessage } = await import("./service");
        const sent = await sendBusinessAgentMessage({
          businessId, businessConversationId: Number(req.params.conversationId), authenticatedUserId: req.user!.id,
          content: card.content, messageType: "product", extraMetadata: card.metadata,
        } as Parameters<typeof sendBusinessAgentMessage>[0]);
        res.status(201).json({ success: true, message: sent.message });
      } catch (error) {
        const name = (error as Error)?.name;
        { const { enforcementErrorBody } = await import("./policy"); const locked = enforcementErrorBody(error); if (locked) return res.status(403).json({ success: false, ...locked }); }
        if (name === "ServiceWindowClosedError") return res.status(409).json({ success: false, code: "SERVICE_WINDOW_CLOSED", error: "The customer hasn't written in the last 24 hours. Send an approved template instead." });
        if (name === "NotFoundError") return res.status(404).json({ success: false, error: "Conversation not found" });
        if (name === "NotYourAssignmentError") return res.status(403).json({ success: false, error: "This conversation is assigned to someone else" });
        return fail(res, error, "Failed to send products");
      }
    });

  // Customer: what this business offers (available items only).
  app.get("/api/messaging/business/:businessId/catalog", requireAuth, async (req: Request, res: Response) => {
    try {
      const businessId = Number(req.params.businessId);
      if (!Number.isInteger(businessId) || businessId <= 0) return res.status(400).json({ success: false, error: "Invalid businessId" });
      const [org] = await db.select({ status: organizations.status, isActive: organizations.isActive }).from(organizations).where(eq(organizations.id, businessId));
      if (!org || org.status !== "approved" || !org.isActive) return res.status(404).json({ success: false, error: "Business not found" });
      const items = await listCatalog(businessId, true);
      const shown = items.map(({ id, name, description, pricePaise, salePricePaise, itemCode, link, imageUrl, collection }) => ({ id, name, description, pricePaise, salePricePaise, itemCode, link, imageUrl, collection }));
      // Sections in catalog order (first appearance), items without one last.
      const collections = Array.from(new Set(shown.map((i) => i.collection).filter((c): c is string => Boolean(c))));
      res.json({ success: true, items: shown, collections });
    } catch (error) { return fail(res, error, "Failed to load catalog"); }
  });
}
