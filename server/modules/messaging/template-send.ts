/**
 * Business messaging rules, the way WhatsApp Business works:
 *
 * 1. 24-hour customer service window. When a customer has written in the
 *    last 24 hours the business may reply freely (text, photo, video, PDF).
 *    Otherwise the business can only send a template NeuraTalk approved.
 *    This is what separates a business message from a normal chat: a shop
 *    cannot advertise by just typing to someone who never wrote to it.
 *
 * 2. Sending one approved template to one customer (from the Business app
 *    or the API). Same checks as a broadcast: approved version of this
 *    business, marketing consent + frequency cap, NeuraTalk restriction and
 *    daily limit, wallet charge. Template media (photo/video/PDF header,
 *    approved together with the text) travels as an attachment.
 */
import { z } from "zod";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  businessConversations, customers, messagingAttachments, messagingDeliveries, messagingEvents, messagingMessages,
  messagingParticipants, templates, templateVersions, users,
  CUSTOMER_STATUS, MESSAGE_CATEGORY, MESSAGE_DELIVERY_STATUS, MESSAGE_EVENT_TYPE, MESSAGE_TYPE, MESSAGING_PARTICIPANT_TYPE,
  TEMPLATE_VERSION_STATUS, type TemplateVariableDeclaration,
} from "@shared/schema";
import { renderTemplateContent, TemplateRenderError } from "../templates/render";
import { isEligibleForChannel, linkCustomerToNeuraTalkUser } from "../customers/service";
import { reserveBusinessThroughputSlot, reserveCustomerFrequencySlot } from "../campaigns/frequency";
import { chargeCampaignMessage } from "../campaigns/billing";
import { partnerShareOf, recordMessageCharge, safeQuote } from "./pricing";
import { createDailyMessagingGate } from "./account-health";
import { findOrCreateCustomerConversation } from "./service";
import { deliverCommittedMessage } from "./delivery";

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Message buttons (like WhatsApp): up to 3 on a chat message, up to 10 on a template.
 *  - quick_reply: the customer taps it and its title is sent back as their reply
 *  - url: opens an https link
 *  - call: dials a phone number
 *  - copy_code: copies a coupon or code (up to 20 characters) to the clipboard
 */
export const messageButtonSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("quick_reply"), id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/), title: z.string().trim().min(1).max(25) }),
  z.object({ type: z.literal("url"), title: z.string().trim().min(1).max(25), url: z.string().trim().url().max(2000).refine((u) => u.startsWith("https://"), "Links must start with https://") }),
  z.object({ type: z.literal("call"), title: z.string().trim().min(1).max(25), phone: z.string().trim().regex(/^\+?[0-9 ]{8,16}$/, "Enter a valid phone number") }),
  z.object({ type: z.literal("copy_code"), title: z.string().trim().min(1).max(25).default("Copy code"), code: z.string().trim().min(1).max(20).regex(/^\S+$/, "A code has no spaces") }),
]);

function checkButtons(buttons: Array<{ type: string; id?: string }>, ctx: z.RefinementCtx, limits: { url: number; call: number; copy_code: number }) {
  const ids = buttons.filter((b) => b.type === "quick_reply").map((b) => b.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Each quick-reply button needs a different id" });
  for (const [type, max] of Object.entries(limits)) {
    const n = buttons.filter((b) => b.type === type).length;
    if (n > max) ctx.addIssue({ code: "custom", message: `Up to ${max} ${type === "url" ? "website" : type === "call" ? "call" : "copy-code"} button${max === 1 ? "" : "s"}` });
  }
  // Quick replies stay together, like WhatsApp shows them.
  const switches = buttons.filter((b, i) => i > 0 && (b.type === "quick_reply") !== (buttons[i - 1].type === "quick_reply")).length;
  if (switches > 1) {
    ctx.addIssue({ code: "custom", message: "Put the quick-reply buttons together, before or after the other buttons" });
  }
}

/** Chat messages: up to 3 buttons. */
export const messageButtonsSchema = z.array(messageButtonSchema).max(3, "Up to 3 buttons on a message").superRefine((buttons, ctx) => {
  checkButtons(buttons, ctx, { url: 3, call: 1, copy_code: 1 });
});
/** Templates: up to 10 buttons (10 quick replies, 2 websites, 1 call, 1 copy code). */
export const templateButtonsSchema = z.array(messageButtonSchema).max(10, "Up to 10 buttons on a template").superRefine((buttons, ctx) => {
  checkButtons(buttons, ctx, { url: 2, call: 1, copy_code: 1 });
});
export type MessageButton = z.infer<typeof messageButtonSchema>;

/**
 * List menu (like WhatsApp "list messages"): the customer taps one button,
 * picks one of up to 10 options, and that option comes back as their reply.
 */
export const messageListSchema = z.object({
  button: z.string().trim().min(1).max(20),
  sections: z.array(z.object({
    title: z.string().trim().max(24).optional(),
    rows: z.array(z.object({
      id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/, "Option ids use letters, numbers, - and _"),
      title: z.string().trim().min(1).max(24),
      description: z.string().trim().max(72).optional(),
    })).min(1).max(10),
  })).min(1).max(10),
}).superRefine((list, ctx) => {
  const ids = list.sections.flatMap((s) => s.rows.map((r) => r.id));
  if (ids.length > 10) ctx.addIssue({ code: "custom", message: "A list can have up to 10 options in all" });
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Each option needs a different id" });
  if (list.sections.length > 1 && list.sections.some((s) => !s.title)) ctx.addIssue({ code: "custom", message: "Give each section a title" });
});
export type MessageList = z.infer<typeof messageListSchema>;

