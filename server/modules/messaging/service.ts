/**
 * Canonical messaging foundation -- Phase 0 (2026-08-23).
 * See docs/neura-ecosystem/24_CANONICAL_MESSAGING_FOUNDATION.md.
 *
 * Scope: create/read a BusinessConversation and canonical Messages inside
 * it, with tenant isolation, participant validation, and transactional
 * delivery/event fan-out. Nothing here touches the existing AI chat,
 * personal chat, or group chat systems.
 */
import { db } from "../../db";
import {
  messagingConversations,
  businessConversations,
  messagingParticipants,
  messagingMessages,
  messagingDeliveries,
  messagingEvents,
  messagingAttachments,
  users,
  organizations,
  customers,
  MESSAGING_CONVERSATION_TYPE,
  MESSAGING_PARTICIPANT_TYPE,
  MESSAGE_CATEGORY,
  MESSAGE_TYPE,
  MESSAGE_DELIVERY_STATUS,
  MESSAGE_EVENT_TYPE,
  CUSTOMER_STATUS,
  type MessagingParticipantType,
} from "@shared/schema";
import { eq, and, isNull, desc, ne, inArray, sql } from "drizzle-orm";
import { findOrCreateCustomerByLinkedUser } from "../customers/service";
import { pgIntArray } from "./pg-array";
import { waitingRepliesByConversation } from "./needs-reply";
import { logger } from "../../observability";
import { createAuditLog } from "../../audit";
import { AUDIT_ACTION, CUSTOMER_SOURCE } from "@shared/schema";
import { publishMessagingEvent } from "./realtime";
import { deliverCommittedMessage, deliveryStatusByMessage } from "./delivery";
import { revealInAppOtpCodes } from "../otp/reveal";
import { attachReactions, businessParticipantId } from "./reactions";
import { attachmentLabel, attachmentsByMessage, messageTypeFor, shareAttachment, type AttachmentInput, type MessageAttachment } from "./attachments";

export class InvalidParticipantError extends Error {
  constructor(public readonly participantType: string) {
    super(`Invalid or unsupported participant: type=${participantType}`);
    this.name = "InvalidParticipantError";
  }
}
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}
/** The authenticated caller has no participant record in this conversation. */
/** One readable line from a delivery address (same order as template-send.ts addressSummary). */
function deliveryAddressLine(a: Record<string, string | undefined>): string {
  return [a.name, [a.house_number, a.floor_number && `Floor ${a.floor_number}`, a.tower_number, a.building_name].filter(Boolean).join(", "),
    a.address, a.landmark_area, `${a.city ?? ""}, ${a.state ?? ""} ${a.in_pin_code ?? ""}`.trim()].filter(Boolean).join(", ");
}

/** The business blocked this person: their messages don't reach it (like WhatsApp's business block). */
export class BlockedByBusinessError extends Error {
  constructor() {
    super("This business isn't accepting messages from you.");
    this.name = "BlockedByBusinessError";
  }
}

/** The person blocked this business; they must unblock it to write to it. */
export class BusinessBlockedError extends Error {
  constructor() {
    super("You blocked this business. Unblock it to send a message.");
    this.name = "BusinessBlockedError";
  }
}

export class NotAParticipantError extends Error {
  constructor() {
    super("You are not a participant in this conversation");
    this.name = "NotAParticipantError";
  }
}
/**
 * The client supplied a senderParticipantId that does not match the
 * participant record resolved from the authenticated caller's own
 * identity. Never silently substituted -- always rejected (P1 fix,
 * 2026-08-23, see docs/neura-ecosystem/24_CANONICAL_MESSAGING_FOUNDATION.md
 * section 16).
 */
export class SenderIdentityMismatchError extends Error {
  constructor() {
    super("senderParticipantId does not match your own participant identity in this conversation");
    this.name = "SenderIdentityMismatchError";
  }
}

/**
 * Phase 0 only supported participant types with a real backing table to
 * validate against ("strict application-layer validation before accepting
 * the participant" -- participantId is polymorphic and carries no DB FK,
 * see doc 24 section 13). `ai_agent` still has no backing table and is
 * deliberately rejected here, not silently accepted with an unvalidated
 * reference. `customer` gained a real backing table in Phase 4 -- its
 * validation additionally requires `businessId` (passed by the caller, the
 * only participant type that needs it here since USER/BUSINESS ownership
 * isn't scoped the same way) to confirm the customer belongs to the SAME
 * business as this conversation, not just that the row exists somewhere.
 */
async function assertValidParticipant(
  tx: Pick<typeof db, "select">,
  participantType: string,
  participantId: number,
  businessId?: number,
): Promise<void> {
  if (participantType === MESSAGING_PARTICIPANT_TYPE.USER) {
    const [row] = await tx.select({ id: users.id }).from(users).where(eq(users.id, participantId));
    if (!row) throw new InvalidParticipantError(participantType);
    return;
  }
  if (participantType === MESSAGING_PARTICIPANT_TYPE.BUSINESS) {
    const [row] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, participantId));
    if (!row) throw new InvalidParticipantError(participantType);
    return;
  }
  if (participantType === MESSAGING_PARTICIPANT_TYPE.CUSTOMER) {
    const conditions = [eq(customers.id, participantId)];
    if (businessId !== undefined) conditions.push(eq(customers.businessId, businessId));
    const [row] = await tx.select({ id: customers.id }).from(customers).where(and(...conditions));
    if (!row) throw new InvalidParticipantError(participantType);
    return;
  }
  throw new InvalidParticipantError(participantType);
}

export interface CreateBusinessConversationInput {
  businessId: number;
  customerId?: number; // Phase 4/5: when set, wires businessConversations.customerId and is also validated/added as a CUSTOMER-type participant
  additionalParticipants?: Array<{ participantType: MessagingParticipantType; participantId: number; role?: string }>;
}

export interface CreateBusinessConversationResult {
  businessConversation: typeof businessConversations.$inferSelect;
  conversation: typeof messagingConversations.$inferSelect;
  participants: (typeof messagingParticipants.$inferSelect)[];
}

// Same DbLike convention as templates/approvals -- lets this run either
// standalone (own transaction) or composed inside a caller's own
// transaction (Phase 5's campaign send path).
type DbLike = Pick<typeof db, "select" | "update" | "insert" | "delete">;

async function createBusinessConversationTx(
  tx: DbLike,
  input: CreateBusinessConversationInput,
): Promise<CreateBusinessConversationResult> {
  const [business] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.businessId));
  if (!business) throw new NotFoundError("Business not found");

  if (input.customerId !== undefined) {
    await assertValidParticipant(tx, MESSAGING_PARTICIPANT_TYPE.CUSTOMER, input.customerId, input.businessId);
  }

  const [conversation] = await tx.insert(messagingConversations).values({
    type: MESSAGING_CONVERSATION_TYPE.BUSINESS,
    organizationId: input.businessId,
  }).returning();

  const insertedBizConversations = await tx.insert(businessConversations).values({
    conversationId: conversation.id,
    businessId: input.businessId,
    customerId: input.customerId ?? null,
    // Explicit (P1-6): a new conversation always starts unassigned.
    // Postgres would default an omitted nullable column to NULL anyway, so
    // this doesn't change runtime behavior against the real database, but
    // makes the assignment lifecycle's starting state visible here rather
    // than implicit, and matches customerId's own explicit-null convention
    // right above.
    assignedToUserId: null,
  })
    // Backstops business_conversations_business_customer_idx: two
    // concurrent messages/campaign sends to the same customer can both
    // reach this point past findOrCreateCustomerConversation's initial
    // SELECT. Only one businessConversations insert wins; the loser's
    // messagingConversations row above is now orphaned and must be
    // deleted (in this same transaction, not an abort) so the caller can
    // fall through to the winner's actual conversation instead -- a
    // genuine message-send must never fail just because of this race.
    .onConflictDoNothing(
      input.customerId !== undefined
        // The unique index is partial (customer_id IS NOT NULL); Postgres only
        // matches ON CONFLICT to a partial index when the same predicate is
        // given, otherwise every first send to a customer failed with
        // "no unique or exclusion constraint matching the ON CONFLICT".
        ? { target: [businessConversations.businessId, businessConversations.customerId], where: sql`${businessConversations.customerId} IS NOT NULL` }
        : undefined,
    )
    .returning();

  if (insertedBizConversations.length === 0 && input.customerId !== undefined) {
    await tx.delete(messagingConversations).where(eq(messagingConversations.id, conversation.id));
    const [winner] = await tx.select().from(businessConversations)
      .where(and(eq(businessConversations.businessId, input.businessId), eq(businessConversations.customerId, input.customerId)));
    if (!winner) throw new Error("businessConversations insert conflicted but no matching row was found on re-select");
    const [winnerConversation] = await tx.select().from(messagingConversations).where(eq(messagingConversations.id, winner.conversationId));
    const winnerParticipants = await tx.select().from(messagingParticipants).where(eq(messagingParticipants.conversationId, winner.conversationId));
    return { businessConversation: winner, conversation: winnerConversation, participants: winnerParticipants };
  }
  const bizConversation = insertedBizConversations[0];

  const participants: (typeof messagingParticipants.$inferSelect)[] = [];

  const [businessParticipant] = await tx.insert(messagingParticipants).values({
    conversationId: conversation.id,
    participantType: MESSAGING_PARTICIPANT_TYPE.BUSINESS,
    participantId: input.businessId,
    role: "business",
  }).returning();
  participants.push(businessParticipant);

  if (input.customerId !== undefined) {
    const [customerParticipant] = await tx.insert(messagingParticipants).values({
      conversationId: conversation.id,
      participantType: MESSAGING_PARTICIPANT_TYPE.CUSTOMER,
      participantId: input.customerId,
      role: "customer",
    }).returning();
    participants.push(customerParticipant);
  }

  for (const p of input.additionalParticipants ?? []) {
    await assertValidParticipant(tx, p.participantType, p.participantId, input.businessId);
    const [row] = await tx.insert(messagingParticipants).values({
      conversationId: conversation.id,
      participantType: p.participantType,
      participantId: p.participantId,
      role: p.role,
    }).returning();
    participants.push(row);
  }

  await tx.insert(messagingEvents).values({
    conversationId: conversation.id,
    eventType: MESSAGE_EVENT_TYPE.CONVERSATION_CREATED,
    payload: { businessId: input.businessId },
  });

  return { businessConversation: bizConversation, conversation, participants };
}

