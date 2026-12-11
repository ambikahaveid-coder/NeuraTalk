/**
 * Call permission for business-initiated calls, the way WhatsApp's Calling
 * API works (developers.facebook.com/docs/whatsapp/cloud-api/calling/user-call-permissions):
 *
 *  - A business may call a customer only with the customer's permission.
 *  - The business asks with a call permission request: a chat message inside
 *    the 24-hour window, or an approved template with the request.
 *  - The customer picks "Allow for 7 days" (168 hours), "Always allow" or
 *    "Don't allow", and can change it any time from the business's profile.
 *  - At most 1 request per 24 hours and 2 per 7 days per customer; both
 *    counters reset after a connected call between the two.
 *  - 2 unanswered business calls in a row: the customer is asked to
 *    reconsider. 4 in a row: the permission is removed automatically.
 *  - Up to 100 connected business-initiated calls per 24 hours per business.
 *  - Optional (business setting callbackPermission): a customer who calls the
 *    business gives it temporary permission to call back.
 *
 * Every change reaches the business's webhooks as `call_permission.reply`.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { businessConversations, customers, PERMISSIONS } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requirePermission } from "../../role-middleware";
import { logger } from "../../observability";

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? []) as T[];

export const TEMPORARY_PERMISSION_HOURS = 168;
export const MAX_REQUESTS_PER_DAY = 1;
export const MAX_REQUESTS_PER_WEEK = 2;
export const RECONSIDER_AFTER_UNANSWERED = 2;
export const REVOKE_AFTER_UNANSWERED = 4;
export const MAX_CONNECTED_CALLS_PER_DAY = 100;

export async function ensureCallPermissionTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_call_permissions" (
      "business_id" integer NOT NULL,
      "customer_id" integer NOT NULL,
      "status" text NOT NULL DEFAULT 'none',
      "expires_at" timestamp,
      "source" text,
      "unanswered_streak" integer NOT NULL DEFAULT 0,
      "last_connected_at" timestamp,
      "updated_at" timestamp NOT NULL DEFAULT now(),
      PRIMARY KEY ("business_id", "customer_id")
    )`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_call_permission_requests" (
      "id" serial PRIMARY KEY,
      "business_id" integer NOT NULL,
      "customer_id" integer NOT NULL,
      "message_id" integer,
      "created_at" timestamp NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_call_permission_requests_idx" ON "business_call_permission_requests" ("business_id", "customer_id", "created_at")`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_calls" (
      "call_id" text PRIMARY KEY,
      "business_id" integer NOT NULL,
      "customer_id" integer NOT NULL,
      "outcome" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "ended_at" timestamp
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_calls_business_idx" ON "business_calls" ("business_id", "created_at")`);
}

export type CallPermissionStatus = "none" | "temporary" | "permanent";
export interface CallPermissionState { status: CallPermissionStatus; expiresAt: string | null; unansweredStreak: number; source: string | null }

/** The customer's current permission for this business (an expired 7-day permission is "none"). */
export async function permissionState(businessId: number, customerId: number): Promise<CallPermissionState> {
  const [row] = rows<{ status: string; expires_at: Date | null; unanswered_streak: number; source: string | null; live: boolean }>(await db.execute(sql`
    SELECT status, expires_at, unanswered_streak, source, (expires_at IS NULL OR expires_at > now()) AS live
    FROM business_call_permissions WHERE business_id = ${businessId} AND customer_id = ${customerId}`));
  if (!row) return { status: "none", expiresAt: null, unansweredStreak: 0, source: null };
  const status = (row.status === "permanent" ? "permanent" : row.status === "temporary" && row.live ? "temporary" : "none") as CallPermissionStatus;
  return {
    status,
    expiresAt: status === "temporary" && row.expires_at ? new Date(row.expires_at).toISOString() : null,
    unansweredStreak: Number(row.unanswered_streak) || 0,
    source: row.source,
  };
}

