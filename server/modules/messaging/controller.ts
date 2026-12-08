import { zodMessage } from "../zod-message";
import type { Request, Response } from "express";
import { z } from "zod";
import { logger } from "../../observability";
import {
  createBusinessConversation,
  getBusinessConversation,
  listMessages,
  sendUserInitiatedMessage,
  sendBusinessAgentMessage,
  listBusinessConversations,
  claimConversation,
  unassignConversation,
  adminSetConversationAssignment,
  listEligibleAssignees,
  getPublicBusinessIdentity,
  listUserInitiatedMessages,
  listUserBusinessThreads,
  InvalidParticipantError,
  NotFoundError,
  NotAParticipantError,
  SenderIdentityMismatchError,
  AssignmentConflictError,
  NotYourAssignmentError,
  InvalidAssigneeError,
  type ConversationAssignmentFilter,
  BusinessBlockedError,
} from "./service";
import { subscribeToBusinessEvents, subscribeToConsumerEvents, type MessagingRealtimeEvent } from "./realtime";
import { MESSAGING_PARTICIPANT_TYPE, CUSTOMER_CONSENT_CHANNEL, customers, businessConversations } from "@shared/schema";
import { acknowledgeBusinessReads, acknowledgeConsumerDeliveries } from "./delivery";
import { getMessagingSettings, getPublicBusinessProfile, searchBusinesses, updateMessagingSettings } from "./business-directory";
import { viewerTranslationLanguage, withTranslations } from "./translate";
import { attachmentInputSchema, AttachmentNotOwnedError } from "./attachments";
import { isTyping } from "./reactions";
import { addressSchema, messageButtonsSchema, messageCarouselSchema, messageContactSchema, messageContactsSchema, messageListSchema } from "./template-send";
import { getCustomerConsents, setChannelConsent } from "../customers/service";
import { db } from "../../db";
import { and, eq, sql } from "drizzle-orm";

function badRequest(res: Response, msg: string) {
  return res.status(400).json({ success: false, error: msg });
}

const createConversationSchema = z.object({
  additionalParticipants: z.array(z.object({
    participantType: z.enum([MESSAGING_PARTICIPANT_TYPE.USER, MESSAGING_PARTICIPANT_TYPE.BUSINESS]),
    participantId: z.number().int().positive(),
    role: z.string().optional(),
  })).max(50).optional(),
});

export async function createConversation(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  const parsed = createConversationSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, zodMessage(parsed.error));

  try {
    const result = await createBusinessConversation({
      businessId,
      additionalParticipants: parsed.data.additionalParticipants,
    });
    return res.status(201).json({ success: true, conversation: result });
  } catch (error) {
    if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof InvalidParticipantError) return badRequest(res, error.message);
    logger.error("Messaging", "Failed to create business conversation", error as Error);
    return res.status(500).json({ success: false, error: "Failed to create conversation" });
  }
}

export async function getConversation(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");

  const result = await getBusinessConversation(businessId, conversationId);
  if (!result) return res.status(404).json({ success: false, error: "Conversation not found" });
  return res.json({ success: true, conversation: result });
}

const ASSIGNMENT_FILTER_VALUES: ConversationAssignmentFilter[] = ["all", "mine", "unassigned"];

// P1-5: the Business Inbox's conversation list -- see listBusinessConversations's
// doc comment in service.ts for why this route didn't already exist.
// P1-6: added the ?assignment= filter; "mine" resolves against req.user.id,
// never a client-supplied user id.
export async function listConversations(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  const rawAssignment = typeof req.query.assignment === "string" ? req.query.assignment : "all";
  if (!ASSIGNMENT_FILTER_VALUES.includes(rawAssignment as ConversationAssignmentFilter)) {
    return badRequest(res, "Invalid assignment filter");
  }
  const assignment = rawAssignment as ConversationAssignmentFilter;

  try {
    const conversations = await listBusinessConversations(businessId, { assignment, viewerUserId: req.user!.id });
    return res.json({ success: true, conversations });
  } catch (error) {
    logger.error("Messaging", "Failed to list business conversations", error as Error);
    return res.status(500).json({ success: false, error: "Failed to load conversations" });
  }
}