/**
 * Atomically creates businessConversations + messagingConversations + the
 * business's own participant row (always) + any additional validated
 * participants + a conversation.created event. Rolls back entirely on any
 * failure -- no partially-created conversation.
 *
 * P2: the real-time publish happens here, AFTER `await db.transaction(...)`
 * has resolved -- never inside createBusinessConversationTx itself (which
 * runs on the caller-supplied `tx` and may be composed inside a LARGER
 * transaction it doesn't own, e.g. via findOrCreateCustomerConversation).
 * If the transaction throws, this line is never reached, so zero events
 * are ever published for a rolled-back conversation create.
 */
export async function createBusinessConversation(
  input: CreateBusinessConversationInput,
): Promise<CreateBusinessConversationResult> {
  const result = await db.transaction((tx) => createBusinessConversationTx(tx, input));
  publishMessagingEvent({
    type: "conversation.created",
    businessId: input.businessId,
    conversationId: result.businessConversation.id,
  });
  return result;
}

/**
 * Returns the existing businessConversation between this business and this
 * customer if one exists, otherwise creates one -- used by the campaign
 * send path (Phase 5) so a customer accumulates ONE ongoing conversation
 * with a business across multiple campaigns/messages, not a new one per
 * send. `tx` is required (not defaulted) so callers compose this inside
 * their own transaction, keeping "find-or-create conversation" + "create
 * message" + "charge" atomic together.
 */
export async function findOrCreateCustomerConversation(
  tx: DbLike,
  businessId: number,
  customerId: number,
): Promise<CreateBusinessConversationResult> {
  const [existing] = await tx.select().from(businessConversations)
    .where(and(eq(businessConversations.businessId, businessId), eq(businessConversations.customerId, customerId)));

  if (existing) {
    const [conversation] = await tx.select().from(messagingConversations).where(eq(messagingConversations.id, existing.conversationId));
    const participants = await tx.select().from(messagingParticipants).where(eq(messagingParticipants.conversationId, existing.conversationId));
    return { businessConversation: existing, conversation, participants };
  }

  return createBusinessConversationTx(tx, { businessId, customerId });
}

/**
 * Tenant-scoped fetch: the WHERE clause itself enforces businessId
 * ownership (not a post-fetch check), closing the IDOR shape doc 19/24
 * flagged (id/URL/body/query manipulation).
 */
export async function getBusinessConversation(businessId: number, conversationId: number) {
  const [row] = await db.select().from(businessConversations)
    .where(and(eq(businessConversations.id, conversationId), eq(businessConversations.businessId, businessId)));
  if (!row) return null;

  const [conversation] = await db.select().from(messagingConversations).where(eq(messagingConversations.id, row.conversationId));
  const participants = await db.select().from(messagingParticipants).where(eq(messagingParticipants.conversationId, row.conversationId));

  return { businessConversation: row, conversation, participants };
}

export interface CreateMessageInput {
  businessId: number;
  businessConversationId: number;
  /** The authenticated caller's own user id (req.user.id) -- NEVER a
   * client-suppliable value. The message sender is always resolved from
   * this, never trusted from the request body. */
  authenticatedUserId: number;
  /** Optional, client-supplied -- treated ONLY as a consistency check
   * against the participant resolved from authenticatedUserId. If present
   * and it doesn't match, the request is rejected outright; it is never
   * used to pick a different sender. See SenderIdentityMismatchError. */
  senderParticipantId?: number;
  content: string;
  messageType?: string;
  /** A photo/video/document/voice note already uploaded and shared (see attachments.ts). */
  attachment?: AttachmentInput;
  /**
   * Server-generated update about something the customer asked for (their
   * order's status). Exempt from the 24-hour rule, never set from a request.
   */
  systemUpdate?: boolean;
  /** Quote an earlier message of the same conversation. */
  replyToMessageId?: number;
  /** Share a place instead of text. */
  location?: LocationInput;
  /** The customer tapped a quick-reply button of a business message. */
  buttonReply?: { messageId: number; buttonId: string; title?: string };
  /** Interactive message: up to 3 buttons (already validated). */
  buttons?: Array<Record<string, unknown>>;
  /** Ask the customer to share their location (shows a "Send location" button). */
  locationRequest?: boolean;
  /** Ask the customer for a delivery address (India). */
  addressRequest?: boolean;
  /** Several contact cards (already validated, up to 257). */
  contacts?: Array<{ name: string; phone: string; email?: string; organization?: string }>;
  /** Media carousel (already validated: 2–10 cards). */
  carousel?: { cards: Array<{ media: { url: string; mimeType: string }; body?: string; buttons: Array<Record<string, unknown>> }> };
  /** The customer's delivery address, answering an address request (already validated). */
  address?: Record<string, string | undefined>;
  /** Interactive list menu (already validated, see messageListSchema). */
  list?: Record<string, unknown>;
  /** The attachment is a sticker (shown small, without a bubble). */
  sticker?: boolean;
  /** A shared contact card (already validated, see messageContactSchema). */
  contact?: { name: string; phone: string; email?: string; organization?: string };
  /** Server-built extras (a form, a form response). Never taken from a request body. */
  extraMetadata?: Record<string, unknown>;
}

export interface LocationInput { latitude: number; longitude: number; name?: string; address?: string }

export interface CreateMessageResult {
  message: typeof messagingMessages.$inferSelect;
  deliveries: (typeof messagingDeliveries.$inferSelect)[];
}

/**
 * Category is NEVER accepted from the caller (structural governance per
 * doc 24 section 6) -- Phase 0 always writes `conversational`. Marketing/
 * authentication/utility categories are set only by their own dedicated
 * send paths, which don't exist yet.
 *
 * Sender identity (P1 fix, 2026-08-23): the actual sender participant is
 * ALWAYS resolved server-side from `authenticatedUserId` -- the caller's
 * own `messaging_participants` row (participantType='user', participantId
 * = authenticatedUserId) in this specific conversation. A client-supplied
 * `senderParticipantId` is never trusted as the write value; if present it
 * must match the resolved participant or the request is rejected. A caller
 * with no participant row in this conversation is rejected as a
 * non-member -- Phase 0 does not auto-join business members into
 * conversations they weren't explicitly added to.
 */
