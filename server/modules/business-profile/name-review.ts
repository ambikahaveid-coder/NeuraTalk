/**
 * Business display name review, like WhatsApp Business:
 *
 *   - A new name is checked at once against the display name rules (no
 *     URLs, no emoji, no "WhatsApp"/"NeuraTalk", not only a generic word, no
 *     ALL CAPITALS unless a short form, ...). A name that breaks a rule is
 *     refused with the reason.
 *   - A name that passes waits for a NeuraTalk reviewer. Customers keep
 *     seeing the old name until it is approved.
 *   - Approved: the new name goes live. A business with the blue tick loses
 *     it (the tick vouched for the old name) and can verify again.
 *   - Not approved: the old name stays and the business sees why.
 *   - One request waits at a time; a new one replaces it. The business can
 *     withdraw it.
 *
 * Webhook: account.update { event: DISPLAY_NAME_APPROVED | DISPLAY_NAME_REJECTED }.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db";
import { organizations, users } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requireRole, requireSuperAdmin } from "../../role-middleware";
import { logger } from "../../observability";
import { sendPushNotification } from "../../firebase-admin";

export async function ensureNameReviewTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_name_reviews" (
      "id" serial PRIMARY KEY,
      "business_id" integer NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "old_name" text NOT NULL,
      "new_name" text NOT NULL,
      "status" text NOT NULL DEFAULT 'pending',
      "submitted_by" integer,
      "submitted_at" timestamp NOT NULL DEFAULT now(),
      "decided_by" integer,
      "decided_at" timestamp,
      "reason" text
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_name_reviews_business_idx" ON "business_name_reviews" ("business_id", "submitted_at")`);
  // One waiting request per business.
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "business_name_reviews_one_pending" ON "business_name_reviews" ("business_id") WHERE status = 'pending'`);
}

function rows<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? (result as T[])) || [];
}

function iso(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString();
  const s = v == null ? "" : String(v);
  if (!s) return null;
  return /([zZ]|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s.replace(" ", "T")}Z`;
}

// ---------------------------------------------------------------------------
// Display name rules (checked before a person looks at it)
// ---------------------------------------------------------------------------

/** Words that are only a kind of business, not a business's name. */
const GENERIC_NAMES = new Set([
  "shop", "store", "business", "company", "restaurant", "hotel", "salon", "fashion", "shoes", "clothing", "clothes",
  "pharmacy", "medical", "medicals", "grocery", "kirana", "mobile shop", "mobiles", "travel", "travels", "tours", "bakery",
  "jewellery", "jewelry", "electronics", "online shop", "sale", "offers", "deals", "customer care", "customer support",
  "support", "help", "helpline", "official", "services", "service", "food", "foods", "cafe", "clinic", "hospital",
  "school", "tuition", "boutique", "supermarket", "general store", "agency", "enterprises", "traders",
]);

const RESERVED = /\b(whats\s*app|neura\s*talk|meta|facebook|instagram)\b/i;
const URL_LIKE = /(https?:\/\/|www\.|\.(com|in|net|org|co|io|app|shop|store|xyz|info|biz)\b)/i;
const EMOJI = new RegExp("\\p{Extended_Pictographic}", "u");
const ALLOWED_CHARS = new RegExp("^[\\p{L}\\p{M}\\p{N} &'’\\-.,()+:/]+$", "u");
const REPEATED_MARK = new RegExp("([^\\p{L}\\p{M}\\p{N}\\s])\\1", "u");
const LETTER = new RegExp("\\p{L}", "gu");
const NOT_WORD = new RegExp("[^\\p{L}\\p{N} ]", "gu");

/** Null when the name follows the rules, otherwise what to fix. */
export function displayNameProblem(name: string): string | null {
  const n = name.trim().replace(/\s+/g, " ");
  if (Array.from(n).length < 3) return "The name must be at least 3 characters.";
  if (Array.from(n).length > 80) return "The name can be up to 80 characters.";
  if (EMOJI.test(n)) return "Names can't have emoji.";
  if (URL_LIKE.test(n)) return "Names can't be or contain a website address.";
  if (RESERVED.test(n)) return "Names can't use NeuraTalk, WhatsApp or other app names.";
  if (!ALLOWED_CHARS.test(n)) return "Use letters, numbers and simple marks ( & ' - . , ( ) + : / ) only.";
  if (REPEATED_MARK.test(n)) return "Don't repeat marks like -- or ..";
  if ((n.match(LETTER) ?? []).length < 2) return "The name needs letters, not only numbers or marks.";
  const latin = n.replace(/[^A-Za-z]/g, "");
  if (latin.length >= 6 && latin === latin.toUpperCase() && n.split(" ").some((w) => w.replace(/[^A-Za-z]/g, "").length >= 5)) {
    return "Don't write the whole name in CAPITALS (short forms like ABC are fine).";
  }
  if (GENERIC_NAMES.has(n.toLowerCase().replace(NOT_WORD, "").trim())) {
    return "The name can't be only a kind of business. Add your brand, like \"Lakshmi Sarees\".";
  }
  return null;
}