/** A contact card the business shares (a branch, a delivery person, a helpline). */
export const messageContactSchema = z.object({
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().regex(/^\+?[0-9 ]{8,16}$/, "Enter a valid phone number"),
  email: z.string().trim().email().max(120).optional(),
  organization: z.string().trim().max(80).optional(),
});
export type MessageContact = z.infer<typeof messageContactSchema>;

/** Several contact cards in one message (WhatsApp allows up to 257). */
export const messageContactsSchema = z.array(messageContactSchema).min(1).max(257, "Up to 257 contacts in one message");

/**
 * An Indian delivery address, filled in by the customer after the business
 * asks for it (WhatsApp's address message, India). PIN code 6 digits.
 */
export const addressSchema = z.object({
  name: z.string().trim().min(1).max(80),
  phone_number: z.string().trim().regex(/^\+?[0-9 ]{8,16}$/, "Enter a valid phone number"),
  in_pin_code: z.string().trim().regex(/^[1-9][0-9]{5}$/, "PIN code is 6 digits"),
  house_number: z.string().trim().max(40).optional(),
  floor_number: z.string().trim().max(20).optional(),
  tower_number: z.string().trim().max(40).optional(),
  building_name: z.string().trim().max(80).optional(),
  address: z.string().trim().min(3).max(300),
  landmark_area: z.string().trim().max(120).optional(),
  city: z.string().trim().min(2).max(60),
  state: z.string().trim().min(2).max(60),
});
export type DeliveryAddress = z.infer<typeof addressSchema>;
export function addressSummary(a: DeliveryAddress): string {
  return [a.name, [a.house_number, a.floor_number && `Floor ${a.floor_number}`, a.tower_number, a.building_name].filter(Boolean).join(", "),
    a.address, a.landmark_area, `${a.city}, ${a.state} ${a.in_pin_code}`].filter(Boolean).join(", ");
}

/**
 * Media carousel (WhatsApp interactive media carousel): 2–10 cards, each with
 * a photo or video, optional text (up to 160 characters), and either one
 * website button or up to 2 quick-reply buttons. Every card has the same kind
 * and number of buttons. The message text above the cards is required.
 */
export const carouselCardSchema = z.object({
  media: z.object({
    url: z.string().trim().min(1).max(2000).refine((u) => u.startsWith("/objects/"), "Upload the photo or video first"),
    mimeType: z.string().trim().regex(/^(image\/(jpeg|png|webp)|video\/(mp4|3gpp))$/, "Cards use a JPG/PNG/WebP photo or an MP4 video"),
  }),
  body: z.string().trim().max(160).optional(),
  buttons: z.array(messageButtonSchema).min(1).max(2),
}).superRefine((c, ctx) => {
  const types = new Set(c.buttons.map((b) => b.type));
  if (types.size > 1) ctx.addIssue({ code: "custom", message: "A card has one website button or quick-reply buttons, not both" });
  if (c.buttons.some((b) => b.type !== "url" && b.type !== "quick_reply")) ctx.addIssue({ code: "custom", message: "Card buttons are a website link or quick replies" });
  if (c.buttons[0]?.type === "url" && c.buttons.length > 1) ctx.addIssue({ code: "custom", message: "A card has one website button" });
});
export const messageCarouselSchema = z.object({ cards: z.array(carouselCardSchema).min(2, "A carousel has 2 to 10 cards").max(10, "A carousel has 2 to 10 cards") })
  .superRefine((c, ctx) => {
    const sig = (card: z.infer<typeof carouselCardSchema>) => `${card.buttons[0]?.type}:${card.buttons.length}`;
    if (new Set(c.cards.map(sig)).size > 1) ctx.addIssue({ code: "custom", message: "Every card needs the same kind and number of buttons" });
    const ids = c.cards.flatMap((card) => card.buttons.filter((b) => b.type === "quick_reply").map((b) => (b as { id: string }).id));
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Each quick-reply button needs a different id" });
  });