// tx-composable core, same convention as createBusinessConversationTx above
// -- extracted (2026-08-25, P1-1) so sendUserInitiatedMessage can compose
// message creation inside its own outer transaction (find-or-create
// customer + find-or-create conversation + ensure participant + create
// message, all atomic together) without nesting db.transaction() calls,
// which is unsafe. createMessage()'s own external behavior/signature is
// unchanged for every existing caller.
async function createMessageTx(tx: DbLike, input: CreateMessageInput): Promise<CreateMessageResult> {
  const [bizConversation] = await tx.select().from(businessConversations)
    .where(and(eq(businessConversations.id, input.businessConversationId), eq(businessConversations.businessId, input.businessId)));
  if (!bizConversation) throw new NotFoundError("Conversation not found");

  const [ownParticipant] = await tx.select().from(messagingParticipants)
    .where(and(
      eq(messagingParticipants.conversationId, bizConversation.conversationId),
      eq(messagingParticipants.participantType, MESSAGING_PARTICIPANT_TYPE.USER),
      eq(messagingParticipants.participantId, input.authenticatedUserId),
    ));
  if (!ownParticipant) throw new NotAParticipantError();

  if (input.senderParticipantId !== undefined && input.senderParticipantId !== ownParticipant.id) {
    throw new SenderIdentityMismatchError();
  }
  const senderParticipantId = ownParticipant.id;

  // Form and product-card messages exist only when the server built their details (forms.ts, catalog.ts),
  // so nobody can send a product card with a made-up price.
  const serverBuiltType = input.extraMetadata && (input.messageType === "form" || input.messageType === "form_response" || input.messageType === "product" || input.messageType === "payment_request") ? input.messageType : null;
  const messageType = serverBuiltType
    ? serverBuiltType
    : input.location
    ? "location"
    : input.attachment
      ? messageTypeFor(input.attachment, input.messageType)
      : input.messageType && Object.values(MESSAGE_TYPE).includes(input.messageType as any) && input.messageType !== MESSAGE_TYPE.TEMPLATE && input.messageType !== MESSAGE_TYPE.SYSTEM
        ? input.messageType
        : MESSAGE_TYPE.TEXT;
  // A quick-reply tap: the button must really be on a business message of
  // this chat; its title becomes the customer's reply.
  let buttonReply: { messageId: number; buttonId: string; title: string } | null = null;
  if (input.buttonReply) {
    const [target] = await tx.select({ id: messagingMessages.id, metadata: messagingMessages.metadata, sender: messagingMessages.senderParticipantId })
      .from(messagingMessages)
      .where(and(
        eq(messagingMessages.id, input.buttonReply.messageId),
        eq(messagingMessages.conversationId, bizConversation.conversationId),
        isNull(messagingMessages.deletedAt),
      ));
    const targetMeta = target?.metadata as {
      buttons?: Array<{ type: string; id?: string; title: string }>;
      list?: { sections?: Array<{ rows?: Array<{ id: string; title: string }> }> };
      carousel?: { cards?: Array<{ buttons?: Array<{ type: string; id?: string; title: string }> }> };
    } | null;
    // A quick-reply button, or an option of a list menu.
    const button = (targetMeta?.buttons ?? []).find((b) => b.type === "quick_reply" && b.id === input.buttonReply!.buttonId)
      ?? (targetMeta?.carousel?.cards ?? []).flatMap((c) => c.buttons ?? []).find((b) => b.type === "quick_reply" && b.id === input.buttonReply!.buttonId)
      ?? (targetMeta?.list?.sections ?? []).flatMap((s) => s.rows ?? []).map((r) => ({ type: "list_row", id: r.id, title: r.title }))
        .find((r) => r.id === input.buttonReply!.buttonId);
    if (!target || !button || target.sender === ownParticipant.id) throw new Error("VALIDATION_BUTTON");
    buttonReply = { messageId: target.id, buttonId: button.id!, title: button.title };
  }

  // A file or a location may be sent without a caption; lists and notifications show a label.
  const content = buttonReply ? buttonReply.title : input.location
    ? `📍 ${input.location.name?.trim() || input.location.address?.trim() || "Location"}`
    : input.contact
    ? `👤 ${input.contact.name}`
    : input.contacts?.length
    ? (input.contacts.length === 1 ? `👤 ${input.contacts[0].name}` : `👤 ${input.contacts.length} contacts: ${input.contacts.slice(0, 5).map((c) => c.name).join(", ")}${input.contacts.length > 5 ? "…" : ""}`)
    : input.address
    ? `🏠 ${deliveryAddressLine(input.address)}`
    : input.content?.trim() || (input.attachment ? (input.sticker ? "🙂 Sticker" : attachmentLabel(messageType, input.attachment)) : "");
  if (!content) throw new Error("VALIDATION_EMPTY_CONTENT");
  if (content.length > 8192) throw new Error("VALIDATION_CONTENT_TOO_LONG");

  // A reply quotes a message of this same conversation only.
  let replyToMessageId: number | null = null;
  if (input.replyToMessageId) {
    const [target] = await tx.select({ id: messagingMessages.id }).from(messagingMessages)
      .where(and(
        eq(messagingMessages.id, input.replyToMessageId),
        eq(messagingMessages.conversationId, bizConversation.conversationId),
        isNull(messagingMessages.deletedAt),
      ));
    if (!target) throw new Error("VALIDATION_REPLY_TARGET");
    replyToMessageId = target.id;
  }
  if (input.address) {
    // Only as the answer to this business's address request in this chat.
    const [request] = replyToMessageId ? await tx.select({ metadata: messagingMessages.metadata, sender: messagingMessages.senderParticipantId })
      .from(messagingMessages).where(eq(messagingMessages.id, replyToMessageId)) : [];
    if (!request || request.sender === ownParticipant.id || !(request.metadata as { addressRequest?: unknown } | null)?.addressRequest) {
      throw new Error("VALIDATION_ADDRESS_TARGET");
    }
  }
  const metadata: Record<string, unknown> = {};
  if (input.location) metadata.location = input.location;
  if (input.addressRequest) metadata.addressRequest = { country: "IN" };
  if (input.address) metadata.address = input.address;
  if (input.contacts?.length) metadata.contacts = input.contacts;
  if (input.carousel) metadata.carousel = input.carousel;
  if (buttonReply) metadata.buttonReply = buttonReply;
  if (input.buttons?.length) metadata.buttons = input.buttons;
  if (input.list) metadata.list = input.list;
  if (input.locationRequest) metadata.locationRequest = true;
  if (input.contact) metadata.contact = input.contact;
  if (input.sticker && input.attachment) metadata.sticker = true;
  if (input.extraMetadata) Object.assign(metadata, input.extraMetadata);
  // A tapped button replies to the message it was on.
  if (buttonReply && !replyToMessageId) replyToMessageId = buttonReply.messageId;

  const [message] = await tx.insert(messagingMessages).values({
    conversationId: bizConversation.conversationId,
    senderParticipantId,
    messageType,
    category: MESSAGE_CATEGORY.CONVERSATIONAL,
    content,
    replyToMessageId,
    metadata,
  }).returning();

  if (input.attachment) {
    await tx.insert(messagingAttachments).values({
      messageId: message.id,
      attachmentType: messageType,
      url: input.attachment.url,
      mimeType: input.attachment.mimeType ?? null,
      sizeBytes: input.attachment.sizeBytes ?? null,
      durationSeconds: input.attachment.durationSeconds ?? null,
    });
  }

  // A customer writes to the business: the conversation's CUSTOMER record
  // participant is the same person, so it is not a recipient (it used to
  // get a delivery of their own message -- shown with ticks on the wrong
  // side and counted as unread for them).
  const senderIsCustomer = ownParticipant.role === "customer";
  const recipients = (await tx.select().from(messagingParticipants)
    .where(and(
      eq(messagingParticipants.conversationId, bizConversation.conversationId),
      ne(messagingParticipants.id, senderParticipantId),
    )))
    .filter((p) => !senderIsCustomer
      || (p.participantType !== MESSAGING_PARTICIPANT_TYPE.CUSTOMER && !(p.participantType === MESSAGING_PARTICIPANT_TYPE.USER && p.role === "customer")));

  const deliveries: (typeof messagingDeliveries.$inferSelect)[] = [];
  for (const recipient of recipients) {
    const [delivery] = await tx.insert(messagingDeliveries).values({
      messageId: message.id,
      participantId: recipient.id,
      status: MESSAGE_DELIVERY_STATUS.QUEUED,
    }).returning();
    deliveries.push(delivery);
  }

  await tx.insert(messagingEvents).values({
    conversationId: bizConversation.conversationId,
    messageId: message.id,
    eventType: MESSAGE_EVENT_TYPE.MESSAGE_CREATED,
    payload: { senderParticipantId, recipientCount: recipients.length },
  });

  return { message, deliveries };
}

/**
 * P2: best-effort lookup of the real NeuraTalk user (if any) behind a
 * businessConversation's customer, used only to route a message.created
 * real-time event to that customer's own consumer stream (see
 * realtime.ts's consumerKey). Returns null for a conversation with no
 * customer, or a customer never linked to a real user account -- in
 * either case the event is still published and still reaches the
 * business's Inbox stream, it just has no specific consumer to also
 * notify. Never throws -- a failed lookup just means no consumer
 * real-time push for that one event; the message itself is unaffected.
 */
async function resolveCustomerUserIdForConversation(businessId: number, businessConversationId: number): Promise<number | null> {
  try {
    const [conv] = await db.select({ customerId: businessConversations.customerId }).from(businessConversations)
      .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
    if (!conv?.customerId) return null;
    const [customer] = await db.select({ linkedUserId: customers.linkedUserId }).from(customers)
      .where(eq(customers.id, conv.customerId));
    return customer?.linkedUserId ?? null;
  } catch {
    return null;
  }
}

/**
 * P2: publishes AFTER `await db.transaction(...)` resolves -- see the same
 * doc comment on createBusinessConversation above for why this must never
 * move inside createMessageTx/tx.
 */
export async function createMessage(input: CreateMessageInput): Promise<CreateMessageResult> {
  const result = await db.transaction((tx) => createMessageTx(tx, input));
  const customerUserId = await resolveCustomerUserIdForConversation(input.businessId, input.businessConversationId);
  publishMessagingEvent({
    type: "message.created",
    businessId: input.businessId,
    conversationId: input.businessConversationId,
    customerUserId,
    message: { id: result.message.id, senderParticipantId: result.message.senderParticipantId, content: result.message.content, createdAt: (result.message.createdAt as Date).toISOString() },
  });
  await deliverCommittedMessage({ businessId: input.businessId, businessConversationId: input.businessConversationId, messageId: result.message.id });
  return result;
}

export type MessageWithDelivery = typeof messagingMessages.$inferSelect & {
  attachments: MessageAttachment[];
  /** Best delivery status to the customer side (ticks on business-sent messages). */
  deliveryToCustomer: string | null;
  /** Best delivery status to the business side (ticks on customer-sent messages). */
  deliveryToBusiness: string | null;
};