// P1-6: self-claim -- authenticatedUserId always from req.user.id.
export async function claimConversationHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");

  try {
    const conversation = await claimConversation(businessId, conversationId, req.user!.id);
    return res.json({ success: true, conversation });
  } catch (error) {
    if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof AssignmentConflictError) return res.status(409).json({ success: false, error: error.message });
    logger.error("Messaging", "Failed to claim conversation", error as Error);
    return res.status(500).json({ success: false, error: "Failed to claim conversation" });
  }
}

// P1-6: self-unassign -- authenticatedUserId always from req.user.id; only
// releases the caller's OWN assignment (see unassignConversation's doc
// comment in service.ts for why this doesn't let anyone clear anyone
// else's).
export async function unassignConversationHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");

  try {
    const conversation = await unassignConversation(businessId, conversationId, req.user!.id);
    return res.json({ success: true, conversation });
  } catch (error) {
    if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof NotYourAssignmentError) return res.status(403).json({ success: false, error: error.message });
    logger.error("Messaging", "Failed to unassign conversation", error as Error);
    return res.status(500).json({ success: false, error: "Failed to unassign conversation" });
  }
}

// P1-7: company_admin/super_admin-only. assigneeUserId: a positive integer
// to assign/reassign, or null to unassign -- never omitted-vs-null
// ambiguity (z.object requires the key; .nullable() accepts exactly
// `null`, not undefined), so "clear the assignment" is always explicit.
const assignmentSchema = z.object({
  assigneeUserId: z.number().int().positive().nullable(),
});

// P1-7: route-gated by requireRole("company_admin", "super_admin") (see
// routes.ts) -- actingUserId always req.user.id, targetUserId always the
// validated request body field, both businessId/conversationId always the
// URL params. No field here can be used to spoof who is acting.
export async function setConversationAssignmentHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");

  const parsed = assignmentSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, zodMessage(parsed.error));

  try {
    const conversation = await adminSetConversationAssignment(businessId, conversationId, req.user!.id, parsed.data.assigneeUserId);
    return res.json({ success: true, conversation });
  } catch (error) {
    if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof InvalidAssigneeError) return res.status(403).json({ success: false, error: error.message });
    logger.error("Messaging", "Failed to set conversation assignment", error as Error);
    return res.status(500).json({ success: false, error: "Failed to update assignment" });
  }
}

// P1-7: same role gate as setConversationAssignmentHandler -- this list is
// only ever consumed by the admin reassignment picker.
export async function listEligibleAssigneesHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  try {
    const members = await listEligibleAssignees(businessId);
    return res.json({ success: true, members });
  } catch (error) {
    logger.error("Messaging", "Failed to list eligible assignees", error as Error);
    return res.status(500).json({ success: false, error: "Failed to load members" });
  }
}

// A shared place: coordinates must be real; name/address are optional labels.
const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  name: z.string().trim().max(120).optional(),
  address: z.string().trim().max(300).optional(),
});