export type MessageCarousel = z.infer<typeof messageCarouselSchema>;

/** Optional bold line above the text and small line below it (like WhatsApp). */
export const templateHeaderSchema = z.string().trim().max(60).optional();
export const templateFooterSchema = z.string().trim().max(60).optional();

/**
 * Limited-time offer template (WhatsApp "limited_time_offer", marketing only):
 * an offer line up to 16 characters and, optionally, an end time shown as a
 * countdown; once it passes the chat shows "Offer ended" and hides the code.
 * The end time is given when sending (offerExpiresAt), or else is
 * `validHours` after the message is sent (so broadcasts work too).
 */
export const templateOfferSchema = z.object({
  text: z.string().trim().min(1).max(16, "The offer line is up to 16 characters"),
  validHours: z.number().int().min(1).max(720).optional(),
});
/** Location header: a map pin above the text. Stored on the template as the default; a send may give another. */
export const templateLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  name: z.string().trim().max(100).optional(),
  address: z.string().trim().max(300).optional(),
});
/** The template layouts beyond plain text (carousel / limited-time offer / location header). */
export const templateLayoutSchema = {
  carousel: messageCarouselSchema.optional(),
  offer: templateOfferSchema.optional(),
  headerLocation: templateLocationSchema.optional(),
  /** Call permission request (WhatsApp call_permission_request): the customer gets Allow / Don't allow under the text. */
  callPermission: z.literal(true).optional(),
};
/** Values given at send time for those layouts. */
export const templateSendValuesSchema = {
  offerExpiresAt: z.string().datetime({ offset: true }).optional(),
  location: templateLocationSchema.optional(),
  // This customer's own file for the template's photo/video/PDF header (uploaded first).
  headerMediaUrl: z.string().trim().startsWith("/objects/", "Upload the file to NeuraTalk first (POST /api/v1/me/media).").max(2000).optional(),
};

/** WhatsApp's rules for how the layouts combine; null when fine. */
export function templateLayoutError(t: {
  category: string; content: string; header?: string; footer?: string; mediaUrl?: string;
  buttons?: Array<{ type: string; code?: string }>;
  carousel?: MessageCarousel; offer?: z.infer<typeof templateOfferSchema>; headerLocation?: z.infer<typeof templateLocationSchema>;
  callPermission?: true;
}): string | null {
  const layouts = [t.carousel, t.offer, t.headerLocation, t.callPermission].filter(Boolean).length;
  if (layouts > 1) return "Use one of: carousel, limited-time offer, location header or call permission request.";
  if (t.callPermission && t.buttons?.length) return "A call permission request has no other buttons: Allow / Don't allow are added for the customer.";
  if (t.carousel) {
    if (t.header || t.footer || t.mediaUrl || t.buttons?.length) return "A carousel template has text above the cards only: buttons and photos go on the cards.";
    const kinds = new Set(t.carousel.cards.map((c) => c.media.mimeType.split("/")[0]));
    if (kinds.size > 1) return "Every card uses a photo, or every card uses a video.";
  }
  if (t.offer) {
    if (t.category !== MESSAGE_CATEGORY.MARKETING) return "A limited-time offer is a marketing template.";
    if (t.content.length > 600) return "A limited-time offer's text is up to 600 characters.";
    if (t.footer) return "A limited-time offer has no footer.";
    if (t.header) return "A limited-time offer's header is a photo or video, not text.";
    if (!t.buttons?.some((b) => b.type === "url")) return "A limited-time offer needs a website button.";
    if (t.buttons.some((b) => b.type === "copy_code" && String(b.code ?? "").length > 15)) return "An offer code is up to 15 characters.";
  }
  if (t.headerLocation && (t.header || t.mediaUrl)) return "The header is the location: remove the header text or photo.";
  return null;
}

/** Makes each carousel card's photo/video readable by customers (it was reviewed with the text). */
export async function prepareCarouselMedia(ownerUserId: number, carousel: MessageCarousel): Promise<MessageCarousel> {
  const cards = [];
  for (const card of carousel.cards) {
    const media = await prepareTemplateMedia(ownerUserId, card.media.url);
    if (media.mediaType === "document") throw new TemplateSendError("Cards use a photo or a video.", "MEDIA_TYPE");
    cards.push({ ...card, media: { url: media.mediaUrl, mimeType: media.mimeType } });
  }
  return { cards };
}