async function withDeliveryStatus(
  conversationId: number,
  rows: (typeof messagingMessages.$inferSelect)[],
): Promise<MessageWithDelivery[]> {
  const ids = rows.map((r) => r.id);
  const [statuses, files] = await Promise.all([deliveryStatusByMessage(conversationId, ids), attachmentsByMessage(ids)]);
  return rows.map((row) => ({
    ...row,
    attachments: files.get(row.id) ?? [],
    deliveryToCustomer: statuses.get(row.id)?.toCustomer ?? null,
    deliveryToBusiness: statuses.get(row.id)?.toBusiness ?? null,
  }));
}

export interface ListMessagesResult {
  messages: Array<MessageWithDelivery & { reactions: Record<string, string>; sentBy?: { userId: number; name: string } | null }>;
  total: number;
  limit: number;
  offset: number;
  /** The business's own participant id (its reactions are keyed by it). */
  businessParticipantId?: number | null;
  /** Internal conversation id (for the typing indicator). */
  conversationId?: number;
}

export async function listMessages(
  businessId: number,
  businessConversationId: number,
  opts: { limit?: number; offset?: number } = {},
): Promise<ListMessagesResult | null> {
  const [bizConversation] = await db.select().from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
  if (!bizConversation) return null;

  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const rows = await db.select().from(messagingMessages)
    .where(and(
      eq(messagingMessages.conversationId, bizConversation.conversationId),
      isNull(messagingMessages.deletedAt),
    ))
    .orderBy(desc(messagingMessages.createdAt))
    .limit(limit)
    .offset(offset);

  const withReactions = await attachReactions(await withDeliveryStatus(bizConversation.conversationId, rows));
  // A reply shows the message it quotes (even if older than this page).
  const quotedIds = Array.from(new Set(rows.map((r) => r.replyToMessageId).filter((id): id is number => id != null)));
  const quoted = quotedIds.length
    ? await db.select({ id: messagingMessages.id, content: messagingMessages.content, messageType: messagingMessages.messageType, senderParticipantId: messagingMessages.senderParticipantId, deletedAt: messagingMessages.deletedAt })
        .from(messagingMessages).where(inArray(messagingMessages.id, quotedIds))
    : [];
  const quotedById = new Map(quoted.map((q) => [q.id, q]));
  // Which teammate sent each reply (business side only, like a shared team
  // inbox; customers never see agent names).
  const agentByParticipant = new Map<number, { userId: number; name: string }>();
  const senderIds = Array.from(new Set(rows.map((r) => r.senderParticipantId)));
  if (senderIds.length) {
    try {
      const agents = ((await db.execute(sql`
        SELECT p.id AS participant_id, u.id AS user_id, u.display_name, u.username
        FROM messaging_participants p JOIN users u ON u.id = p.participant_id
        WHERE p.id = ANY(${pgIntArray(senderIds)}::int[]) AND p.participant_type = ${MESSAGING_PARTICIPANT_TYPE.USER} AND p.role = 'agent'`)) as unknown as { rows?: Array<{ participant_id: number; user_id: number; display_name: string | null; username: string | null }> }).rows ?? [];
      for (const a of agents) agentByParticipant.set(Number(a.participant_id), { userId: Number(a.user_id), name: (a.display_name || a.username || "Team member").trim() });
    } catch (error) {
      // A missing name must never break the chat.
      logger.warn("Messaging", `agent names skipped: ${String(error)}`);
    }
  }
  const messages = withReactions.map((m) => {
    const q = m.replyToMessageId != null ? quotedById.get(m.replyToMessageId) : undefined;
    return {
      ...m,
      sentBy: agentByParticipant.get(m.senderParticipantId) ?? null,
      replyTo: q
        ? { id: q.id, content: q.deletedAt ? "Message deleted" : q.content.slice(0, 200), messageType: q.messageType, senderParticipantId: q.senderParticipantId }
        : null,
    };
  });
  return {
    messages, total: messages.length, limit, offset,
    businessParticipantId: await businessParticipantId(bizConversation.conversationId),
    conversationId: bizConversation.conversationId,
  };
}

export interface SendUserInitiatedMessageInput {
  businessId: number;
  /** The authenticated caller's own user id (req.user.id) -- NEVER a
   * client-suppliable value, same rule as CreateMessageInput.authenticatedUserId. */
  authenticatedUserId: number;
  content: string;
  messageType?: string;
  attachment?: AttachmentInput;
  replyToMessageId?: number;
  location?: LocationInput;
  buttonReply?: { messageId: number; buttonId: string; title?: string };
  /** A delivery address answering the business's address request. */
  address?: Record<string, string | undefined>;
  /** Server-built extras (a form response). Never taken from a request body. */
  extraMetadata?: Record<string, unknown>;
}

/**
 * P1-1 (2026-08-25): customer-inbound ingestion -- lets a real NeuraTalk
 * user initiate (or continue) a conversation with a business, using the
 * SAME canonical messaging substrate business agents already use. This is
 * an internal service function only; no public route is wired to it yet
 * (see the approved architecture audit's P1-1 scope -- an internal
 * ingestion function first, not a public webhook or route).
 *
 * Composes three existing, unmodified pieces inside one transaction so the
 * whole operation is atomic (all-or-nothing, no partial state on failure):
 *   1. findOrCreateCustomerByLinkedUser (customers/service.ts) -- resolves
 *      this user's customer record for this specific business, keyed by
 *      linkedUserId (never phone/email), creating one only if none exists.
 *   2. findOrCreateCustomerConversation (this file, Phase 5, unmodified) --
 *      resolves this business+customer's ongoing conversation, creating one
 *      only if none exists. Its create path adds BUSINESS + CUSTOMER
 *      participants (built for the campaign-send caller, which has no
 *      NeuraTalk user to add) -- see step 3 for why that's not enough here.
 *   3. Idempotently ensures a participantType=USER row exists for this
 *      user in that conversation. createMessageTx resolves the sender via
 *      exactly that kind of row (see its own doc comment above), so
 *      without this a user-initiated conversation's own creator could
 *      never actually send into it.
 *   4. createMessageTx (this file, unmodified) -- identical sender
 *      resolution, tenant isolation, content validation, and delivery/event
 *      fan-out as the business-agent-reply path. No second messaging
 *      implementation.
 *
 * Tenant isolation: businessId is validated to reference a real
 * organization before anything else happens; a nonexistent business throws
 * NotFoundError, never silently creates orphaned state. authenticatedUserId
 * is a required parameter with no default -- callers MUST resolve it from
 * the authenticated session (req.user.id), never trust a client-supplied
 * value; there is no code path here that reads an id from a request body.
 * findOrCreateCustomerByLinkedUser is strictly scoped to (businessId,
 * userId) -- a user can never be linked as a customer of a business other
 * than the one named in this call, and an existing customer record under a
 * DIFFERENT business can never be reused or cross-linked.
 */
// Extracted (P1-5, 2026-08-25) from what was inline sendUserInitiatedMessage
// logic, so the exact same idempotent "ensure a USER participant row exists"
// step can be reused by the business-agent reply path (see
// sendBusinessAgentMessage below) without duplicating it. Behavior
// unchanged from the original inline version.
async function ensureUserParticipant(tx: DbLike, conversationId: number, userId: number, role: string): Promise<void> {
  const [existing] = await tx.select().from(messagingParticipants)
    .where(and(
      eq(messagingParticipants.conversationId, conversationId),
      eq(messagingParticipants.participantType, MESSAGING_PARTICIPANT_TYPE.USER),
      eq(messagingParticipants.participantId, userId),
    ));
  if (existing) return;

  // No MESSAGE_EVENT_TYPE entry exists for "participant added" (the enum is
  // exhaustively message-lifecycle-only, see shared/schema.ts) -- not
  // inventing one here. The substantive action is captured by the
  // message.created event createMessageTx emits right after this.
  await assertValidParticipant(tx, MESSAGING_PARTICIPANT_TYPE.USER, userId);
  // onConflictDoNothing backstops messaging_participants_conv_type_id_idx:
  // concurrent first-replies by the same user/agent can both pass the
  // SELECT above; only one insert needs to win, the other is a no-op.
  await tx.insert(messagingParticipants).values({
    conversationId,
    participantType: MESSAGING_PARTICIPANT_TYPE.USER,
    participantId: userId,
    role,
  }).onConflictDoNothing({
    target: [messagingParticipants.conversationId, messagingParticipants.participantType, messagingParticipants.participantId],
  });
}

/**
 * P2: publishes AFTER the transaction resolves, same discipline as
 * createMessage/createBusinessConversation above. customerUserId is
 * already known here (the sender IS the customer, `input.authenticatedUserId`)
 * -- no extra lookup needed, unlike sendBusinessAgentMessage below.
 * Deliberately does NOT publish a separate conversation.created here even
 * on a brand-new conversation (findOrCreateCustomerConversation composes
 * createBusinessConversationTx directly, not through the publishing
 * createBusinessConversation wrapper) -- the Business Inbox stream treats
 * every message.created as "refresh the conversation list", which covers
 * a newly-created conversation appearing for the first time without a
 * second event type.
 */