const createMessageSchema = z.object({
  // Optional, and NEVER trusted as the write value -- see service.ts's
  // createMessage doc comment. Consistency-check only against the sender
  // identity resolved server-side from the authenticated user (P1 fix,
  // 2026-08-23).
  senderParticipantId: z.number().int().positive().optional(),
  content: z.string().max(8192).default(""),
  messageType: z.string().optional(),
  attachment: attachmentInputSchema.optional(),
  replyToMessageId: z.number().int().positive().optional(),
  location: locationSchema.optional(),
  // Interactive reply: up to 3 buttons under the text (inside 24 h).
  buttons: messageButtonsSchema.optional(),
  // List menu: one button that opens up to 10 options (inside 24 h).
  list: messageListSchema.optional(),
  // A contact card (name + phone).
  contact: messageContactSchema.optional(),
  // Ask the customer to share their location ("Send location" button under the text).
  requestLocation: z.boolean().optional(),
  // Several contact cards at once (up to 257, like WhatsApp).
  contacts: messageContactsSchema.optional(),
  // Ask for a delivery address (India): the customer fills in a structured form.
  requestAddress: z.boolean().optional(),
  // Media carousel: 2–10 swipeable photo/video cards with buttons, under the text.
  carousel: messageCarouselSchema.optional(),
  // A sticker: an uploaded WebP/PNG up to 500 KB, shown without a bubble.
  sticker: attachmentInputSchema.extend({
    mimeType: z.enum(["image/webp", "image/png"], { errorMap: () => ({ message: "Stickers are WebP or PNG images" }) }),
    sizeBytes: z.number().int().positive().max(500 * 1024, "A sticker can be up to 500 KB").optional(),
  }).optional(),
  // category is deliberately NOT accepted here -- structural governance,
  // see doc 24 section 6. Any category field in the request body is ignored.
}).refine((v) => v.content.trim() || v.attachment || v.location || v.contact || v.contacts?.length || v.sticker, { message: "content must not be empty" })
  .refine((v) => !v.contacts?.length || (!v.contact && !v.attachment && !v.location && !v.buttons?.length && !v.list && !v.carousel), { message: "Send contact cards on their own" })
  .refine((v) => !v.requestAddress || (v.content.trim() && !v.buttons?.length && !v.list && !v.attachment && !v.location && !v.contact && !v.carousel && !v.requestLocation), { message: "An address request goes with a text message on its own, e.g. \"Where should we deliver?\"" })
  .refine((v) => !v.carousel || (v.content.trim() && v.content.trim().length <= 1024 && !v.buttons?.length && !v.list && !v.attachment && !v.location && !v.contact && !v.requestLocation), { message: "A carousel goes under a text message (up to 1024 characters), without other buttons, files or a location" })
  .refine((v) => !v.sticker || (!v.content.trim() && !v.attachment && !v.location && !v.contact && !v.buttons?.length && !v.list), { message: "Send a sticker on its own" })
  .refine((v) => !v.buttons?.length || v.content.trim(), { message: "Buttons go with a text message" })
  .refine((v) => !v.list || (v.content.trim() && !v.buttons?.length && !v.attachment && !v.location && !v.contact), { message: "A list menu goes with a text message, without buttons, files or a location" })
  .refine((v) => !v.contact || (!v.attachment && !v.location && !v.buttons?.length), { message: "Send a contact card on its own" })
  .refine((v) => !v.requestLocation || (v.content.trim() && !v.buttons?.length && !v.list && !v.attachment && !v.location && !v.contact), { message: "A location request goes with a text message on its own, e.g. \"Share your location for delivery\"" });

export async function postMessage(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");

  const parsed = createMessageSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.message === "content must not be empty")) return badRequest(res, "content must not be empty");
    return badRequest(res, zodMessage(parsed.error));
  }

  try {
    // P1-5: sendBusinessAgentMessage (not createMessage directly) --
    // auto-joins the authenticated, already-authorized agent as a
    // participant on first reply to a conversation, so the Business Inbox
    // works for any agent, not only whoever happened to create the
    // conversation. See its doc comment in service.ts for the full
    // reasoning; sender identity/tenant checks are unchanged.
    const result = await sendBusinessAgentMessage({
      businessId,
      businessConversationId: conversationId,
      authenticatedUserId: req.user!.id,
      senderParticipantId: parsed.data.senderParticipantId,
      content: parsed.data.content,
      messageType: parsed.data.messageType,
      attachment: parsed.data.sticker ?? parsed.data.attachment,
      sticker: !!parsed.data.sticker,
      replyToMessageId: parsed.data.replyToMessageId,
      location: parsed.data.location,
      buttons: parsed.data.buttons,
      list: parsed.data.list,
      contact: parsed.data.contact,
      contacts: parsed.data.contacts,
      locationRequest: parsed.data.requestLocation,
      addressRequest: parsed.data.requestAddress,
      carousel: parsed.data.carousel,
    });
    return res.status(201).json({ success: true, ...result });
  } catch (error) {
    if ((error as Error)?.message === "VALIDATION_REPLY_TARGET") return badRequest(res, "The message you replied to isn't in this chat.");
    if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof NotAParticipantError) return res.status(403).json({ success: false, error: error.message });
    if (error instanceof SenderIdentityMismatchError) return res.status(403).json({ success: false, error: error.message });
    if (error instanceof AttachmentNotOwnedError) return res.status(403).json({ success: false, error: error.message });
    if ((error as Error)?.name === "ServiceWindowClosedError") {
      return res.status(409).json({ success: false, code: "SERVICE_WINDOW_CLOSED", error: (error as Error).message });
    }
    if ((error as Error)?.name === "TemplateSendError") {
      const e = error as Error & { status?: number; code?: string };
      return res.status(e.status ?? 400).json({ success: false, code: e.code, error: e.message });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message === "VALIDATION_EMPTY_CONTENT") return badRequest(res, "content must not be empty");
    if (message === "VALIDATION_CONTENT_TOO_LONG") return badRequest(res, "content exceeds maximum length");
    logger.error("Messaging", "Failed to create message", error as Error);
    return res.status(500).json({ success: false, error: "Failed to create message" });
  }
}