/** Saves the layout fields into a version's metadata (only the given ones). */
export function layoutMetadata(t: { carousel?: MessageCarousel; offer?: unknown; headerLocation?: unknown; callPermission?: unknown }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (t.callPermission === true) out.callPermission = true;
  if (t.carousel) out.carousel = t.carousel;
  if (t.offer) out.offer = t.offer;
  if (t.headerLocation) out.headerLocation = t.headerLocation;
  return out;
}

export interface TemplateSendValues { offerExpiresAt?: string; location?: z.infer<typeof templateLocationSchema> }

/** Header/footer/buttons (and carousel / offer / location) a template version carries, as message metadata. */
export function templateMessageExtras(version: { metadata: unknown }, send: TemplateSendValues = {}, now = new Date()): Record<string, unknown> {
  const meta = (version.metadata ?? {}) as { header?: unknown; footer?: unknown; carousel?: unknown; offer?: unknown; headerLocation?: unknown; callPermission?: unknown };
  const out: Record<string, unknown> = {};
  const buttons = templateButtons(version);
  if (buttons.length) out.buttons = buttons;
  if (typeof meta.header === "string" && meta.header.trim()) out.header = meta.header.trim().slice(0, 60);
  if (typeof meta.footer === "string" && meta.footer.trim()) out.footer = meta.footer.trim().slice(0, 60);
  const carousel = messageCarouselSchema.safeParse(meta.carousel);
  if (meta.carousel && carousel.success) out.carousel = carousel.data;
  const offer = templateOfferSchema.safeParse(meta.offer);
  if (meta.offer && offer.success) {
    const ends = send.offerExpiresAt ? new Date(send.offerExpiresAt)
      : offer.data.validHours ? new Date(now.getTime() + offer.data.validHours * 3600_000) : null;
    out.offer = { text: offer.data.text, ...(ends ? { expiresAt: ends.toISOString() } : {}) };
  }
  const pin = templateLocationSchema.safeParse(meta.headerLocation);
  if (meta.headerLocation && pin.success) out.location = send.location ?? pin.data;
  if (meta.callPermission === true) out.callPermissionRequest = true;
  return out;
}

/** Send-time values that don't fit the template; null when fine. */
export function templateSendValuesError(version: { metadata: unknown }, send: TemplateSendValues, now = new Date()): string | null {
  const meta = (version.metadata ?? {}) as { offer?: unknown; headerLocation?: unknown };
  if (send.offerExpiresAt) {
    if (!meta.offer) return "offerExpiresAt is only for a limited-time offer template.";
    const at = new Date(send.offerExpiresAt).getTime();
    if (!(at > now.getTime() + 60_000)) return "The offer must end in the future.";
    if (at > now.getTime() + 30 * 24 * 3600_000) return "An offer can run up to 30 days.";
  }
  if (send.location && !meta.headerLocation) return "location is only for a template with a location header.";
  return null;
}