/** Why a new permission request can't be sent now, or null. */
export async function requestLimitError(businessId: number, customerId: number): Promise<string | null> {
  const state = await permissionState(businessId, customerId);
  if (state.status !== "none") return "This customer already allows your calls.";
  const [c] = rows<{ day: number; week: number }>(await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE r.created_at > greatest(now() - interval '24 hours', coalesce(p.last_connected_at, 'epoch'::timestamp)))::int AS day,
      count(*) FILTER (WHERE r.created_at > greatest(now() - interval '7 days', coalesce(p.last_connected_at, 'epoch'::timestamp)))::int AS week
    FROM business_call_permission_requests r
    LEFT JOIN business_call_permissions p ON p.business_id = r.business_id AND p.customer_id = r.customer_id
    WHERE r.business_id = ${businessId} AND r.customer_id = ${customerId}`));
  if ((c?.day ?? 0) >= MAX_REQUESTS_PER_DAY) return "You can ask a customer for call permission once in 24 hours.";
  if ((c?.week ?? 0) >= MAX_REQUESTS_PER_WEEK) return "You can ask a customer for call permission twice in 7 days.";
  return null;
}

export async function recordPermissionRequest(businessId: number, customerId: number, messageId: number): Promise<void> {
  await db.execute(sql`INSERT INTO business_call_permission_requests (business_id, customer_id, message_id) VALUES (${businessId}, ${customerId}, ${messageId})`);
}

type Source = "user_action" | "automatic" | "callback";

/** Saves the customer's answer and tells the business's webhooks. */
export async function setPermission(businessId: number, customerId: number, input: { response: "accept" | "reject"; permanent?: boolean; source: Source }): Promise<CallPermissionState> {
  const status: CallPermissionStatus = input.response === "reject" ? "none" : input.permanent ? "permanent" : "temporary";
  const expires = status === "temporary" ? sql`now() + make_interval(hours => ${TEMPORARY_PERMISSION_HOURS})` : sql`NULL`;
  await db.execute(sql`
    INSERT INTO business_call_permissions (business_id, customer_id, status, expires_at, source, unanswered_streak, updated_at)
    VALUES (${businessId}, ${customerId}, ${status}, ${expires}, ${input.source}, 0, now())
    ON CONFLICT (business_id, customer_id) DO UPDATE SET status = EXCLUDED.status, expires_at = EXCLUDED.expires_at,
      source = EXCLUDED.source, unanswered_streak = 0, updated_at = now()`);
  const state = await permissionState(businessId, customerId);
  const { emitBusinessEvent } = await import("../webhooks/service");
  emitBusinessEvent(businessId, "call_permission.reply", {
    customerId, response: input.response, isPermanent: state.status === "permanent", expiresAt: state.expiresAt, source: input.source,
  });
  return state;
}

/** May this business call this customer now? An error message (with WhatsApp's code) or null. */
export async function businessCallGate(businessId: number, customerId: number): Promise<{ code: string; message: string } | null> {
  const state = await permissionState(businessId, customerId);
  if (state.status === "none") {
    return { code: "NO_CALL_PERMISSION", message: "This customer hasn't allowed calls from your business. Ask for call permission in the chat first." };
  }
  const [c] = rows<{ n: number }>(await db.execute(sql`
    SELECT count(*)::int AS n FROM business_calls WHERE business_id = ${businessId} AND outcome = 'connected' AND created_at > now() - interval '24 hours'`));
  if ((c?.n ?? 0) >= MAX_CONNECTED_CALLS_PER_DAY) {
    return { code: "CALL_LIMIT_REACHED", message: `Your business reached ${MAX_CONNECTED_CALLS_PER_DAY} connected calls in 24 hours. Try again later.` };
  }
  return null;
}

/** The customer record of a business for the person being called (by app user or phone). */
export async function customerForCallee(businessId: number, calleeUserId: number | null, normalizedPhone: string | null): Promise<number | null> {
  const [row] = await db.select({ id: customers.id }).from(customers).where(and(
    eq(customers.businessId, businessId),
    calleeUserId != null ? eq(customers.linkedUserId, calleeUserId) : eq(customers.normalizedPhone, normalizedPhone ?? "-"),
  )).limit(1);
  if (row) return row.id;
  if (calleeUserId != null && normalizedPhone) {
    const [byPhone] = await db.select({ id: customers.id }).from(customers)
      .where(and(eq(customers.businessId, businessId), eq(customers.normalizedPhone, normalizedPhone))).limit(1);
    return byPhone?.id ?? null;
  }
  return null;
}

export async function recordBusinessCall(callId: string, businessId: number, customerId: number): Promise<void> {
  await db.execute(sql`INSERT INTO business_calls (call_id, business_id, customer_id) VALUES (${callId}, ${businessId}, ${customerId}) ON CONFLICT DO NOTHING`);
}

/**
 * Called when any call ends. For a business-initiated call: a connected call
 * resets the unanswered count and the request limits; an unanswered one
 * counts up (2: ask the customer to reconsider, 4: permission removed).
 */
export async function settleBusinessCall(callId: string, answered: boolean): Promise<void> {
  const [call] = rows<{ business_id: number; customer_id: number }>(await db.execute(sql`
    UPDATE business_calls SET outcome = ${answered ? "connected" : "unanswered"}, ended_at = now()
    WHERE call_id = ${callId} AND outcome IS NULL RETURNING business_id, customer_id`));
  if (!call) return;
  if (answered) {
    await db.execute(sql`
      UPDATE business_call_permissions SET unanswered_streak = 0, last_connected_at = now(), updated_at = now()
      WHERE business_id = ${call.business_id} AND customer_id = ${call.customer_id}`);
    return;
  }
  const [p] = rows<{ unanswered_streak: number }>(await db.execute(sql`
    UPDATE business_call_permissions SET unanswered_streak = unanswered_streak + 1, updated_at = now()
    WHERE business_id = ${call.business_id} AND customer_id = ${call.customer_id} RETURNING unanswered_streak`));
  const streak = Number(p?.unanswered_streak ?? 0);
  if (streak === RECONSIDER_AFTER_UNANSWERED) {
    await systemNotice(call.business_id, call.customer_id,
      "You missed 2 calls from this business. You can change whether they may call you.", { callPermissionReconsider: true });
  } else if (streak >= REVOKE_AFTER_UNANSWERED) {
    await setPermission(call.business_id, call.customer_id, { response: "reject", source: "automatic" });
    await systemNotice(call.business_id, call.customer_id,
      "Calls from this business were turned off after 4 missed calls. You can allow them again any time.", { callPermissionRevoked: true });
  }
}

/** A customer called the business: temporary permission to call back, if the business turned that on. */
export async function grantOnCustomerCall(businessId: number, customerUserId: number): Promise<void> {
  const { getMessagingSettings } = await import("./business-directory");
  const settings = await getMessagingSettings(businessId);
  if (!settings?.callbackPermission) return;
  const [customer] = await db.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, customerUserId))).limit(1);
  if (!customer) return;
  const state = await permissionState(businessId, customer.id);
  if (state.status === "permanent") return;
  await setPermission(businessId, customer.id, { response: "accept", permanent: false, source: "callback" });
}

async function systemNotice(businessId: number, customerId: number, content: string, meta: Record<string, unknown>): Promise<void> {
  try {
    const [conv] = await db.select({ id: businessConversations.id }).from(businessConversations)
      .where(and(eq(businessConversations.businessId, businessId), eq(businessConversations.customerId, customerId))).limit(1);
    if (!conv) return;
    const { businessActorUserId } = await import("./api-routes");
    const { sendBusinessAgentMessage } = await import("./service");
    await sendBusinessAgentMessage({
      businessId, businessConversationId: conv.id, authenticatedUserId: await businessActorUserId(businessId),
      content, systemUpdate: true, extraMetadata: meta,
    });
  } catch (error) {
    logger.warn("CallPermissions", `notice not sent: ${String(error)}`);
  }
}

/** Free-form request inside the 24-hour window (a chat message with Allow buttons). */
export async function sendPermissionRequest(businessId: number, businessConversationId: number, actorUserId: number, text?: string) {
  const [conv] = await db.select({ customerId: businessConversations.customerId }).from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
  if (!conv?.customerId) return { status: 404, error: "Conversation not found" } as const;
  const limit = await requestLimitError(businessId, conv.customerId);
  if (limit) return { status: 429, code: "CALL_PERMISSION_LIMIT", error: limit } as const;
  const { sendBusinessAgentMessage } = await import("./service");
  try {
    const sent = await sendBusinessAgentMessage({
      businessId, businessConversationId, authenticatedUserId: actorUserId,
      content: (text?.trim() || "May we call you about this? You can choose how long.").slice(0, 1024),
      extraMetadata: { callPermissionRequest: true },
    });
    await recordPermissionRequest(businessId, conv.customerId, sent.message.id);
    return { status: 201, messageId: sent.message.id } as const;
  } catch (error) {
    const { enforcementErrorBody } = await import("./policy");
    const locked = enforcementErrorBody(error);
    if (locked) return { status: 403, ...locked } as const;
    if ((error as Error)?.name === "ServiceWindowClosedError") {
      return { status: 409, code: "SERVICE_WINDOW_CLOSED", error: "The customer hasn't written in 24 hours. Send an approved template with a call permission request instead." } as const;
    }
    throw error;
  }
}

const replySchema = z.object({
  response: z.enum(["accept", "reject"]),
  permanent: z.boolean().optional(),
  /** The request message being answered (absent when changed from the business profile). */
  messageId: z.number().int().positive().optional(),
});

export function registerCallPermissionRoutes(app: Express): void {
  const team = [requireAuth, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_SEND)];
  const ids = (req: Request) => {
    const businessId = Number(req.params.businessId);
    return Number.isSafeInteger(businessId) && businessId > 0 ? businessId : null;
  };

  // Business: ask for permission (free-form, inside the 24-hour window).
  app.post("/api/business/:businessId/conversations/:conversationId/call-permission", ...team, async (req: Request, res: Response) => {
    const businessId = ids(req), conversationId = Number(req.params.conversationId);
    if (!businessId || !Number.isSafeInteger(conversationId) || conversationId <= 0) return res.status(400).json({ success: false, error: "Invalid id" });
    const parsed = z.object({ text: z.string().trim().max(1024).optional() }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: "Check the text." });
    try {
      const out = await sendPermissionRequest(businessId, conversationId, req.user!.id, parsed.data.text);
      if (out.status !== 201) return res.status(out.status).json({ success: false, code: "code" in out ? out.code : undefined, error: out.error });
      return res.status(201).json({ success: true, messageId: out.messageId });
    } catch (error) {
      logger.error("CallPermissions", "request failed", error as Error);
      return res.status(500).json({ success: false, error: "Could not send. Try again." });
    }
  });

  // Business: a customer's current permission.
  app.get("/api/business/:businessId/customers/:customerId/call-permission", ...team, async (req: Request, res: Response) => {
    const businessId = ids(req), customerId = Number(req.params.customerId);
    if (!businessId || !Number.isSafeInteger(customerId) || customerId <= 0) return res.status(400).json({ success: false, error: "Invalid id" });
    const [own] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), eq(customers.businessId, businessId)));
    if (!own) return res.status(404).json({ success: false, error: "Customer not found" });
    const state = await permissionState(businessId, customerId);
    return res.json({ success: true, permission: { ...state, canRequest: (await requestLimitError(businessId, customerId)) === null } });
  });

  // Customer: my permission for this business.
  app.get("/api/messaging/business/:businessId/call-permission", requireAuth, async (req: Request, res: Response) => {
    const businessId = ids(req);
    if (!businessId) return res.status(400).json({ success: false, error: "Invalid id" });
    const [customer] = await db.select({ id: customers.id }).from(customers)
      .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, req.user!.id))).limit(1);
    const state = customer ? await permissionState(businessId, customer.id) : { status: "none", expiresAt: null, unansweredStreak: 0, source: null };
    return res.json({ success: true, permission: state });
  });

  // Customer: answer a request, or change the permission any time (business profile).
  app.post("/api/messaging/business/:businessId/call-permission", requireAuth, async (req: Request, res: Response) => {
    const businessId = ids(req);
    if (!businessId) return res.status(400).json({ success: false, error: "Invalid id" });
    const parsed = replySchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: "Choose allow or don't allow." });
    const [customer] = await db.select({ id: customers.id }).from(customers)
      .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, req.user!.id))).limit(1);
    if (!customer) return res.status(404).json({ success: false, error: "You don't have a chat with this business." });
    if (parsed.data.messageId) {
      // It must be a request from this business in this customer's own chat.
      const [msg] = rows<{ id: number }>(await db.execute(sql`
        SELECT m.id FROM messaging_messages m JOIN business_conversations bc ON bc.conversation_id = m.conversation_id
        WHERE m.id = ${parsed.data.messageId} AND bc.business_id = ${businessId} AND bc.customer_id = ${customer.id}
          AND (m.metadata->>'callPermissionRequest')::boolean IS TRUE`));
      if (!msg) return res.status(404).json({ success: false, error: "Request not found." });
    }
    const state = await setPermission(businessId, customer.id, { response: parsed.data.response, permanent: parsed.data.permanent, source: "user_action" });
    // The answer shows in the chat for both sides, like WhatsApp's call_permission_reply.
    const label = parsed.data.response === "reject" ? "📵 Don't allow calls"
      : state.status === "permanent" ? "📞 Always allow calls" : "📞 Allow calls for 7 days";
    try {
      const { sendUserInitiatedMessage } = await import("./service");
      await sendUserInitiatedMessage({
        businessId, authenticatedUserId: req.user!.id, content: label, replyToMessageId: parsed.data.messageId,
        extraMetadata: { callPermissionReply: { response: parsed.data.response, isPermanent: state.status === "permanent", expiresAt: state.expiresAt, source: "user_action" } },
      });
    } catch (error) {
      if ((error as Error)?.name === "BusinessBlockedError") return res.json({ success: true, permission: state });
      logger.warn("CallPermissions", `reply message not sent: ${String(error)}`);
    }
    return res.json({ success: true, permission: state });
  });
}