// P1-2 (2026-08-25): consumer-facing entry point -- a normal NeuraTalk user
// (not a business employee) messaging a business. Same content limit
// (8192) as createMessageSchema above -- that's the existing canonical
// messaging limit (also enforced again server-side in
// sendUserInitiatedMessage -> createMessageTx), not a new one invented
// here. No senderParticipantId field: unlike postMessage (used by an
// already-a-participant business agent replying inside a known
// conversation), this caller never knows the conversation/participant ids
// up front -- sendUserInitiatedMessage resolves/creates all of that itself.
const sendUserMessageSchema = z.object({
  content: z.string().max(8192).default(""),
  messageType: z.string().optional(),
  attachment: attachmentInputSchema.optional(),
  replyToMessageId: z.number().int().positive().optional(),
  location: locationSchema.optional(),
  // Tapped a quick-reply button on a business message.
  buttonReply: z.object({ messageId: z.number().int().positive(), buttonId: z.string().trim().min(1).max(40) }).optional(),
  // Answered the business's address request (sent as a reply to it).
  address: addressSchema.optional(),
}).refine((v) => v.content.trim() || v.attachment || v.location || v.buttonReply || v.address, { message: "content must not be empty" })
  .refine((v) => !v.address || v.replyToMessageId, { message: "Send the address as a reply to the business's request" });

export async function sendUserMessage(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  const parsed = sendUserMessageSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.message === "content must not be empty")) return badRequest(res, "content must not be empty");
    return badRequest(res, zodMessage(parsed.error));
  }

  try {
    // authenticatedUserId comes exclusively from the session (req.user.id,
    // set by requireAuth from the verified token/cookie) -- never from
    // req.body, and sendUserMessageSchema above has no field a client could
    // use to supply a competing id even if it tried.
    const result = await sendUserInitiatedMessage({
      businessId,
      authenticatedUserId: req.user!.id,
      content: parsed.data.content,
      messageType: parsed.data.messageType,
      attachment: parsed.data.attachment,
      replyToMessageId: parsed.data.replyToMessageId,
      location: parsed.data.location,
      buttonReply: parsed.data.buttonReply,
      address: parsed.data.address,
    });
    // "Stop offers" button, or replying STOP: no more marketing from this business.
    const stopped = parsed.data.buttonReply?.buttonId === "stop" || /^\s*stop\s*$/i.test(parsed.data.content ?? "");
    let offersStopped = false;
    if (stopped) {
      try {
        const [customer] = await db.select({ id: customers.id }).from(customers)
          .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, req.user!.id)));
        if (customer) {
          await setChannelConsent(businessId, req.user!.id, customer.id, CUSTOMER_CONSENT_CHANNEL.MARKETING, false, "stop_reply");
          offersStopped = true;
          void import("../webhooks/service").then((m) => m.emitBusinessEvent(businessId, "customer.preferences", {
            customerId: customer.id, marketing: "stopped", source: "stop_reply", at: new Date().toISOString(),
          })).catch(() => undefined);
        }
      } catch (err) {
        logger.warn("Messaging", `STOP opt-out failed: ${String(err)}`);
      }
    }
    return res.status(201).json({ success: true, ...result, ...(offersStopped ? { offersStopped: true } : {}) });
  } catch (error) {
    if ((error as Error)?.message === "VALIDATION_REPLY_TARGET") return badRequest(res, "The message you replied to isn't in this chat.");
    if ((error as Error)?.message === "VALIDATION_BUTTON") return badRequest(res, "That button isn't on a message in this chat.");
    if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
    if (error instanceof AttachmentNotOwnedError) return res.status(403).json({ success: false, error: error.message });
    // Blocked this business: unblock first (as in WhatsApp).
    if (error instanceof BusinessBlockedError) return res.status(409).json({ success: false, code: "BUSINESS_BLOCKED", error: error.message });
    if ((error as Error)?.message === "VALIDATION_ADDRESS_TARGET") return badRequest(res, "Send the address as a reply to the business's address request.");
    if ((error as Error)?.name === "BlockedByBusinessError") return res.status(403).json({ success: false, code: "BLOCKED_BY_BUSINESS", error: (error as Error).message });
    // Not expected on this path (sendUserInitiatedMessage always resolves/
    // creates the caller's own participant before creating the message),
    // but mapped defensively for consistency with postMessage above rather
    // than falling through to a generic 500 if the invariant ever changes.
    if (error instanceof NotAParticipantError) return res.status(403).json({ success: false, error: error.message });
    if (error instanceof SenderIdentityMismatchError) return res.status(403).json({ success: false, error: error.message });
    const message = error instanceof Error ? error.message : String(error);
    if (message === "VALIDATION_EMPTY_CONTENT") return badRequest(res, "content must not be empty");
    if (message === "VALIDATION_CONTENT_TOO_LONG") return badRequest(res, "content exceeds maximum length");
    logger.error("Messaging", "Failed to send user-initiated message", error as Error);
    return res.status(500).json({ success: false, error: "Failed to send message" });
  }
}