/** Buttons stored on a template version (metadata.buttons), if any. */
export function templateButtons(version: { metadata: unknown }): MessageButton[] {
  const raw = (version.metadata as { buttons?: unknown } | null)?.buttons;
  const parsed = templateButtonsSchema.safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

export class ServiceWindowClosedError extends Error {
  constructor() {
    super("The customer hasn't written in the last 24 hours. Send an approved template instead — they can reply to it.");
    this.name = "ServiceWindowClosedError";
  }
}

export class TemplateSendError extends Error {
  constructor(message: string, readonly code: string, readonly status = 400) {
    super(message);
    this.name = "TemplateSendError";
  }
}

/** When the customer last wrote in this conversation, and whether the business may still reply freely. */
export async function serviceWindow(conversationId: number): Promise<{ open: boolean; lastCustomerMessageAt: Date | null; closesAt: Date | null }> {
  // "Within 24 hours" is decided by the database's own clock, the same clock
  // that stamped created_at -- correct whatever timezone the servers use.
  const [row] = await db.select({
    at: sql<Date | null>`max(${messagingMessages.createdAt})`.mapWith(messagingMessages.createdAt),
    open: sql<boolean>`coalesce(max(${messagingMessages.createdAt}) > now() - interval '24 hours', false)`,
  })
    .from(messagingMessages)
    .innerJoin(messagingParticipants, eq(messagingParticipants.id, messagingMessages.senderParticipantId))
    .where(and(
      eq(messagingMessages.conversationId, conversationId),
      isNull(messagingMessages.deletedAt),
      or(
        eq(messagingParticipants.participantType, MESSAGING_PARTICIPANT_TYPE.CUSTOMER),
        and(eq(messagingParticipants.participantType, MESSAGING_PARTICIPANT_TYPE.USER), eq(messagingParticipants.role, "customer")),
      ),
    ));
  const last = row?.at ? new Date(row.at) : null;
  if (!last) return { open: false, lastCustomerMessageAt: null, closesAt: null };
  const closesAt = new Date(last.getTime() + SERVICE_WINDOW_MS);
  return { open: row?.open === true || String(row?.open) === "true", lastCustomerMessageAt: last, closesAt };
}

export async function serviceWindowForBusinessConversation(businessId: number, businessConversationId: number) {
  const [conv] = await db.select({ conversationId: businessConversations.conversationId }).from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
  if (!conv) return null;
  return serviceWindow(conv.conversationId);
}

/** A business's approved templates that can be sent to one customer (marketing / utility). */
export async function approvedTemplates(businessId: number) {
  const rows = await db.select({
    templateId: templates.id,
    name: templates.name,
    category: templates.category,
    versionId: templateVersions.id,
    title: templateVersions.title,
    content: templateVersions.content,
    variables: templateVersions.variables,
    mediaType: templateVersions.mediaType,
    mediaUrl: templateVersions.mediaUrl,
    language: templateVersions.language,
    metadata: templateVersions.metadata,
  }).from(templateVersions)
    .innerJoin(templates, eq(templates.id, templateVersions.templateId))
    .where(and(
      eq(templates.businessId, businessId),
      eq(templateVersions.status, TEMPLATE_VERSION_STATUS.APPROVED),
      inArray(templates.category, [MESSAGE_CATEGORY.MARKETING, MESSAGE_CATEGORY.UTILITY]),
    ))
    .orderBy(desc(templateVersions.id))
    .limit(100);
  return rows;
}

const MEDIA_MIME: Record<string, string> = { image: "image/jpeg", video: "video/mp4", document: "application/pdf" };

/** What a template may carry (WhatsApp-like limits). */
const TEMPLATE_MEDIA: Record<string, { types: string[]; maxBytes: number }> = {
  image: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 5 * 1024 * 1024 },
  video: { types: ["video/mp4", "video/3gpp"], maxBytes: 16 * 1024 * 1024 },
  document: { types: ["application/pdf"], maxBytes: 20 * 1024 * 1024 },
};

/**
 * Checks a file uploaded to NeuraTalk for use in a template and makes it
 * readable by any customer (it is reviewed by NeuraTalk with the text).
 * Only NeuraTalk storage paths: never an outside link.
 */
export async function prepareTemplateMedia(ownerUserId: number, path: string): Promise<{ mediaType: string; mediaUrl: string; mimeType: string }> {
  if (!path.startsWith("/objects/") || path.includes("..")) throw new TemplateSendError("Upload the photo, video or PDF to NeuraTalk first.", "MEDIA_INVALID");
  const { ObjectStorageService } = await import("../../ai_integrations/object_storage/objectStorage");
  const { getObjectAclPolicy, setObjectAclPolicy } = await import("../../ai_integrations/object_storage/objectAcl");
  let file;
  try {
    file = await new ObjectStorageService().getObjectEntityFile(path);
  } catch {
    throw new TemplateSendError("The file was not uploaded. Try again.", "MEDIA_NOT_FOUND");
  }
  const [meta] = await file.getMetadata();
  const mime = String(meta.contentType || "");
  const kind = Object.entries(TEMPLATE_MEDIA).find(([, rule]) => rule.types.includes(mime))?.[0];
  if (!kind) throw new TemplateSendError("Use a JPG/PNG photo, an MP4 video or a PDF.", "MEDIA_TYPE");
  if (typeof meta.size === "number" && meta.size > TEMPLATE_MEDIA[kind].maxBytes) {
    throw new TemplateSendError(`That file is too large (max ${Math.round(TEMPLATE_MEDIA[kind].maxBytes / 1024 / 1024)} MB).`, "MEDIA_TOO_LARGE");
  }
  const existing = await getObjectAclPolicy(file);
  const { mayClaimUpload } = await import("../../ai_integrations/object_storage/upload-owner");
  if ((existing && existing.owner !== String(ownerUserId)) || (!existing && !(await mayClaimUpload(path, ownerUserId)))) {
    throw new TemplateSendError("This file belongs to someone else.", "MEDIA_NOT_OWNED", 403);
  }
  await setObjectAclPolicy(file, { owner: String(ownerUserId), visibility: "public" });
  return { mediaType: kind, mediaUrl: path, mimeType: mime };
}