export async function sendUserInitiatedMessage(
  input: SendUserInitiatedMessageInput,
): Promise<CreateMessageResult> {
  let businessConversationId!: number;
  // The customer owns their file; the business's team may read it.
  if (input.attachment) await shareAttachment(input.authenticatedUserId, input.businessId, null, input.attachment.url);
  const result = await db.transaction(async (tx) => {
    const [business] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.businessId));
    if (!business) throw new NotFoundError("Business not found");

    const customer = await findOrCreateCustomerByLinkedUser(input.businessId, input.authenticatedUserId, tx);
    if (customer.blockedByCustomerAt) throw new BusinessBlockedError();
    if (customer.status === CUSTOMER_STATUS.BLOCKED) throw new BlockedByBusinessError();

    const { businessConversation } = await findOrCreateCustomerConversation(tx, input.businessId, customer.id);
    businessConversationId = businessConversation.id;

    await ensureUserParticipant(tx, businessConversation.conversationId, input.authenticatedUserId, "customer");

    return createMessageTx(tx, {
      businessId: input.businessId,
      businessConversationId: businessConversation.id,
      authenticatedUserId: input.authenticatedUserId,
      content: input.content,
      messageType: input.messageType,
      attachment: input.attachment,
      replyToMessageId: input.replyToMessageId,
      location: input.location,
      buttonReply: input.buttonReply,
      address: input.address,
      extraMetadata: input.extraMetadata,
    });
  });

  publishMessagingEvent({
    type: "message.created",
    businessId: input.businessId,
    conversationId: businessConversationId,
    customerUserId: input.authenticatedUserId,
    message: { id: result.message.id, senderParticipantId: result.message.senderParticipantId, content: result.message.content, createdAt: (result.message.createdAt as Date).toISOString() },
  });
  await deliverCommittedMessage({ businessId: input.businessId, businessConversationId, messageId: result.message.id });
  // Greeting / away message from the business, if it set them up.
  const { sendAutoRepliesAfterCustomerMessage } = await import("./auto-replies");
  const reply = (result.message.metadata as { buttonReply?: { buttonId?: string; title?: string } } | null)?.buttonReply;
  // Keyword bots react only to typed text and button taps (not photos, forms or locations).
  const isText = result.message.messageType === "text" && !(result.message.metadata as { location?: unknown } | null)?.location;
  await sendAutoRepliesAfterCustomerMessage(input.businessId, businessConversationId, isText || reply ? {
    messageId: result.message.id,
    text: String(result.message.content ?? ""),
    buttonId: reply?.buttonId ?? null,
    buttonTitle: reply?.title ?? null,
  } : undefined);

  return result;
}

/**
 * P1-5: business-agent reply path for the Business Inbox. Existing
 * createMessage/createMessageTx deliberately rejects a caller who isn't
 * already a participant in the conversation ("Phase 0 does not auto-join
 * business members into conversations they weren't explicitly added to" --
 * see createMessageTx's doc comment, unchanged). Conversations created via
 * P1-1 only ever get a BUSINESS-type participant (the org itself) plus the
 * specific customer's USER participant -- no individual agent is ever
 * added, so reusing createMessage as-is would 403 every agent who didn't
 * happen to create the conversation, making a shared-team Inbox unusable.
 *
 * Resolved (explicit product decision, not a unilateral call): any agent
 * who is already authorized for this exact business (requireCompanyAccess
 * + MESSAGING_SEND, enforced in routes.ts/controller.ts before this is ever
 * called) may reply to any of that business's conversations; replying
 * auto-adds them as a USER participant on first use, via the SAME
 * ensureUserParticipant helper sendUserInitiatedMessage uses -- not a
 * second implementation. This only affects who can join a conversation
 * WITHIN an already-authorized business; it does not touch tenant
 * isolation (still fully enforced by the unchanged businessId/
 * businessConversationId checks below and in createMessageTx), and
 * createMessage/createMessageTx's own strict behavior is completely
 * unmodified for any other caller.
 */
/**
 * P2: publishes AFTER the transaction resolves. Unlike
 * sendUserInitiatedMessage, the sender here is the AGENT, not the
 * customer -- customerUserId for consumer-stream routing has to be looked
 * up (resolveCustomerUserIdForConversation) rather than being the caller's
 * own id.
 */
export async function sendBusinessAgentMessage(input: CreateMessageInput): Promise<CreateMessageResult> {
  // A locked or disabled business sends nothing (policy.ts), not even replies.
  const { assertBusinessMaySend } = await import("./policy");
  await assertBusinessMaySend(input.businessId);
  // 24-hour rule: a business types freely only to a customer who wrote in
  // the last 24 hours; otherwise it sends an approved template.
  if (!input.systemUpdate) {
    const { serviceWindowForBusinessConversation, ServiceWindowClosedError } = await import("./template-send");
    const window = await serviceWindowForBusinessConversation(input.businessId, input.businessConversationId);
    if (!window) throw new NotFoundError("Conversation not found");
    if (!window.open) throw new ServiceWindowClosedError();
  }
  if (input.attachment || input.carousel) {
    const [conv] = await db.select({ customerId: businessConversations.customerId }).from(businessConversations)
      .where(and(eq(businessConversations.id, input.businessConversationId), eq(businessConversations.businessId, input.businessId)));
    if (!conv) throw new NotFoundError("Conversation not found");
    if (input.attachment) await shareAttachment(input.authenticatedUserId, input.businessId, conv.customerId, input.attachment.url);
    // Each carousel card's photo/video becomes readable by this customer (same rule as an attachment).
    for (const card of input.carousel?.cards ?? []) await shareAttachment(input.authenticatedUserId, input.businessId, conv.customerId, card.media.url);
  }
  const result = await db.transaction(async (tx) => {
    const [bizConversation] = await tx.select().from(businessConversations)
      .where(and(eq(businessConversations.id, input.businessConversationId), eq(businessConversations.businessId, input.businessId)));
    if (!bizConversation) throw new NotFoundError("Conversation not found");

    await ensureUserParticipant(tx, bizConversation.conversationId, input.authenticatedUserId, "agent");

    const created = await createMessageTx(tx, input);
    // A reply inside the 24-hour window is a "service" message (WhatsApp's
    // name): free up to the monthly allowance, then the admin's service price
    // (₹0 unless NeuraTalk sets one). Order/payment status updates aren't counted.
    if (!input.systemUpdate) {
      const { chargeServiceReply } = await import("./pricing");
      await chargeServiceReply(tx, input.businessId, created.message.id);
    }
    return created;
  });

  const customerUserId = await resolveCustomerUserIdForConversation(input.businessId, input.businessConversationId);
  publishMessagingEvent({
    type: "message.created",
    businessId: input.businessId,
    conversationId: input.businessConversationId,
    customerUserId,
    message: { id: result.message.id, senderParticipantId: result.message.senderParticipantId, content: result.message.content, createdAt: (result.message.createdAt as Date).toISOString() },
  });
  await deliverCommittedMessage({ businessId: input.businessId, businessConversationId: input.businessConversationId, messageId: result.message.id });

  return result;
}

export interface PublicBusinessIdentity {
  id: number;
  name: string;
  logoUrl: string | null;
  description: string | null;
}

/**
 * P1-3A Part A: the SMALLEST consumer-safe projection of `organizations`.
 * Deliberately NOT a reuse of business-profile/service.ts's
 * getBusinessProfile() -- that function returns email/phone/legalBusinessName
 * /full address/status, all business-internal, none of it consumer-safe.
 * Only `name`, `logoUrl`, `description` are selected here -- an explicit
 * column list, not a spread of the organizations row, so no field can leak
 * into this response just by being added to the table later.
 */
export async function getPublicBusinessIdentity(businessId: number): Promise<PublicBusinessIdentity | null> {
  const [org] = await db.select({
    id: organizations.id,
    name: organizations.name,
    logoUrl: organizations.logoUrl,
    description: organizations.description,
  }).from(organizations).where(eq(organizations.id, businessId));
  return org ?? null;
}

export interface ListUserInitiatedMessagesResult extends ListMessagesResult {
  /**
   * P1-A fix (2026-08-25): the caller's OWN messaging_participants.id in
   * this conversation -- the smallest safe addition needed for
   * BusinessChatPage to tell "my message" from "the business's reply"
   * without a second identity system. Deliberately NOT any employee-
   * identifying field (no agent user id, name, or role is ever returned
   * here) -- just the numeric participant row id the CONSUMER'S OWN
   * messages already carry as senderParticipantId, which the client
   * compares against to decide role="user" vs role="assistant". null when
   * the caller has no participant row yet (e.g. no conversation exists at
   * all) -- every message the client then has (there are none) would
   * fall back to "assistant" harmlessly since chronologicalMessages is
   * also empty in that case.
   */
  viewerParticipantId: number | null;
}

/**
 * P1-3A Part B: read-only counterpart to sendUserInitiatedMessage. Resolves
 * (businessId, authenticatedUserId) -> customer -> businessConversation ->
 * listMessages, using find-ONLY lookups (no findOrCreateCustomerByLinkedUser,
 * no findOrCreateCustomerConversation) so a GET can never create a customer,
 * conversation, or participant row -- if either lookup misses, an empty
 * result is returned rather than materializing state. Reuses listMessages
 * (this file, Phase 0, unmodified) for the actual message fetch + its
 * existing pagination (limit clamped 1-200, default 50) -- no second
 * pagination implementation.
 *
 * Tenant isolation: authenticatedUserId is a required parameter, always the
 * caller's own id (see the controller) -- there is no code path here that
 * accepts a client-supplied customerId/userId. The customer lookup is
 * scoped to (businessId, linkedUserId) exactly as in Part A/P1-1, so a
 * caller can never read a conversation belonging to a different user or a
 * different business by varying businessId or any other input.
 *
 * P1-A fix: additionally resolves the caller's own participant id (find-
 * only, same as everything else in this function -- never creates a
 * participant row) so the consumer UI can determine sender side. This is
 * the ONLY new lookup added; no new table, no new identity concept.
 */