/** Blue ticks for the customer: everything they sent in this chat is read. */
export async function markConversationRead(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");
  const [conv] = await db.select({ id: businessConversations.id }).from(businessConversations)
    .where(and(eq(businessConversations.id, conversationId), eq(businessConversations.businessId, businessId)));
  if (!conv) return res.status(404).json({ success: false, error: "Conversation not found" });
  const marked = await acknowledgeBusinessReads(businessId, conversationId);
  return res.json({ success: true, marked });
}

export async function getMessages(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const conversationId = Number(req.params.id);
  if (!Number.isFinite(businessId) || !Number.isFinite(conversationId)) return badRequest(res, "Invalid id");

  const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
  const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
  if (limit !== undefined && !Number.isFinite(limit)) return badRequest(res, "Invalid limit");
  if (offset !== undefined && !Number.isFinite(offset)) return badRequest(res, "Invalid offset");

  // An agent opening the latest page of a conversation has read it.
  // Software reading through the API can pass ?markRead=false and mark it
  // read later with POST .../read (when a person has really seen it).
  if (!offset && req.query.markRead !== "false") {
    await acknowledgeBusinessReads(businessId, conversationId).catch((error) => {
      logger.warn("Messaging", `read receipt failed: ${String(error)}`);
    });
  }
  const result = await listMessages(businessId, conversationId, { limit, offset });
  if (!result) return res.status(404).json({ success: false, error: "Conversation not found" });
  // The agent reads the customer's messages in the agent's own language.
  const language = await viewerTranslationLanguage(req.user!.id).catch(() => null);
  const messages = await withTranslations(result.messages, language, (m) => m.deliveryToCustomer != null);
  const customerTyping = result.conversationId ? await isTyping(result.conversationId, "customer") : false;
  const { conversationId: _c, ...rest } = result;
  return res.json({ success: true, ...rest, messages, customerTyping });
}

// P1-3A Part A: consumer-facing, requireAuth only (see routes.ts) -- any
// authenticated NeuraTalk user may look up a business's public identity,
// not just its members. getPublicBusinessIdentity's explicit column list is
// the actual safety boundary; this handler adds no further filtering.
export async function getBusinessIdentity(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  try {
    const identity = await getPublicBusinessIdentity(businessId);
    if (!identity) return res.status(404).json({ success: false, error: "Business not found" });
    return res.json({ success: true, business: identity });
  } catch (error) {
    logger.error("Messaging", "Failed to fetch business identity", error as Error);
    return res.status(500).json({ success: false, error: "Failed to load business" });
  }
}