/**
 * The {{name}} in a template: the saved name, else the customer's own
 * NeuraTalk profile name, else "there" -- never "Hi ," or a phone number.
 * Used by single sends and broadcasts alike.
 */
export async function customerGreetingName(customer: { name: string | null; linkedUserId: number | null }): Promise<string> {
  const looksLikeName = (s: string | null | undefined) => /[^\d\s+()-]/.test(s ?? "");
  if (looksLikeName(customer.name)) return customer.name!.trim();
  if (customer.linkedUserId) {
    const [u] = await db.select({ displayName: users.displayName }).from(users).where(eq(users.id, customer.linkedUserId));
    if (looksLikeName(u?.displayName)) return u!.displayName!.trim();
  }
  return "there";
}

export interface SendTemplateInput {
  businessId: number;
  customerId: number;
  templateVersionId: number;
  variables?: Record<string, unknown>;
  /** Time-to-live in seconds (WhatsApp ranges per category; see pricing.ts TTL_RULES). Default: 30 days. */
  ttlSeconds?: number;
  /** Limited-time offer: when it ends (else the template's validHours after sending). */
  offerExpiresAt?: string;
  /** Location-header template: the pin to show (else the template's saved one). */
  location?: TemplateSendValues["location"];
  /**
   * This customer's own file for the template's photo/video/PDF header (like WhatsApp's
   * per-message header document): e.g. her lab report. Uploaded by the business first;
   * private to the business team and this customer. Without it the template's sample file is used.
   */
  headerMediaUrl?: string;
  /** Who uploaded headerMediaUrl (the dashboard user); default: the business's API account. */
  uploaderUserId?: number;
}

/** Checks a per-message header file against the template and makes it private to this chat. */
async function preparePerMessageMedia(input: SendTemplateInput, version: { mediaType: string | null }, customerId: number): Promise<{ url: string; type: string; mime: string } | null> {
  const path = input.headerMediaUrl;
  if (!path) return null;
  if (!version.mediaType) throw new TemplateSendError("This template has no photo, video or PDF header, so it can't carry a file.", "NO_MEDIA_HEADER");
  if (!path.startsWith("/objects/") || path.includes("..")) throw new TemplateSendError("Upload the file to NeuraTalk first (POST /api/v1/me/media).", "MEDIA_INVALID");
  const { ObjectStorageService } = await import("../../ai_integrations/object_storage/objectStorage");
  let file;
  try { file = await new ObjectStorageService().getObjectEntityFile(path); } catch { throw new TemplateSendError("The file was not uploaded. Try again.", "MEDIA_NOT_FOUND"); }
  const [meta] = await file.getMetadata();
  const mime = String(meta.contentType || "");
  const kind = Object.entries(TEMPLATE_MEDIA).find(([, rule]) => rule.types.includes(mime))?.[0];
  if (kind !== version.mediaType) {
    const want = version.mediaType === "document" ? "a PDF" : version.mediaType === "video" ? "an MP4 video" : "a JPG/PNG photo";
    throw new TemplateSendError(`This template's header takes ${want}.`, "MEDIA_TYPE");
  }
  if (typeof meta.size === "number" && meta.size > TEMPLATE_MEDIA[kind].maxBytes) {
    throw new TemplateSendError(`That file is too large (max ${Math.round(TEMPLATE_MEDIA[kind].maxBytes / 1024 / 1024)} MB).`, "MEDIA_TOO_LARGE");
  }
  const uploader: number = typeof input.uploaderUserId === "number"
    ? input.uploaderUserId
    : await (await import("./api-routes")).businessActorUserId(input.businessId);
  // A template's public sample file (same for everyone) stays public: making it private would break that template.
  const { getObjectAclPolicy } = await import("../../ai_integrations/object_storage/objectAcl");
  const acl = await getObjectAclPolicy(file);
  if (acl?.visibility === "public") {
    if (acl.owner !== String(uploader)) throw new TemplateSendError("This file belongs to someone else.", "MEDIA_NOT_OWNED", 403);
    return { url: path, type: kind, mime };
  }
  const { shareAttachment } = await import("./attachments");
  try {
    await shareAttachment(uploader, input.businessId, customerId, path);
  } catch {
    throw new TemplateSendError("This file belongs to someone else.", "MEDIA_NOT_OWNED", 403);
  }
  return { url: path, type: kind, mime };
}