export async function listUserInitiatedMessages(
  businessId: number,
  authenticatedUserId: number,
  opts: { limit?: number; offset?: number } = {},
): Promise<ListUserInitiatedMessagesResult> {
  const emptyResult: ListUserInitiatedMessagesResult = {
    messages: [],
    total: 0,
    limit: Math.min(Math.max(opts.limit ?? 50, 1), 200),
    offset: Math.max(opts.offset ?? 0, 0),
    viewerParticipantId: null,
  };

  const [customer] = await db.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, authenticatedUserId)));
  if (!customer) return emptyResult;

  const [bizConversation] = await db.select({ id: businessConversations.id, conversationId: businessConversations.conversationId })
    .from(businessConversations)
    .where(and(eq(businessConversations.businessId, businessId), eq(businessConversations.customerId, customer.id)));
  if (!bizConversation) return emptyResult;

  const [viewerParticipant] = await db.select({ id: messagingParticipants.id }).from(messagingParticipants)
    .where(and(
      eq(messagingParticipants.conversationId, bizConversation.conversationId),
      eq(messagingParticipants.participantType, MESSAGING_PARTICIPANT_TYPE.USER),
      eq(messagingParticipants.participantId, authenticatedUserId),
    ));

  const result = await listMessages(businessId, bizConversation.id, opts);
  if (!result) return { ...emptyResult, viewerParticipantId: viewerParticipant?.id ?? null };
  // Time-to-live: a business message that expired before reaching this person is dropped (never shown).
  const ids = result.messages.map((m) => m.id);
  let dropped = new Set<number>();
  if (ids.length) try {
    const expired = await db.execute(sql`
      SELECT m.id FROM messaging_messages m
      WHERE m.id = ANY(${pgIntArray(ids)}::int[]) AND m.expires_at IS NOT NULL AND m.expires_at <= now()
        AND NOT EXISTS (SELECT 1 FROM messaging_deliveries d JOIN messaging_participants p ON p.id = d.participant_id
          WHERE d.message_id = m.id AND d.status IN ('delivered', 'read') AND (p.participant_type = 'customer' OR (p.participant_type = 'user' AND p.role = 'customer')))`);
    dropped = new Set(((expired as unknown as { rows?: Array<{ id: number }> }).rows ?? []).map((r) => Number(r.id)));
  } catch (error) {
    // Never break the chat over this check; the expiry job also marks such messages failed.
    logger.warn("Messaging", `expiry filter skipped: ${String(error)}`);
  }
  // Only the customer's own view ever shows a live in-app OTP code.
  // Which team member replied is for the business's own inbox only; the customer sees the business.
  const visible = (dropped.size ? result.messages.filter((m) => !dropped.has(m.id)) : result.messages).map(({ sentBy: _sentBy, ...m }) => m);
  const messages = await revealInAppOtpCodes(visible);
  return { ...result, messages, viewerParticipantId: viewerParticipant?.id ?? null };
}

export interface UserBusinessThread {
  businessId: number;
  businessName: string;
  logoUrl: string | null;
  verified: boolean;
  /** The person blocked this business. */
  blocked: boolean;
  lastMessage: { content: string; createdAt: Date | null; fromBusiness: boolean } | null;
  unreadCount: number;
}

/**
 * The consumer's "Business" inbox: every business this user has a
 * conversation with (they messaged it, or it messaged them), newest first.
 * Scoped strictly to customers.linkedUserId = the caller.
 */
export async function listUserBusinessThreads(authenticatedUserId: number): Promise<UserBusinessThread[]> {
  const rows = await db.select({
    businessId: businessConversations.businessId,
    conversationId: businessConversations.conversationId,
    customerId: customers.id,
    businessName: organizations.name,
    logoUrl: organizations.logoUrl,
    verifiedAt: organizations.verifiedAt,
    orgStatus: organizations.status,
    blockedAt: customers.blockedByCustomerAt,
  })
    .from(customers)
    .innerJoin(businessConversations, and(eq(businessConversations.customerId, customers.id), eq(businessConversations.businessId, customers.businessId)))
    .innerJoin(organizations, eq(organizations.id, customers.businessId))
    .where(eq(customers.linkedUserId, authenticatedUserId));
  if (rows.length === 0) return [];

  const conversationIds = rows.map((r) => r.conversationId);
  const participants = await db.select().from(messagingParticipants)
    .where(inArray(messagingParticipants.conversationId, conversationIds));
  const mine = new Set(participants.filter((p) => {
    const row = rows.find((r) => r.conversationId === p.conversationId);
    return (p.participantType === MESSAGING_PARTICIPANT_TYPE.CUSTOMER && p.participantId === row?.customerId)
      || (p.participantType === MESSAGING_PARTICIPANT_TYPE.USER && p.participantId === authenticatedUserId);
  }).map((p) => p.id));

  const threads: UserBusinessThread[] = [];
  for (const row of rows) {
    const [last] = await db.select().from(messagingMessages)
      .where(and(eq(messagingMessages.conversationId, row.conversationId), isNull(messagingMessages.deletedAt)))
      .orderBy(desc(messagingMessages.createdAt)).limit(1);
    if (!last) continue;
    const [unread] = await db.select({ count: sql<number>`count(*)::int` })
      .from(messagingDeliveries)
      .innerJoin(messagingMessages, eq(messagingMessages.id, messagingDeliveries.messageId))
      .where(and(
        eq(messagingMessages.conversationId, row.conversationId),
        isNull(messagingMessages.deletedAt),
        inArray(messagingDeliveries.participantId, Array.from(mine).length ? Array.from(mine) : [-1]),
        inArray(messagingDeliveries.status, [MESSAGE_DELIVERY_STATUS.QUEUED, MESSAGE_DELIVERY_STATUS.SENT, MESSAGE_DELIVERY_STATUS.DELIVERED]),
      ));
    const [shown] = await revealInAppOtpCodes([last]);
    threads.push({
      businessId: row.businessId,
      businessName: row.businessName,
      logoUrl: row.logoUrl ?? null,
      verified: Boolean(row.verifiedAt) && row.orgStatus === "approved",
      blocked: Boolean(row.blockedAt),
      lastMessage: { content: shown.content, createdAt: last.createdAt, fromBusiness: !mine.has(last.senderParticipantId) },
      unreadCount: unread?.count ?? 0,
    });
  }
  return threads.sort((a, b) => (b.lastMessage?.createdAt?.getTime() ?? 0) - (a.lastMessage?.createdAt?.getTime() ?? 0));
}

export interface BusinessConversationSummary {
  id: number; // businessConversations.id -- what getConversation/getMessages/postMessage expect as :id
  conversationId: number;
  customerId: number | null;
  customerName: string | null;
  /** The customer's own NeuraTalk profile photo, when they have one. */
  customerAvatarUrl: string | null;
  customerPhone: string | null;
  labels: string[];
  status: string;
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  lastMessage: { content: string; createdAt: Date } | null;
  /** Customer messages nobody has answered yet (see needs-reply.ts). */
  waitingReplies: number;
  createdAt: Date;
}

export type ConversationAssignmentFilter = "all" | "mine" | "unassigned";

/**
 * P1-5: the Business Inbox's conversation list -- discovered missing during
 * this phase's architecture audit (Phase 0 shipped create/get-one/reply/
 * get-messages, deliberately no list route, per its own "do not expand
 * without a new approved design" comment; this IS that next approved
 * design). Tenant-scoped by businessId only, matching every other
 * business-side query in this file.
 *
 * "Latest message per conversation" is computed via a bounded, in-memory
 * reduction (fetch recent messages across this business's conversations,
 * keep the first -- i.e. most recent, since ordered DESC -- one seen per
 * conversationId), the same documented-shortcut pattern
 * getBusinessMarketingReport (server/modules/marketing/service.ts) already
 * uses for a similar per-group aggregation: a real Postgres DISTINCT ON
 * query would be more precise at scale, but this is a smaller, more
 * consistent-with-existing-conventions choice for the data volumes this
 * platform has today. The LIMIT below caps worst-case query cost; a
 * conversation whose only messages are all older than the LIMIT-most-recent
 * messages across the ENTIRE business would show no preview until it
 * receives a new message -- an acceptable, documented tradeoff at current
 * scale, not a silent bug.
 *
 * P1-6: accepts an optional assignment filter ("mine" requires viewerUserId;
 * "unassigned" needs no viewer). Filtering happens in-memory on the already
 * businessId-scoped row set, not a second query -- there is no case where
 * this filter could see a row outside the tenant scope the initial SELECT
 * already established.
 */
/** How a team sees each customer: a name the business typed wins; a record
 * auto-created from a phone number (name = the number) shows the person's
 * own NeuraTalk profile name and photo instead, like WhatsApp Business does. */