// P1-3A Part B: consumer-facing read counterpart to sendUserMessage.
// authenticatedUserId comes exclusively from req.user.id, exactly like
// sendUserMessage -- there is no query/body field that could supply a
// competing identity. requireAuth only (see routes.ts), no
// requireCompanyAccess: the caller reads THEIR OWN conversation with this
// business, not the business's internal conversation list.
export async function getUserMessages(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
  const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
  if (limit !== undefined && !Number.isFinite(limit)) return badRequest(res, "Invalid limit");
  if (offset !== undefined && !Number.isFinite(offset)) return badRequest(res, "Invalid offset");

  try {
    // Their app is fetching these messages: delivered (double grey tick).
    await acknowledgeConsumerDeliveries(businessId, req.user!.id, "delivered").catch((error) => {
      logger.warn("Messaging", `delivery receipt failed: ${String(error)}`);
    });
    const result = await listUserInitiatedMessages(businessId, req.user!.id, { limit, offset });
    // The customer reads the business's messages in their own language.
    const language = await viewerTranslationLanguage(req.user!.id).catch(() => null);
    const messages = await withTranslations(result.messages, language, (m) => result.viewerParticipantId != null && m.senderParticipantId === result.viewerParticipantId);
    const businessTyping = "conversationId" in result && result.conversationId ? await isTyping(result.conversationId, "business") : false;
    const { conversationId: _c, ...rest } = result as typeof result & { conversationId?: number };
    return res.json({ success: true, ...rest, messages, businessTyping });
  } catch (error) {
    logger.error("Messaging", "Failed to fetch user-initiated messages", error as Error);
    return res.status(500).json({ success: false, error: "Failed to load messages" });
  }
}

const SSE_HEARTBEAT_MS = 20_000;

/**
 * P2: shared SSE plumbing (headers, ready frame, heartbeat, close cleanup)
 * -- deliberately mirrors server/personal-chat-routes.ts's
 * /api/personal-chats/stream handler's exact shape, since that's the only
 * other place in this codebase this pattern has been proven in production.
 * `subscribe` is one of subscribeToBusinessEvents/subscribeToConsumerEvents
 * (already called with the caller-verified businessId/userId before this
 * runs) and `project` narrows a raw MessagingRealtimeEvent down to exactly
 * what this specific audience (consumer vs. agent) is allowed to see --
 * see toConsumerFrame/toInboxFrame below.
 */
function runMessagingSseStream(
  req: Request,
  res: Response,
  subscribe: (listener: (event: MessagingRealtimeEvent) => void) => () => void,
  project: (event: MessagingRealtimeEvent) => Record<string, unknown> | null,
): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (payload: Record<string, unknown>) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  send({ type: "ready", emittedAt: new Date().toISOString() });

  const heartbeat = setInterval(() => {
    send({ type: "heartbeat", ts: Date.now() });
  }, SSE_HEARTBEAT_MS);

  const listener = (event: MessagingRealtimeEvent) => {
    const frame = project(event);
    if (frame) send(frame);
  };
  const unsubscribe = subscribe(listener);

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
}

// Strips fields a consumer has no legitimate reason to see over the wire:
// customerUserId is purely an internal routing key (their own id, already
// known to them, but not something the wire format needs to repeat), and
// assignment.changed is Business Inbox-only -- a consumer's own chat page
// has no use for who on the business side is handling their conversation
// internally, so that event type is filtered out entirely for this
// audience rather than forwarded and ignored client-side.
function toConsumerFrame(event: MessagingRealtimeEvent): Record<string, unknown> | null {
  if (event.type === "delivery.updated") {
    return { type: event.type, conversationId: event.conversationId, status: event.status, emittedAt: new Date().toISOString() };
  }
  if (event.type === "message.created") {
    return {
      type: event.type,
      conversationId: event.conversationId,
      message: event.message,
      emittedAt: new Date().toISOString(),
    };
  }
  return null;
}

// Inbox frame keeps businessId/conversationId (the panel needs both to
// decide which cached query to invalidate) but still never includes
// customerUserId -- that field only ever exists to route the event to the
// right consumer stream locally in realtime.ts, it has no purpose once
// the event reaches an authorized agent's browser.
function toInboxFrame(event: MessagingRealtimeEvent): Record<string, unknown> | null {
  const { customerUserId: _drop, ...rest } = event as any;
  return { ...rest, emittedAt: new Date().toISOString() };
}