export interface SendTemplateResult {
  messageId: number;
  businessConversationId: number;
  chargedPaise: number;
  content: string;
}

export async function sendTemplateToCustomer(input: SendTemplateInput): Promise<SendTemplateResult> {
  const [version] = await db.select().from(templateVersions).where(eq(templateVersions.id, input.templateVersionId));
  const [template] = version ? await db.select().from(templates).where(eq(templates.id, version.templateId)) : [];
  if (!version || !template || template.businessId !== input.businessId) throw new TemplateSendError("Template not found.", "TEMPLATE_NOT_FOUND", 404);
  if (version.status !== TEMPLATE_VERSION_STATUS.APPROVED) throw new TemplateSendError("NeuraTalk hasn't approved this template yet.", "TEMPLATE_NOT_APPROVED");
  if (template.category !== MESSAGE_CATEGORY.MARKETING && template.category !== MESSAGE_CATEGORY.UTILITY) {
    throw new TemplateSendError("Codes are sent with the OTP API, not as a template message.", "WRONG_CATEGORY");
  }

  const [customer] = await db.select().from(customers).where(and(eq(customers.id, input.customerId), eq(customers.businessId, input.businessId)));
  if (!customer) throw new TemplateSendError("Customer not found.", "CUSTOMER_NOT_FOUND", 404);
  if (customer.status !== CUSTOMER_STATUS.ACTIVE) throw new TemplateSendError("This customer is blocked or archived.", "CUSTOMER_INACTIVE", 409);
  if (customer.blockedByCustomerAt) throw new TemplateSendError("This customer has blocked your business.", "BLOCKED_BY_CUSTOMER", 409);
  if (!customer.linkedUserId && !(await linkCustomerToNeuraTalkUser(customer))
    // Not on NeuraTalk: still sent when it will reach them by SMS (sms-fallback.ts).
    && !(await import("./sms-fallback").then((m) => m.smsCovers(input.businessId, template.category, customer.normalizedPhone ?? customer.phone)))) {
    throw new TemplateSendError("This customer isn't on NeuraTalk yet. Invite them first, or turn on SMS for customers without NeuraTalk.", "NOT_ON_NEURATALK", 409);
  }
  if (template.category === MESSAGE_CATEGORY.MARKETING && !(await isEligibleForChannel(input.businessId, customer.id, MESSAGE_CATEGORY.MARKETING as any))) {
    throw new TemplateSendError("This customer hasn't agreed to receive offers from you.", "NO_MARKETING_CONSENT", 409);
  }

  const { ttlError, setMessageExpiry } = await import("./pricing");
  const badTtl = ttlError(template.category, input.ttlSeconds);
  if (badTtl) throw new TemplateSendError(badTtl, "BAD_TTL");
  const sendValues: TemplateSendValues = { offerExpiresAt: input.offerExpiresAt, location: input.location };
  const badValues = templateSendValuesError(version, sendValues);
  if (badValues) throw new TemplateSendError(badValues, "BAD_TEMPLATE_VALUES");
  const asksCallPermission = (version.metadata as { callPermission?: unknown } | null)?.callPermission === true;
  if (asksCallPermission) {
    const { requestLimitError } = await import("./call-permissions");
    const limit = await requestLimitError(input.businessId, customer.id);
    if (limit) throw new TemplateSendError(limit, "CALL_PERMISSION_LIMIT", 429);
  }

  // A template customers reacted badly to is paused (3 h, 6 h) or turned off, like WhatsApp.
  const { checkTemplate, blockedMessage } = await import("./template-quality");
  const quality = await checkTemplate(template.id, input.businessId);
  const blocked = blockedMessage(quality);
  if (blocked) throw new TemplateSendError(blocked, quality.status === "disabled" ? "TEMPLATE_DISABLED" : "TEMPLATE_PAUSED", 409);

  const { assertBusinessMaySend } = await import("./policy");
  await assertBusinessMaySend(input.businessId);
  const gate = await createDailyMessagingGate(input.businessId);
  if (gate.restricted) throw new TemplateSendError("NeuraTalk has paused your business messages. See Tools → account health.", "BUSINESS_RESTRICTED", 403);
  if (!gate.allow(customer.id)) throw new TemplateSendError("You reached today's limit of new customer conversations.", "DAILY_LIMIT_REACHED", 429);
  const ownMedia = await preparePerMessageMedia(input, version, customer.id);

  let rendered: string;
  try {
    const values: Record<string, unknown> = { ...(input.variables ?? {}) };
    const declared = ((version.variables as TemplateVariableDeclaration[]) ?? []);
    if (declared.some((d) => d.name === "name") && (values.name === undefined || values.name === "")) {
      values.name = await customerGreetingName(customer);
    }
    rendered = renderTemplateContent(version.content, declared, values).rendered;
  } catch (err) {
    if (err instanceof TemplateRenderError) throw new TemplateSendError(err.message, "TEMPLATE_VARIABLES");
    throw err;
  }

  const quote = await safeQuote(input.businessId, template.category === MESSAGE_CATEGORY.MARKETING ? "marketing" : "utility", customer.linkedUserId, 10);
  const price = quote.pricePaise;

  const result = await db.transaction(async (tx) => {
    if (template.category === MESSAGE_CATEGORY.MARKETING) {
      const slot = await reserveCustomerFrequencySlot(tx, input.businessId, customer.id);
      if (!slot.allowed) throw new TemplateSendError("This customer already got enough offers from you today.", "FREQUENCY_CAP", 429);
      const throughput = await reserveBusinessThroughputSlot(tx, input.businessId);
      if (!throughput.allowed) throw new TemplateSendError("Too many offers this hour. Try again later.", "THROUGHPUT_CAP", 429);
    }
    const charge = await chargeCampaignMessage(tx, input.businessId, price, quote.statementCategory, partnerShareOf(quote));
    if (!charge.charged) {
      throw new TemplateSendError(
        charge.reason === "billing_not_configured" ? "Billing isn't set up for your business yet." : "Not enough balance in your wallet.",
        charge.reason === "billing_not_configured" ? "BILLING_NOT_CONFIGURED" : "INSUFFICIENT_CREDIT",
        402,
      );
    }
    const { conversation, businessConversation, participants } = await findOrCreateCustomerConversation(tx, input.businessId, customer.id);
    const business = participants.find((p) => p.participantType === MESSAGING_PARTICIPANT_TYPE.BUSINESS);
    // Same recipient as a broadcast: the conversation's customer record.
    const recipients = participants.filter((p) => p.participantType === MESSAGING_PARTICIPANT_TYPE.CUSTOMER);
    if (!business || recipients.length === 0) throw new TemplateSendError("Could not open the chat.", "SYSTEM_ERROR", 500);

    const [message] = await tx.insert(messagingMessages).values({
      conversationId: conversation.id,
      senderParticipantId: business.id,
      messageType: MESSAGE_TYPE.TEMPLATE,
      category: template.category,
      content: rendered,
      templateId: template.id,
      metadata: templateMessageExtras(version, sendValues),
    }).returning();
    await recordMessageCharge(tx, message.id, quote);
    if (input.ttlSeconds) await setMessageExpiry(tx, message.id, input.ttlSeconds);
    // Website buttons go through a tracked NeuraTalk link (template analytics: clicks).
    const { trackTemplateButtons } = await import("./template-analytics");
    await trackTemplateButtons(tx, message.id, message.metadata as Record<string, unknown> | null);
    if (ownMedia) {
      await tx.insert(messagingAttachments).values({ messageId: message.id, attachmentType: ownMedia.type, url: ownMedia.url, mimeType: ownMedia.mime });
    } else if (version.mediaUrl && version.mediaType && version.mediaUrl.startsWith("/objects/")) {
      await tx.insert(messagingAttachments).values({
        messageId: message.id,
        attachmentType: version.mediaType,
        url: version.mediaUrl,
        mimeType: ((version.metadata as { mediaMimeType?: string } | null)?.mediaMimeType) ?? MEDIA_MIME[version.mediaType] ?? null,
      });
    }
    await tx.insert(messagingDeliveries).values(recipients.map((p) => ({
      messageId: message.id, participantId: p.id, status: MESSAGE_DELIVERY_STATUS.QUEUED,
    })));
    await tx.insert(messagingEvents).values({
      conversationId: conversation.id,
      messageId: message.id,
      eventType: MESSAGE_EVENT_TYPE.MESSAGE_CREATED,
      payload: { senderParticipantId: business.id, recipientCount: recipients.length, generationSource: { type: "template", id: version.id } },
    });
    return { messageId: message.id, businessConversationId: businessConversation.id, chargedPaise: charge.costPaise ?? price, content: rendered };
  });

  if (asksCallPermission) {
    const { recordPermissionRequest } = await import("./call-permissions");
    await recordPermissionRequest(input.businessId, customer.id, result.messageId);
  }
  await deliverCommittedMessage({ businessId: input.businessId, businessConversationId: result.businessConversationId, messageId: result.messageId, publishCreated: true });
  return result;
}