interface CustomerCard { name: string | null; avatarUrl: string | null; phone: string | null }
async function customerCards(customerIds: number[]): Promise<Map<number, CustomerCard>> {
  if (customerIds.length === 0) return new Map();
  const customerRows = await db.select({
    id: customers.id,
    name: customers.name,
    phone: customers.phone,
    normalizedPhone: customers.normalizedPhone,
    linkedUserId: customers.linkedUserId,
    source: customers.source,
  }).from(customers).where(inArray(customers.id, customerIds));
  const linkedIds = customerRows.map((r) => r.linkedUserId).filter((id): id is number => id != null);
  const profiles = linkedIds.length
    ? await db.select({ id: users.id, displayName: users.displayName, avatarUrl: users.avatarUrl, phone: users.phone })
      .from(users).where(inArray(users.id, linkedIds))
    : [];
  const profileById = new Map(profiles.map((u) => [u.id, u]));
  const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
  return new Map(customerRows.map((r) => {
    const profile = r.linkedUserId != null ? profileById.get(r.linkedUserId) : undefined;
    const typed = r.name?.trim() || null;
    const nameIsJustTheNumber = !typed || (digits(typed).length >= 6 && /^[+\d\s()-]+$/.test(typed));
    const profileName = profile?.displayName?.trim() || null;
    const phone = r.phone ?? r.normalizedPhone ?? profile?.phone ?? null;
    const shown = nameIsJustTheNumber && profileName ? profileName : (typed ?? phone);
    return [r.id, {
      // Chatting from a browser link, without the app: the team should know (no phone, no app alerts).
      name: r.source === CUSTOMER_SOURCE.WEB_CHAT ? `${shown ?? "Visitor"} (web chat)` : shown,
      avatarUrl: profile?.avatarUrl ?? null,
      phone,
    }];
  }));
}

/** One customer as the team sees them (name / photo / number). */
export async function customerCard(customerId: number): Promise<CustomerCard | null> {
  return (await customerCards([customerId])).get(customerId) ?? null;
}

/** Team members by their profile name, not the internal account handle. */
async function userDisplayNames(userIds: number[]): Promise<Map<number, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db.select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users).where(inArray(users.id, userIds));
  return new Map(rows.map((u) => [u.id, u.displayName?.trim() || u.username]));
}

export async function listBusinessConversations(
  businessId: number,
  opts: { assignment?: ConversationAssignmentFilter; viewerUserId?: number } = {},
): Promise<BusinessConversationSummary[]> {
  let conversations = await db.select().from(businessConversations).where(eq(businessConversations.businessId, businessId));
  if (opts.assignment === "mine" && opts.viewerUserId !== undefined) {
    conversations = conversations.filter((c) => c.assignedToUserId === opts.viewerUserId);
  } else if (opts.assignment === "unassigned") {
    conversations = conversations.filter((c) => c.assignedToUserId === null);
  }
  if (conversations.length === 0) return [];

  const customerIds = conversations.map((c) => c.customerId).filter((id): id is number => id !== null);
  const cardById = await customerCards(customerIds);

  const assigneeIds = conversations.map((c) => c.assignedToUserId).filter((id): id is number => id !== null);
  const assigneeUsernameById = await userDisplayNames(assigneeIds);

  const conversationIds = conversations.map((c) => c.conversationId);
  const RECENT_MESSAGE_SCAN_LIMIT = 500;
  const recentMessages = conversationIds.length
    ? await db.select({
        conversationId: messagingMessages.conversationId,
        content: messagingMessages.content,
        createdAt: messagingMessages.createdAt,
      }).from(messagingMessages)
        .where(and(inArray(messagingMessages.conversationId, conversationIds), isNull(messagingMessages.deletedAt)))
        .orderBy(desc(messagingMessages.createdAt))
        .limit(RECENT_MESSAGE_SCAN_LIMIT)
    : [];

  const latestByConversation = new Map<number, { content: string; createdAt: Date }>();
  for (const m of recentMessages) {
    if (!latestByConversation.has(m.conversationId)) {
      latestByConversation.set(m.conversationId, { content: m.content, createdAt: m.createdAt as Date });
    }
  }
  const waiting = await waitingRepliesByConversation(conversationIds);

  return conversations
    .map((c): BusinessConversationSummary => ({
      id: c.id,
      conversationId: c.conversationId,
      customerId: c.customerId,
      customerName: c.customerId ? (cardById.get(c.customerId)?.name ?? null) : null,
      customerAvatarUrl: c.customerId ? (cardById.get(c.customerId)?.avatarUrl ?? null) : null,
      customerPhone: c.customerId ? (cardById.get(c.customerId)?.phone ?? null) : null,
      labels: Array.isArray(c.labels) ? c.labels : [],
      status: c.status,
      assignedToUserId: c.assignedToUserId,
      assignedToUsername: c.assignedToUserId ? (assigneeUsernameById.get(c.assignedToUserId) ?? null) : null,
      lastMessage: latestByConversation.get(c.conversationId) ?? null,
      waitingReplies: waiting.get(c.conversationId) ?? 0,
      createdAt: c.createdAt as Date,
    }))
    .sort((a, b) => {
      const aTime = (a.lastMessage?.createdAt ?? a.createdAt).getTime();
      const bTime = (b.lastMessage?.createdAt ?? b.createdAt).getTime();
      return bTime - aTime; // most recently active first
    });
}

/** Single-row counterpart to listBusinessConversations's mapping logic --
 * used by claim/unassign so they don't have to scan the business's entire
 * conversation list just to return the one row that changed. */
async function summarizeConversation(businessId: number, businessConversationId: number): Promise<BusinessConversationSummary> {
  const [c] = await db.select().from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));

  const card = c.customerId ? (await customerCards([c.customerId])).get(c.customerId) : undefined;
  const assignedToUsername = c.assignedToUserId
    ? (await userDisplayNames([c.assignedToUserId])).get(c.assignedToUserId) ?? null
    : null;
  const [latest] = await db.select({ content: messagingMessages.content, createdAt: messagingMessages.createdAt })
    .from(messagingMessages)
    .where(and(eq(messagingMessages.conversationId, c.conversationId), isNull(messagingMessages.deletedAt)))
    .orderBy(desc(messagingMessages.createdAt))
    .limit(1);

  return {
    id: c.id,
    conversationId: c.conversationId,
    customerId: c.customerId,
    customerName: card?.name ?? null,
    customerAvatarUrl: card?.avatarUrl ?? null,
    customerPhone: card?.phone ?? null,
    labels: Array.isArray(c.labels) ? c.labels : [],
    status: c.status,
    assignedToUserId: c.assignedToUserId,
    assignedToUsername,
    lastMessage: latest ? { content: latest.content, createdAt: latest.createdAt as Date } : null,
    waitingReplies: (await waitingRepliesByConversation([c.conversationId])).get(c.conversationId) ?? 0,
    createdAt: c.createdAt as Date,
  };
}

export class AssignmentConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssignmentConflictError";
  }
}
/** The caller tried to unassign a conversation currently held by someone
 * else -- distinct from AssignmentConflictError (a race on an unassigned
 * conversation) since this is a straightforward authorization fact, not a
 * timing race. */
export class NotYourAssignmentError extends Error {
  constructor() {
    super("This conversation is not assigned to you");
    this.name = "NotYourAssignmentError";
  }
}

/**
 * P1-6: atomically self-assigns an UNASSIGNED conversation to the
 * authenticated caller. A single conditional UPDATE (the same fails-closed
 * CAS idiom as chargeMessage in server/modules/billing/message-billing.ts
 * -- "WHERE ... AND <still-in-the-expected-state>", never read-then-write),
 * so two agents claiming the same conversation at the same instant cannot
 * both succeed: exactly one UPDATE affects a row, the other affects zero
 * and is told so explicitly (AssignmentConflictError, mapped to 409 by the
 * controller) rather than silently overwriting or double-assigning.
 *
 * Deliberately does NOT let a claim steal an already-assigned conversation
 * -- the WHERE clause requires assignedToUserId IS NULL. Reassigning
 * someone else's conversation is a different, more privileged operation
 * this function does not perform (see this phase's report for why that was
 * deferred rather than guessed at).
 *
 * Tenant isolation: the WHERE clause requires businessId to match, exactly
 * like every other query in this file -- a conversation from a different
 * business can never be claimed via this function regardless of what id is
 * supplied, and returns the same NotFoundError as any other cross-tenant id
 * guess (not a distinguishable "wrong business" response).
 */
export async function claimConversation(businessId: number, businessConversationId: number, authenticatedUserId: number): Promise<BusinessConversationSummary> {
  const [existing] = await db.select({ id: businessConversations.id }).from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
  if (!existing) throw new NotFoundError("Conversation not found");

  const [updated] = await db.update(businessConversations)
    .set({ assignedToUserId: authenticatedUserId })
    .where(and(
      eq(businessConversations.id, businessConversationId),
      eq(businessConversations.businessId, businessId),
      isNull(businessConversations.assignedToUserId),
    ))
    .returning();

  if (!updated) throw new AssignmentConflictError("This conversation was already claimed");

  // P2: publishes only on the success path -- the CAS UPDATE above is a
  // single atomic statement (no db.transaction wrapper needed here, same
  // as before P2), so "after a successful resolution" simply means after
  // `updated` is confirmed non-empty, which this line already guarantees
  // by being unreachable otherwise (the throw above returns first).
  publishMessagingEvent({
    type: "assignment.changed",
    businessId,
    conversationId: businessConversationId,
    assignedToUserId: authenticatedUserId,
    assignedToUsername: null, // resolved by summarizeConversation below if the subscriber needs it; kept out of the event to avoid an extra query on the hot claim path
    operation: "claim",
  });

  return summarizeConversation(businessId, businessConversationId);
}