// P2: consumer-facing stream, same requireAuth-only reasoning as
// getUserMessages/sendUserMessage above (see routes.ts) -- the caller
// reads/subscribes to THEIR OWN conversation with this business, not the
// business's internal event feed. userId passed to subscribeToConsumerEvents
// is ALWAYS req.user.id -- there is no query/body field that could name a
// different user, so this can never be used to eavesdrop on someone else's
// conversation regardless of what businessId is supplied (an invalid/
// unrelated businessId just means the subscription never matches any
// published event, not an error -- consistent with getUserMessages's own
// "no conversation yet -> empty result" behavior rather than a 404).
export async function streamUserMessages(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  runMessagingSseStream(
    req,
    res,
    (listener) => subscribeToConsumerEvents(req.user!.id, businessId, listener),
    toConsumerFrame,
  );
}

// P2: Business Inbox stream. Same RBAC stack as listConversations/
// getMessages (requireAuth + requireCompanyAccess + requirePermission
// MESSAGING_VIEW, enforced in routes.ts before this ever runs) -- this
// handler adds no authorization logic of its own, matching every other
// handler in this file. businessId is the validated URL param (already
// confirmed to belong to req.user's own organization by
// requireCompanyAccess), never client-suppliable beyond that check.
export async function streamBusinessConversations(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");

  runMessagingSseStream(
    req,
    res,
    (listener) => subscribeToBusinessEvents(businessId, listener),
    toInboxFrame,
  );
}

// Consumer: the "Business" inbox -- every business this user has a chat with.
export async function getUserBusinessThreads(req: Request, res: Response) {
  try {
    const threads = await listUserBusinessThreads(req.user!.id);
    // The app just received these chats (they show in the Chats list with a
    // preview): messages waiting for this person are now delivered, like
    // WhatsApp's double grey tick on the phone. Only businesses with something
    // waiting are touched; failures never block the list.
    await acknowledgeWaitingDeliveries(req.user!.id).catch((error) => {
      logger.warn("Messaging", `thread-list delivery receipt failed: ${String(error)}`);
    });
    return res.json({ success: true, threads });
  } catch (error) {
    logger.error("Messaging", "Failed to list business threads", error as Error);
    return res.status(500).json({ success: false, error: "Failed to load business chats" });
  }
}

/** Businesses with messages still waiting (queued/sent) for this person → mark them delivered. */
async function acknowledgeWaitingDeliveries(userId: number): Promise<void> {
  const result = await db.execute(sql`
    SELECT DISTINCT bc.business_id FROM messaging_deliveries d
    JOIN messaging_participants p ON p.id = d.participant_id
    JOIN business_conversations bc ON bc.conversation_id = p.conversation_id
    JOIN customers c ON c.id = bc.customer_id AND c.linked_user_id = ${userId}
    WHERE d.status IN ('queued', 'sent')
      AND ((p.participant_type = 'customer' AND p.participant_id = c.id) OR (p.participant_type = 'user' AND p.participant_id = ${userId}))
    LIMIT 50`);
  const rows = ((result as unknown as { rows?: Array<{ business_id: number }> }).rows ?? []);
  for (const r of rows) await acknowledgeConsumerDeliveries(Number(r.business_id), userId, "delivered");
}

// Consumer opened the chat: everything addressed to them is read (blue ticks).
export async function markUserThreadRead(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");
  try {
    const updated = await acknowledgeConsumerDeliveries(businessId, req.user!.id, "read");
    return res.json({ success: true, updated });
  } catch (error) {
    logger.error("Messaging", "Failed to mark business chat read", error as Error);
    return res.status(500).json({ success: false, error: "Failed to mark as read" });
  }
}

async function findOwnCustomerRecord(businessId: number, userId: number) {
  const [customer] = await db.select().from(customers)
    .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, userId)));
  return customer ?? null;
}

// Consumer: may this business send me promotional (marketing) messages?
export async function getUserBusinessPreferences(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");
  const customer = await findOwnCustomerRecord(businessId, req.user!.id);
  if (!customer) return res.json({ success: true, promotions: false, known: false, blocked: false });
  const consents = await getCustomerConsents(businessId, customer.id);
  const marketing = consents.find((row: any) => row.channel === CUSTOMER_CONSENT_CHANNEL.MARKETING);
  return res.json({ success: true, known: true, promotions: marketing?.status === "granted", blocked: Boolean(customer.blockedByCustomerAt) });
}