export class DisplayNameError extends Error {
  status = 400;
  code = "NAME_NOT_ALLOWED";
  constructor(message: string) { super(message); this.name = "DisplayNameError"; }
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

interface ReviewRow {
  id: number; business_id: number; old_name: string; new_name: string; status: "pending" | "approved" | "rejected" | "withdrawn";
  submitted_by: number | null; submitted_at: Date | string; decided_by: number | null; decided_at: Date | string | null; reason: string | null;
}

export interface NameReview {
  id: number; oldName: string; newName: string; status: ReviewRow["status"]; submittedAt: string | null; decidedAt: string | null; reason: string | null;
}

function present(r: ReviewRow): NameReview {
  return { id: r.id, oldName: r.old_name, newName: r.new_name, status: r.status, submittedAt: iso(r.submitted_at), decidedAt: iso(r.decided_at), reason: r.reason };
}

/** The latest request a business should see: a waiting one, or the last decision in 30 days. */
export async function latestNameReview(businessId: number): Promise<NameReview | null> {
  const [r] = rows<ReviewRow>(await db.execute(sql`
    SELECT * FROM business_name_reviews
    WHERE business_id = ${businessId} AND status <> 'withdrawn'
      AND (status = 'pending' OR decided_at > now() - interval '30 days')
    ORDER BY submitted_at DESC LIMIT 1`));
  return r ? present(r) : null;
}

export async function hasPendingNameReview(businessId: number): Promise<boolean> {
  const [r] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM business_name_reviews WHERE business_id = ${businessId} AND status = 'pending'`));
  return Number(r?.n ?? 0) > 0;
}

/** Checks the name and puts it in the review queue. Throws DisplayNameError. */
export async function requestNameChange(businessId: number, actorUserId: number, oldName: string, newName: string): Promise<NameReview> {
  const clean = newName.trim().replace(/\s+/g, " ");
  const problem = displayNameProblem(clean);
  if (problem) throw new DisplayNameError(problem);
  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`UPDATE business_name_reviews SET status = 'withdrawn', decided_at = now() WHERE business_id = ${businessId} AND status = 'pending'`);
    const [r] = rows<ReviewRow>(await tx.execute(sql`
      INSERT INTO business_name_reviews (business_id, old_name, new_name, submitted_by)
      VALUES (${businessId}, ${oldName}, ${clean}, ${actorUserId}) RETURNING *`));
    return r;
  });
  logger.info("NameReview", "Requested", { businessId, reviewId: row.id });
  return present(row);
}

async function notifyCompanyAdmins(businessId: number, title: string, body: string) {
  const admins = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.organizationId, businessId), inArray(users.role, ["company_admin"])));
  for (const a of admins) {
    sendPushNotification(a.id, { title, body, data: { type: "business_notice", businessId: String(businessId) } }).catch(() => undefined);
  }
}

export function registerNameReviewRoutes(app: Express): void {
  const view = [requireAuth, requireCompanyAccess("businessId")];
  const owner = [requireAuth, requireCompanyAccess("businessId"), requireRole("company_admin", "super_admin")];
  const bizId = (req: Request) => {
    const id = Number(req.params.businessId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };

  app.get("/api/business/:businessId/name-review", ...view, async (req: Request, res: Response) => {
    const businessId = bizId(req);
    if (!businessId) return res.status(400).json({ success: false, error: "Invalid business" });
    const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, businessId));
    if (!org) return res.status(404).json({ success: false, error: "Business not found" });
    return res.json({ success: true, name: org.name, review: await latestNameReview(businessId) });
  });

  // Check a name before sending it (the form shows the reason as you type).
  app.post("/api/business/:businessId/name-review/check", ...view, async (req: Request, res: Response) => {
    const parsed = z.object({ name: z.string().max(200) }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: "Enter a name" });
    const problem = displayNameProblem(parsed.data.name);
    return res.json({ success: true, ok: !problem, problem });
  });

  app.delete("/api/business/:businessId/name-review", ...owner, async (req: Request, res: Response) => {
    const businessId = bizId(req);
    if (!businessId) return res.status(400).json({ success: false, error: "Invalid business" });
    const done = rows<{ id: number }>(await db.execute(sql`
      UPDATE business_name_reviews SET status = 'withdrawn', decided_at = now()
      WHERE business_id = ${businessId} AND status = 'pending' RETURNING id`));
    if (!done[0]) return res.status(404).json({ success: false, error: "No name change is waiting." });
    return res.json({ success: true });
  });

  // ---------- NeuraTalk super admin ----------
  app.get("/api/admin/name-reviews", requireAuth, requireSuperAdmin, async (req: Request, res: Response) => {
    const status = ["pending", "approved", "rejected", "all"].includes(String(req.query.status)) ? String(req.query.status) : "pending";
    const list = rows<ReviewRow & { current_name: string; logo_url: string | null; verified_at: Date | null; legal_name: string | null; industry: string | null; website: string | null; who: string | null }>(await db.execute(sql`
      SELECT r.*, o.name AS current_name, o.logo_url, o.verified_at, o.legal_business_name AS legal_name, o.industry, o.website,
             COALESCE(NULLIF(u.display_name, ''), u.username, u.phone) AS who
      FROM business_name_reviews r
      JOIN organizations o ON o.id = r.business_id
      LEFT JOIN users u ON u.id = r.submitted_by
      WHERE ${status === "all" ? sql`r.status <> 'withdrawn'` : sql`r.status = ${status}`}
      ORDER BY r.submitted_at ${status === "pending" ? sql`ASC` : sql`DESC`}
      LIMIT 200`));
    return res.json({
      success: true,
      reviews: list.map((r) => ({
        ...present(r),
        requestedBy: r.who,
        business: { id: r.business_id, name: r.current_name, logoUrl: r.logo_url, verified: Boolean(r.verified_at), legalName: r.legal_name, category: r.industry, website: r.website },
        // Whether the automatic rules still pass (they may have changed since).
        problem: displayNameProblem(r.new_name),
      })),
    });
  });

  async function decide(req: Request, res: Response, approve: boolean) {
    const id = Number(req.params.id);
    const parsed = z.object({ note: z.string().trim().max(500).optional() }).safeParse(req.body ?? {});
    if (!Number.isSafeInteger(id) || !parsed.success) return res.status(400).json({ success: false, error: "Invalid request" });
    if (!approve && (parsed.data.note?.length ?? 0) < 5) return res.status(400).json({ success: false, error: "Tell the business why the name can't be used." });
    const adminId = req.user!.id;
    let lostTick = false;
    const row = await db.transaction(async (tx) => {
      const [r] = rows<ReviewRow>(await tx.execute(sql`
        UPDATE business_name_reviews SET status = ${approve ? "approved" : "rejected"}, decided_by = ${adminId}, decided_at = now(), reason = ${parsed.data.note ?? null}
        WHERE id = ${id} AND status = 'pending' RETURNING *`));
      if (!r) return null;
      if (approve) {
        const [org] = rows<{ verified_at: Date | null }>(await tx.execute(sql`SELECT verified_at FROM organizations WHERE id = ${r.business_id} FOR UPDATE`));
        lostTick = Boolean(org?.verified_at);
        // The blue tick vouched for the old name: a new name needs a new check.
        await tx.execute(sql`
          UPDATE organizations SET name = ${r.new_name},
            verified_at = NULL, verified_by = NULL, verification_requested_at = NULL
          WHERE id = ${r.business_id}`);
      }
      return r;
    });
    if (!row) return res.status(409).json({ success: false, error: "This name change was already decided or withdrawn." });

    const { emitBusinessEvent } = await import("../webhooks/service");
    emitBusinessEvent(row.business_id, "account.update", {
      event: approve ? "DISPLAY_NAME_APPROVED" : "DISPLAY_NAME_REJECTED",
      reviewId: row.id, requestedName: row.new_name, oldName: row.old_name, reason: approve ? null : parsed.data.note ?? null, verifiedRemoved: lostTick,
    });
    await notifyCompanyAdmins(row.business_id,
      approve ? `Your new name "${row.new_name}" is live` : `Name "${row.new_name}" wasn't approved`,
      approve ? (lostTick ? "Customers see the new name. Ask for the blue tick again from Verification." : "Customers now see the new name.") : (parsed.data.note ?? ""));
    logger.info("NameReview", approve ? "Approved" : "Rejected", { reviewId: id, businessId: row.business_id, by: adminId });
    return res.json({ success: true, review: present({ ...row }), verifiedRemoved: lostTick });
  }
  app.post("/api/admin/name-reviews/:id/approve", requireAuth, requireSuperAdmin, (req, res) => decide(req, res, true));
  app.post("/api/admin/name-reviews/:id/reject", requireAuth, requireSuperAdmin, (req, res) => decide(req, res, false));
}

export async function pendingNameReviewCount(): Promise<number> {
  const [r] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM business_name_reviews WHERE status = 'pending'`));
  return Number(r?.n ?? 0);
}