/**
 * P1-6: releases the caller's OWN claim on a conversation -- symmetric,
 * same-authority-level counterpart to claimConversation (an agent may
 * release what they themselves hold; this is not the elevated
 * "company_admin reassigns/unassigns anyone's conversation" operation,
 * which was deliberately not built this phase). The WHERE clause requires
 * assignedToUserId to equal the caller's own id -- a different agent's
 * assignment cannot be cleared this way, mapped by the controller to 403
 * via NotYourAssignmentError, not silently ignored or allowed.
 */
export async function unassignConversation(businessId: number, businessConversationId: number, authenticatedUserId: number): Promise<BusinessConversationSummary> {
  const [existing] = await db.select({ id: businessConversations.id, assignedToUserId: businessConversations.assignedToUserId })
    .from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
  if (!existing) throw new NotFoundError("Conversation not found");
  if (existing.assignedToUserId !== authenticatedUserId) throw new NotYourAssignmentError();

  const [updated] = await db.update(businessConversations)
    .set({ assignedToUserId: null })
    .where(and(
      eq(businessConversations.id, businessConversationId),
      eq(businessConversations.businessId, businessId),
      eq(businessConversations.assignedToUserId, authenticatedUserId),
    ))
    .returning();

  if (!updated) throw new NotYourAssignmentError(); // lost the race to someone reassigning in between the check and the update

  publishMessagingEvent({
    type: "assignment.changed",
    businessId,
    conversationId: businessConversationId,
    assignedToUserId: null,
    assignedToUsername: null,
    operation: "release",
  });

  return summarizeConversation(businessId, businessConversationId);
}

/**
 * P1-7: the target of an admin assign/reassign is not a member of this
 * business -- either the user id doesn't exist, belongs to a different
 * organizationId, or is deactivated. Deliberately distinct from
 * NotFoundError (which means "the conversation itself is missing/wrong
 * tenant") since this is about the ASSIGNEE, not the conversation.
 */
export class InvalidAssigneeError extends Error {
  constructor(message: string = "Target user is not an eligible member of this business") {
    super(message);
    this.name = "InvalidAssigneeError";
  }
}

/**
 * P1-7: lightweight roster for the admin reassignment picker -- id/username
 * only for active members of this exact business, via the same
 * users.organizationId === businessId check adminSetConversationAssignment
 * itself enforces below (and the same one server/business-rbac-routes.ts
 * uses for its target-user check). Deliberately NOT reusing
 * getAgentStatusRows (server/b2b-routes.ts) -- that endpoint pulls in live
 * call status/duration for the full Team tab and is scoped to the caller's
 * OWN organizationId only (no :businessId param, so not directly reusable
 * behind requireCompanyAccess); this is a smaller, purpose-built read.
 */
export async function listEligibleAssignees(businessId: number): Promise<{ id: number; username: string }[]> {
  const rows = await db.select({ id: users.id, username: users.username })
    .from(users)
    .where(and(eq(users.organizationId, businessId), eq(users.isActive, true)));
  return rows;
}

/**
 * P1-7: company_admin/super_admin-only assignment mutation -- covers
 * assign (conversation currently unassigned), reassign (currently assigned
 * to someone else), and unassign (targetUserId === null), all through one
 * endpoint per the smallest-API-surface guidance, since all three are the
 * same authority-checked write to the same field.
 *
 * Authorization model (see this phase's report for the full architecture
 * comparison): gated at the ROUTE by requireRole("company_admin",
 * "super_admin") -- the same administrative-role-gate pattern
 * server/business-rbac-routes.ts already established for "company_admin
 * mutates another org member's state within their own business", not a new
 * MESSAGING_REASSIGN permission. MESSAGING_SEND/MESSAGING_VIEW were ruled
 * out as the gate because role-middleware.ts's default permission sets
 * grant BOTH to agent and company_admin identically -- an agent already
 * holds MESSAGING_SEND, so gating reassignment behind it would hand every
 * agent the same reassignment power this phase is explicitly not supposed
 * to grant them.
 *
 * Race-condition behavior (deliberately different from claimConversation's
 * CAS-against-NULL): an admin's authority to reassign does not depend on
 * the conversation's CURRENT assignee the way a self-claim depends on it
 * being unassigned -- there is no "expected prior state" for an admin
 * write to be conditioned on. The UPDATE is unconditional on
 * assignedToUserId (only conditioned on id+businessId, i.e. still tenant-
 * scoped and existence-checked), so concurrent admin reassignments
 * serialize on Postgres's normal row lock and the LAST COMMITTED write
 * wins deterministically -- no torn/partial state is possible, and every
 * individual write (including ones a later write immediately overwrites)
 * is still captured in the audit log, so the full history survives even
 * though only the final value is "current". This is standard last-write-
 * wins admin-override semantics, not a bug -- unlike claim/unassign there
 * is no meaningful "conflict" a second admin caller needs to be told about.
 *
 * Tenant isolation: both the conversation lookup/update AND the assignee
 * eligibility check are scoped to businessId -- a client cannot reassign a
 * conversation belonging to a different business (NotFoundError, same as
 * claim/unassign), and cannot assign to a user who is not a member of
 * exactly this business (InvalidAssigneeError) even if that user id is
 * valid in some OTHER business.
 */
export async function adminSetConversationAssignment(
  businessId: number,
  businessConversationId: number,
  actingUserId: number,
  targetUserId: number | null,
): Promise<BusinessConversationSummary> {
  const [existing] = await db.select({ id: businessConversations.id, assignedToUserId: businessConversations.assignedToUserId })
    .from(businessConversations)
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)));
  if (!existing) throw new NotFoundError("Conversation not found");

  if (targetUserId !== null) {
    const [target] = await db.select({ id: users.id, organizationId: users.organizationId, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, targetUserId));
    if (!target || target.organizationId !== businessId || !target.isActive) {
      throw new InvalidAssigneeError();
    }
  }

  const previousAssigneeId = existing.assignedToUserId;

  const [updated] = await db.update(businessConversations)
    .set({ assignedToUserId: targetUserId })
    .where(and(eq(businessConversations.id, businessConversationId), eq(businessConversations.businessId, businessId)))
    .returning();
  if (!updated) throw new NotFoundError("Conversation not found");

  const operation = targetUserId === null ? "unassign" : previousAssigneeId === null ? "assign" : "reassign";
  await createAuditLog({
    userId: actingUserId,
    organizationId: businessId,
    action: AUDIT_ACTION.UPDATE,
    entityType: "business_conversation_assignment",
    entityId: businessConversationId,
    oldValue: { assignedToUserId: previousAssigneeId },
    newValue: { assignedToUserId: targetUserId },
    metadata: { operation, conversationId: existing.id },
  });

  const summary = await summarizeConversation(businessId, businessConversationId);

  // P2: published after both the UPDATE and the audit-log write have
  // completed -- this function has no db.transaction wrapper (each write
  // is its own already-committed statement, same as claim/unassign above),
  // so there is no rollback window to worry about here either.
  publishMessagingEvent({
    type: "assignment.changed",
    businessId,
    conversationId: businessConversationId,
    assignedToUserId: targetUserId,
    assignedToUsername: summary.assignedToUsername,
    operation,
  });

  return summary;
}

/** The business team member who answers a customer's call (see getBusinessCallTargetHandler). */
export async function pickBusinessCallee(businessId: number, customerUserId: number): Promise<{ userId: number; businessName: string } | null> {
  const [org] = await db.select({ name: organizations.name, status: organizations.status, isActive: organizations.isActive })
    .from(organizations).where(eq(organizations.id, businessId));
  if (!org || org.status !== "approved" || !org.isActive) return null;
  const team = await db.select({ id: users.id, role: users.role }).from(users)
    .where(and(eq(users.organizationId, businessId), eq(users.isActive, true)));
  const teamIds = new Set(team.map((u) => u.id));
  if (teamIds.size === 0) return null;

  const [customer] = await db.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.businessId, businessId), eq(customers.linkedUserId, customerUserId)));
  if (customer) {
    const [conv] = await db.select().from(businessConversations)
      .where(and(eq(businessConversations.businessId, businessId), eq(businessConversations.customerId, customer.id)));
    if (conv?.assignedToUserId && teamIds.has(conv.assignedToUserId)) return { userId: conv.assignedToUserId, businessName: org.name };
    if (conv) {
      const agents = await db.select().from(messagingParticipants).where(and(
        eq(messagingParticipants.conversationId, conv.conversationId),
        eq(messagingParticipants.participantType, MESSAGING_PARTICIPANT_TYPE.USER),
        ne(messagingParticipants.participantId, customerUserId),
      ));
      if (agents.length) {
        const [last] = await db.select({ sender: messagingMessages.senderParticipantId }).from(messagingMessages)
          .where(and(eq(messagingMessages.conversationId, conv.conversationId), inArray(messagingMessages.senderParticipantId, agents.map((a) => a.id))))
          .orderBy(desc(messagingMessages.createdAt)).limit(1);
        const agent = agents.find((a) => a.id === last?.sender);
        if (agent && teamIds.has(agent.participantId)) return { userId: agent.participantId, businessName: org.name };
      }
    }
  }
  const admin = team.find((u) => u.role === "company_admin") ?? team[0];
  return { userId: admin.id, businessName: org.name };
}