const preferencesSchema = z.object({ promotions: z.boolean() });

// Consumer opt-out / opt-in for promotional messages from one business.
export async function setUserBusinessPreferences(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isFinite(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");
  const parsed = preferencesSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
  const customer = await findOwnCustomerRecord(businessId, req.user!.id);
  if (!customer) return res.status(404).json({ success: false, error: "You have no chat with this business" });
  try {
    await setChannelConsent(businessId, req.user!.id, customer.id, CUSTOMER_CONSENT_CHANNEL.MARKETING, parsed.data.promotions, "customer_app");
    // Like WhatsApp's user_preferences webhook: the customer turned offers off (or back on).
    void import("../webhooks/service").then((m) => m.emitBusinessEvent(businessId, "customer.preferences", {
      customerId: customer.id, marketing: parsed.data.promotions ? "resumed" : "stopped", source: "customer_app", at: new Date().toISOString(),
    })).catch(() => undefined);
    return res.json({ success: true, promotions: parsed.data.promotions });
  } catch (error) {
    logger.error("Messaging", "Failed to update business message preferences", error as Error);
    return res.status(500).json({ success: false, error: "Failed to update preference" });
  }
}
// Consumer: find a business by name / category / city.
export async function searchBusinessesHandler(req: Request, res: Response) {
  const q = typeof req.query.q === "string" ? req.query.q.slice(0, 80) : "";
  try {
    return res.json({ success: true, businesses: await searchBusinesses(q) });
  } catch (error) {
    logger.error("Messaging", "Business search failed", error as Error);
    return res.status(500).json({ success: false, error: "Search failed" });
  }
}

// Consumer: public profile by id (chat header) or by link slug (/b/<slug>).
export async function getBusinessProfileHandler(req: Request, res: Response) {
  const raw = req.params.businessId ?? req.params.slug;
  const key = req.params.businessId !== undefined ? Number(raw) : String(raw ?? "").toLowerCase();
  if (typeof key === "number" && (!Number.isInteger(key) || key <= 0)) return badRequest(res, "Invalid businessId");
  try {
    const business = await getPublicBusinessProfile(key);
    if (!business) return res.status(404).json({ success: false, error: "Business not found" });
    return res.json({ success: true, business });
  } catch (error) {
    logger.error("Messaging", "Business profile failed", error as Error);
    return res.status(500).json({ success: false, error: "Failed to load business" });
  }
}

// Business: chat settings (listed, greeting, away + hours, quick replies).
export async function getMessagingSettingsHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  const settings = await getMessagingSettings(businessId);
  if (!settings) return res.status(404).json({ success: false, error: "Business not found" });
  return res.json({ success: true, settings });
}

export async function updateMessagingSettingsHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  try {
    const settings = await updateMessagingSettings(businessId, req.body ?? {});
    return res.json({ success: true, settings });
  } catch (error) {
    if (error instanceof z.ZodError) return badRequest(res, error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; "));
    logger.error("Messaging", "Failed to save messaging settings", error as Error);
    return res.status(500).json({ success: false, error: "Failed to save settings" });
  }
}
// Consumer: who at the business answers a call from this chat -- the agent
// assigned to it, else whoever last replied, else a company admin. The
// client then places a normal NeuraTalk (translated) call to that person.
export async function getBusinessCallTargetHandler(req: Request, res: Response) {
  const businessId = Number(req.params.businessId);
  if (!Number.isInteger(businessId) || businessId <= 0) return badRequest(res, "Invalid businessId");
  try {
    const { pickBusinessCallee } = await import("./service");
    const target = await pickBusinessCallee(businessId, req.user!.id);
    if (!target) return res.status(404).json({ success: false, error: "No one at this business can take calls right now" });
    return res.json({ success: true, calleeIdentifier: String(target.userId), businessName: target.businessName });
  } catch (error) {
    logger.error("Messaging", "Failed to find business call target", error as Error);
    return res.status(500).json({ success: false, error: "Could not start the call" });
  }
}