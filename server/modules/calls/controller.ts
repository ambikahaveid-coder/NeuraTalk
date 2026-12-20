/**
 * Calls controller — thin request/response adapters.
 * Validates input, delegates to service, maps result to HTTP.
 */

import { callLanguageRequiredBody, firstNonVoiceLanguage, isCallLanguageRequired, languageForInitiator } from "../../call-language";
import { zodMessage } from "../zod-message";
import type { Request, Response } from "express";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { logger } from "../../observability";
import { db } from "../../db";
import { groupChats, groupChatMembers, organizations } from "@shared/schema";
import { getRedisClient } from "../../redis";
import type { AuthenticatedUser } from "../../role-middleware";
import {
  grantConsent,
  revokeConsent,
  updateConsent,
  checkPreCallConsent,
  PRIVACY_DISCLOSURES,
  TELCO_SAFE_MESSAGING,
  getServiceDisclaimer,
  logConsentAction,
  getAudioPolicy,
} from "../../call-privacy";
import {
  getActiveCalls,
  getUserCalls,
  getCall,
  getCallWithDetails,
  getGatewayStatus,
  getIceServers,
  addParticipant,
  removeParticipant,
  muteParticipant,
  handleNativeTelephonyEvent,
  type NativeTelephonyEvent,
  connectCall,
  updateCallStatus,
  endCall as gatewayEndCall,
  processAudioChunk,
} from "./gateway";
import {
  processStreamingAudio,
  getCallHealth,
  handleConnectionInterrupt,
  handleConnectionResume,
  hasCallConsent,
  verifyCallConsent,
} from "./streaming";
import { hasValidConsent } from "../../call-privacy";
import { CALL_STATUS, PERMISSIONS, bridgedCalls, users } from "@shared/schema";
import { normalizePhoneNumber } from "@shared/phone";
import { isBlocked } from "../../blocking";
import * as svc from "./service";
import { logSetupLatency as logConnectStageLatency, elapsedMs as connectElapsedMs, readSmartCallForRing } from "./smart-router";
import { getMetricsSnapshot, getVoiceMetricsSnapshot } from "./metrics";
import {
  isTerminalSmartCallState,
  normalizeSmartCallState,
  SMART_CALL_STATE,
} from "./lifecycle";
import {
  buildUnifiedSessionFromLegacyCall,
  buildUnifiedSessionFromInitiateResponse,
  buildUnifiedSessionFromSmartCall,
} from "./session-view";
import { isPSTNAvailable } from "../../pstn/registry";
import { openIncomingStream } from "./incoming-stream";
import { INCOMING_CALLS_STREAM, issueSseTicket, ticketStreamPath } from "./sse-ticket";
import { isLegacyTwilioBridgeEnabled } from "../../call-platform-config";
import { verifyWebhook as verifyLiveKitWebhook } from "../../livekit-service";

// Must match issueBotToken's default `botName` (server/livekit-service.ts)
// and BOT_DEFAULT_IDENTITY (server/translator-bot.ts).
const TRANSLATOR_BOT_IDENTITY = "neuratalk-translator";

const initiateSchema = z.object({
  calleeIdentifier: z.string().min(1),
  callType: z.enum(["voice", "video"]),
  myLanguage: z.string().min(2).max(16).optional().default("auto"),
  theirLanguage: z.string().min(2).max(16).optional().default("auto"),
  translationEnabled: z.boolean().optional(),
  // Omitted by the mobile app, which has no subtitle UI — "subtitles" there
  // meant a translated call delivered neither voice nor visible captions.
  // The web client always sends an explicit mode.
  translationMode: z.enum(["off", "subtitles", "voice"]).optional().default("voice"),
  enableLipsync: z.boolean().optional(),
  enableRecording: z.boolean().optional(),
  // From the business app, calling a customer: the customer sees the business name.
  asBusiness: z.boolean().optional(),
  // Sent by clients that can show a call-language picker. They get
  // CALL_LANGUAGE_REQUIRED (409) instead of a call in auto-detect.
  callLanguageAware: z.boolean().optional(),
});

function mapMsg91StatusToSmartState(providerStatus: string): typeof SMART_CALL_STATE[keyof typeof SMART_CALL_STATE] | null {
  const status = String(providerStatus || "").trim().toLowerCase();
  if (!status) return null;

  if (status.includes("queue") || status.includes("queued") || status.includes("initiat")) {
    return SMART_CALL_STATE.CREATED;
  }
  if (status.includes("answer") || status.includes("connect")) {
    return SMART_CALL_STATE.ANSWERED;
  }
  if (status.includes("progress") || status.includes("bridged") || status.includes("in-progress")) {
    return SMART_CALL_STATE.ACTIVE;
  }
  if (status.includes("ring") || status.includes("queue")) {
    return SMART_CALL_STATE.RINGING;
  }
  if (status.includes("busy")) {
    return SMART_CALL_STATE.BUSY;
  }
  if (status.includes("no-answer") || status.includes("no answer") || status.includes("miss")) {
    return SMART_CALL_STATE.MISSED;
  }
  if (status.includes("cancel") || status.includes("reject")) {
    return SMART_CALL_STATE.CANCELLED;
  }
  if (status.includes("fail") || status.includes("unreachable") || status.includes("balance")) {
    return SMART_CALL_STATE.FAILED;
  }
  if (status.includes("complete") || status.includes("end")) {
    return SMART_CALL_STATE.ENDED;
  }

  return null;
}

function shouldIgnoreProviderTransition(
  currentStatus: string | undefined,
  nextStatus: typeof SMART_CALL_STATE[keyof typeof SMART_CALL_STATE],
): boolean {
  const current = normalizeSmartCallState(currentStatus);
  if (!current) return false;
  if (current === nextStatus) return true;
  if (isTerminalSmartCallState(current)) return true;
  if (current === SMART_CALL_STATE.ACTIVE && (nextStatus === SMART_CALL_STATE.ANSWERED || nextStatus === SMART_CALL_STATE.RINGING)) {
    return true;
  }
  if (current === SMART_CALL_STATE.ANSWERED && nextStatus === SMART_CALL_STATE.RINGING) {
    return true;
  }
  return false;
}

function hasPermission(user: AuthenticatedUser | undefined, permission: string): boolean {
  if (!user) {
    return false;
  }

  return user.role === "super_admin"
    || user.permissions?.includes("*")
    || user.permissions?.includes(permission)
    || false;
}

function canViewAllCalls(user: AuthenticatedUser | undefined): boolean {
  return hasPermission(user, PERMISSIONS.CALLS_VIEW_ALL);
}

function parseNumericCallId(rawCallId: string): number | null {
  const callId = Number.parseInt(rawCallId, 10);
  return Number.isFinite(callId) ? callId : null;
}

function smartCallParticipantIds(record: svc.SmartCallRecord): string[] {
  const metadataParticipants = Array.isArray(record.metadata?.participantIds)
    ? (record.metadata.participantIds as unknown[]).filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      )
    : [];

  return Array.from(
    new Set([
      ...(record.calleeUserId ? [record.calleeUserId] : []),
      ...metadataParticipants,
    ]),
  );
}

function smartCallOrganizationIds(record: svc.SmartCallRecord): number[] {
  const metadataOrganizations = Array.isArray(record.metadata?.participantOrganizations)
    ? (record.metadata.participantOrganizations as unknown[]).filter(
        (value): value is number => typeof value === "number" && Number.isFinite(value),
      )
    : [];

  return Array.from(
    new Set(
      [
        record.callerOrganizationId,
        record.calleeOrganizationId,
        ...metadataOrganizations,
      ].filter((value): value is number => typeof value === "number" && Number.isFinite(value)),
    ),
  );
}

function isActiveStatus(status: string | null | undefined): boolean {
  const smartState = normalizeSmartCallState(status);
  if (smartState) {
    return !isTerminalSmartCallState(smartState);
  }

  const activeStatuses: string[] = [
    CALL_STATUS.PENDING,
    CALL_STATUS.RINGING,
    CALL_STATUS.ACTIVE,
    CALL_STATUS.ON_HOLD,
  ];
  return activeStatuses.includes(status ?? "");
}

/**
 * Adds what the call's side info knows: "Calling…" → "Ringing…" once the
 * callee's phone said it rings (like WhatsApp), whether push could reach it
 * ("no_device" = it can't right now), and who is on the call for the callee
 * (their AI assistant, or they took over).
 */
async function withSideInfo(record: svc.SmartCallRecord) {
  const base = serializeSmartCall(record);
  const side = await svc.getCallSideInfo(record.callId);
  return {
    ...base,
    calleeRinging: Boolean(side.calleeRingingAt),
    calleePush: side.calleePush ?? null,
    answeredBy: side.answeredBy ?? base.answeredBy,
  };
}

function serializeSmartCall(record: svc.SmartCallRecord) {
  const connectedAtMs = record.connectedAt ? Date.parse(record.connectedAt) : NaN;
  const endedAtMs = record.endedAt ? Date.parse(record.endedAt) : Date.now();
  const duration = Number.isFinite(connectedAtMs)
    ? Math.max(0, Math.floor((endedAtMs - connectedAtMs) / 1000))
    : null;

  return {
    id: record.callId,
    callId: record.callId,
    status: record.status,
    // Filled from the call's side info by withSideInfo() (callById, connect).
    calleeRinging: false,
    calleePush: null as string | null,
    answeredBy: ((record.metadata as Record<string, unknown> | undefined)?.answeredBy as string | undefined) ?? null,
    joinMethod: record.joinMethod,
    callerUserId: Number.parseInt(record.callerId, 10) || null,
    receiverUserId: record.calleeUserId ? Number.parseInt(record.calleeUserId, 10) || null : null,
    callerNumber: record.callerNumber ?? null,
    receiverNumber: record.calleeIdentifier,
    callType: record.callType,
    callerLanguage: record.callerLanguage,
    receiverLanguage: record.calleeLanguage ?? null,
    translationEnabled: record.languageDetectionActive,
    startedAt: record.createdAt,
    connectedAt: record.connectedAt ?? null,
    endedAt: record.endedAt ?? null,
    duration,
    livekitUrl: record.livekitUrl ?? null,
    pstnCallId: record.pstnCallId ?? null,
    metadata: {
      ...(record.metadata || {}),
      participantIds: smartCallParticipantIds(record),
    },
  };
}

async function isUserInRequesterOrganization(
  requester: AuthenticatedUser,
  targetUserId: number,
): Promise<boolean> {
  if (!requester.organizationId) {
    return false;
  }

  const targetUser = await db.query.users.findFirst({
    columns: {
      id: true,
      organizationId: true,
    },
    where: eq(users.id, targetUserId),
  });

  return !!targetUser && targetUser.organizationId === requester.organizationId;
}

async function canAccessRequestedUser(
  requester: AuthenticatedUser,
  targetUserId: number,
): Promise<boolean> {
  if (requester.id === targetUserId || requester.role === "super_admin") {
    return true;
  }

  if (!canViewAllCalls(requester)) {
    return false;
  }

  return isUserInRequesterOrganization(requester, targetUserId);
}

async function legacyCallMatchesRequesterOrganization(
  requester: AuthenticatedUser,
  call: { callerUserId?: number | null; receiverUserId?: number | null },
): Promise<boolean> {
  if (!requester.organizationId) {
    return false;
  }

  const participantIds = [call.callerUserId, call.receiverUserId].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
  if (participantIds.length === 0) {
    return false;
  }

  const participantUsers = await db.select({
    organizationId: users.organizationId,
  }).from(users).where(inArray(users.id, participantIds));

  return participantUsers.some((participant) => participant.organizationId === requester.organizationId);
}

async function canAccessLegacyCall(
  requester: AuthenticatedUser,
  call: { callerUserId?: number | null; receiverUserId?: number | null },
): Promise<boolean> {
  if (
    requester.role === "super_admin"
    || requester.id === call.callerUserId
    || requester.id === call.receiverUserId
  ) {
    return true;
  }

  if (!canViewAllCalls(requester)) {
    return false;
  }

  return legacyCallMatchesRequesterOrganization(requester, call);
}

function canAccessSmartCall(requester: AuthenticatedUser, call: svc.SmartCallRecord): boolean {
  if (requester.role === "super_admin" || String(requester.id) === call.callerId) {
    return true;
  }

  if (call.calleeUserId && String(requester.id) === call.calleeUserId) {
    return true;
  }

  if (smartCallParticipantIds(call).includes(String(requester.id))) {
    return true;
  }

  if (!canViewAllCalls(requester) || !requester.organizationId) {
    return false;
  }

  return smartCallOrganizationIds(call).includes(requester.organizationId);
}

function sendAccessDenied(res: Response) {
  return res.status(403).json({ error: "Access denied" });
}

function respondWithInitiateError(res: Response, error: unknown) {
  if (isCallLanguageRequired(error)) {
    return res.status(409).json(callLanguageRequiredBody((error as any).offending));
  }
  const message = error instanceof Error ? error.message : String(error || "Call initiate failed");

  if (message.includes("LIVEKIT_UNAVAILABLE") || message.includes("livekit timed out") || message.includes("livekit-control-plane")) {
    return res.status(503).json({
      message: "Call service is not configured. LiveKit API keys are required.",
      code: "LIVEKIT_UNAVAILABLE",
    });
  }

  if (message.includes("PSTN_NOT_CONFIGURED")) {
    return res.status(503).json({
      message: "PSTN calling is not configured. Add MSG91_AUTH_KEY or TWILIO credentials to enable calling mobile numbers.",
      code: "PSTN_NOT_CONFIGURED",
    });
  }

  if (message.includes("CALLEE_PHONE_REQUIRED_FOR_PSTN")) {
    return res.status(400).json({ message: "Phone number is required for PSTN calling." });
  }

  if (message.includes("APP_BASE_URL_REQUIRED_FOR_PSTN_WEBHOOKS")) {
    return res.status(503).json({
      message: "PSTN bridge is not ready. Configure a public callback base URL before calling mobile numbers.",
    });
  }

  if (message.includes("LIVEKIT_SIP_DOMAIN_REQUIRED_FOR_PSTN")) {
    return res.status(503).json({
      message: "PSTN bridge is not ready. LiveKit SIP domain is missing.",
    });
  }

  if (message.includes("FRAUD_CHECK_BLOCKED")) {
    return res.status(403).json({
      message: "This call was blocked by automated fraud protection. Contact support if this was a legitimate call.",
    });
  }

  if (message.includes("MSG91 outbound call failed: 401")) {
    return res.status(503).json({
      message: "PSTN bridge authentication failed. Check MSG91 credentials before calling mobile numbers.",
    });
  }

  if (message.includes("MSG91 outbound call failed: invalid destination number")) {
    return res.status(400).json({
      message: "Invalid phone number for PSTN calling. Use a valid mobile number with country code if needed.",
    });
  }

  if (message.includes("MSG91_VOICE_CALLER_ID must be configured")) {
    return res.status(503).json({
      message: "PSTN caller identity is not configured. Set a verified MSG91 caller ID first.",
    });
  }

  if (message.includes("MSG91_AUTH_KEY not configured")) {
    return res.status(503).json({
      message: "PSTN bridge credentials are missing. Configure MSG91 before calling mobile numbers.",
    });
  }

  return res.status(500).json({ message });
}

export function livekitConfig(_req: Request, res: Response) {
  res.json(svc.getLivekitClientConfig());
}

export async function initiate(req: Request, res: Response) {
  try {
    const parsed = initiateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid request", errors: parsed.error.flatten() });
    }
    const user = req.user!;

    // Resolve the callee to a real user (when it's an app identifier, not a
    // raw PSTN number) so a block between the two can actually be checked --
    // mirrors personal-chat-routes.ts's resolveRecipientUser lookup.
    const calleeIdentifier = parsed.data.calleeIdentifier;
    const normalizedPhone = normalizePhoneNumber(calleeIdentifier);
    const calleeColumns = { id: users.id, organizationId: users.organizationId };
    // The router also accepts a plain user id ("7"); without this lookup such
    // a call skipped the block check.
    const byId = /^\d{1,9}$/.test(calleeIdentifier.trim())
      ? await db.select(calleeColumns).from(users).where(eq(users.id, Number(calleeIdentifier)))
      : [];
    const [calleeUser] = byId.length ? byId : await db.select(calleeColumns).from(users).where(or(
      eq(users.username, calleeIdentifier),
      eq(users.email, calleeIdentifier),
      eq(users.phone, normalizedPhone),
    ));
    if (calleeUser && (await isBlocked(user.id, calleeUser.id))) {
      return res.status(403).json({ message: "This call can't be completed.", code: "BLOCKED" });
    }

    let callerName = user.displayName?.trim() || user.username;
    // A business calling a customer needs the customer's call permission (WhatsApp Calling API rules).
    let businessCall: { businessId: number; customerId: number } | null = null;
    if (parsed.data.asBusiness && user.organizationId) {
      const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, user.organizationId));
      if (org?.name) callerName = org.name;
      const { getEnforcement } = await import("../messaging/policy");
      const enforcement = await getEnforcement(user.organizationId);
      if (enforcement.level === "locked" || enforcement.level === "disabled") {
        return res.status(403).json({ code: enforcement.level === "locked" ? "ACCOUNT_LOCKED" : "ACCOUNT_DISABLED", message: `NeuraTalk ${enforcement.level} this business account: ${enforcement.action!.reason}` });
      }
      const perms = await import("../messaging/call-permissions");
      const customerId = await perms.customerForCallee(user.organizationId, calleeUser?.id ?? null, normalizedPhone || null);
      if (!customerId) {
        return res.status(403).json({ code: "NO_CALL_PERMISSION", message: "This person isn't your customer yet. They need to message you and allow calls first." });
      }
      const gate = await perms.businessCallGate(user.organizationId, customerId);
      if (gate) return res.status(gate.code === "CALL_LIMIT_REACHED" ? 429 : 403).json({ code: gate.code, message: gate.message });
      businessCall = { businessId: user.organizationId, customerId };
    }
    const result = await svc.initiateCall({
      callerId: String(user.id),
      callerUsername: callerName,
      callerNumber: (user as any).phone || "",
      calleeIdentifier: parsed.data.calleeIdentifier,
      callerLanguage: parsed.data.myLanguage,
      callLanguageAware: parsed.data.callLanguageAware === true,
      calleeLanguage: parsed.data.theirLanguage,
      translationEnabled: parsed.data.translationEnabled,
      callerTranslationMode: parsed.data.translationEnabled === false ? "off" : parsed.data.translationMode,
      callType: parsed.data.callType,
      enableLipsync: parsed.data.enableLipsync,
      enableRecording: parsed.data.enableRecording,
    });
    if (businessCall && result?.callId) {
      const perms = await import("../messaging/call-permissions");
      await perms.recordBusinessCall(String(result.callId), businessCall.businessId, businessCall.customerId).catch(() => undefined);
    } else if (!parsed.data.asBusiness && calleeUser?.organizationId && calleeUser.organizationId !== user.organizationId) {
      // A customer calling a business: temporary permission to call back, if the business turned that on.
      void import("../messaging/call-permissions").then((m) => m.grantOnCustomerCall(calleeUser.organizationId!, user.id)).catch(() => undefined);
    }
    res.json({
      ...result,
      session: buildUnifiedSessionFromInitiateResponse(result, {
        callerId: String(user.id),
        callerNumber: (user as any).phone || "",
        callerDisplayName: user.displayName?.trim() || user.username || null,
        calleeIdentifier: parsed.data.calleeIdentifier,
        callerLanguage: parsed.data.myLanguage,
        calleeLanguage: parsed.data.theirLanguage,
        translationMode: parsed.data.translationEnabled === false || result.translationActive === false ? "off" : parsed.data.translationMode,
        translationEnabled: result.translationActive ?? parsed.data.translationEnabled ?? true,
      }),
    });
  } catch (e: any) {
    logger.error("CallInitiate", `Failed: ${e?.message}`, e);
    return respondWithInitiateError(res, e);
  }
}

function conferenceResponse(
  user: { id: number | string; username?: string | null },
  result: Awaited<ReturnType<typeof svc.initiateConference>>,
  opts: { participantIds: string[]; title?: string; hostLanguage: string; callType: "voice" | "video"; groupId?: number },
) {
  return {
    ...result,
    session: {
      id: result.callId,
      callId: result.callId,
      sessionId: result.callId,
      status: "created",
      routeType: "conference",
      transport: "livekit",
      provider: "conference",
      callType: opts.callType,
      sourceLanguage: opts.hostLanguage,
      targetLanguage: "multi",
      translationEnabled: true,
      translationMode: "voice",
      callerIdentityMode: "app_identity",
      callerIdentityDisclaimer: null,
      caller: {
        userId: String(user.id),
        externalId: String(user.id),
        phoneNumber: null,
        displayName: user.username || null,
      },
      callee: {
        userId: null,
        externalId: opts.participantIds.join(","),
        phoneNumber: null,
        displayName: opts.title || null,
      },
      maskedNumber: null,
      livekitUrl: result.livekitUrl ?? null,
      pstnCallId: null,
      createdAt: new Date().toISOString(),
      connectedAt: null,
      endedAt: null,
      durationSeconds: null,
      statusSource: "smart-router" as const,
      metadata: {
        participantIds: opts.participantIds,
        title: opts.title || null,
        groupId: opts.groupId ?? null,
      },
    },
  };
}

export async function conference(req: Request, res: Response) {
  try {
    const { hostLanguage: requestedHostLanguage, participantIds, title, callType, callLanguageAware } = req.body as {
      hostLanguage?: string;
      participantIds: string[];
      title?: string;
      callType?: string;
      callLanguageAware?: boolean;
    };
    if (!Array.isArray(participantIds)) {
      return res.status(400).json({ message: "participantIds required" });
    }
    const user = req.user!;
    const type = callType === "video" ? "video" : "voice";
    const hostLanguage = languageForInitiator(user, requestedHostLanguage, callLanguageAware === true);
    const result = await svc.initiateConference({
      hostId: String(user.id),
      hostUsername: user.displayName?.trim() || user.username,
      hostLanguage,
      participantIds,
      title,
      callType: type,
    });
    res.json(conferenceResponse(user, result, { participantIds, title, hostLanguage, callType: type }));
  } catch (e: any) {
    if (isCallLanguageRequired(e)) return res.status(409).json(callLanguageRequiredBody(e.offending));
    logger.error("CallConference", `Failed: ${e?.message}`, e);
    // Same answers as a group call: busy → 409, no money → 402; only real faults are 500.
    const busy = e?.message === "CONCURRENT_CALL_RESTRICTED";
    res.status(busy ? 409 : e?.message === "PAYMENT_REQUIRED" || e?.message === "INSUFFICIENT_BALANCE" ? 402 : 500)
      .json({ message: busy ? "You're already on a call." : e?.message ?? "Conference failed" });
  }
}

const GROUP_CALL_MAX_OTHERS = { voice: 15, video: 7 } as const;

/**
 * Voice or video call to everyone in a group chat. Only members can start
 * one, and only the group's other members are rung. Each person speaks and
 * hears their own language; people who share a language hear each other
 * directly, with no translation.
 */
export async function groupCall(req: Request, res: Response) {
  try {
    const groupId = Number.parseInt(String(req.params.groupId), 10);
    if (!Number.isFinite(groupId)) return res.status(400).json({ message: "Invalid group" });
    const type = req.body?.callType === "video" ? "video" : "voice";
    const user = req.user!;
    const [group] = await db.select({ id: groupChats.id, name: groupChats.name }).from(groupChats).where(eq(groupChats.id, groupId));
    if (!group) return res.status(404).json({ message: "Group not found" });
    const members = await db.select({ userId: groupChatMembers.userId }).from(groupChatMembers).where(eq(groupChatMembers.groupChatId, groupId));
    if (!members.some((m) => m.userId === Number(user.id))) {
      return res.status(403).json({ message: "You're not a member of this group." });
    }
    const participantIds = members.map((m) => String(m.userId)).filter((id) => id !== String(user.id));
    if (participantIds.length === 0) {
      return res.status(400).json({ message: "Add someone to the group before calling." });
    }
    if (participantIds.length > GROUP_CALL_MAX_OTHERS[type]) {
      return res.status(400).json({
        message: type === "video"
          ? `Group video calls support up to ${GROUP_CALL_MAX_OTHERS.video + 1} people.`
          : `Group calls support up to ${GROUP_CALL_MAX_OTHERS.voice + 1} people.`,
      });
    }
    const hostLanguage = languageForInitiator(user, null, req.body?.callLanguageAware === true);
    const result = await svc.initiateConference({
      hostId: String(user.id),
      hostUsername: user.displayName?.trim() || user.username,
      hostLanguage,
      participantIds,
      title: group.name,
      callType: type,
    });
    res.json(conferenceResponse(user, result, { participantIds, title: group.name, hostLanguage, callType: type, groupId }));
  } catch (e: any) {
    if (isCallLanguageRequired(e)) return res.status(409).json(callLanguageRequiredBody(e.offending));
    logger.error("GroupCall", `Failed: ${e?.message}`, e);
    const busy = e?.message === "CONCURRENT_CALL_RESTRICTED";
    res.status(busy ? 409 : e?.message === "PAYMENT_REQUIRED" || e?.message === "INSUFFICIENT_BALANCE" ? 402 : 500)
      .json({ message: busy ? "You're already on a call." : e?.message ?? "Group call failed" });
  }
}

export async function end(req: Request, res: Response) {
  try {
    const user = req.user!;
    const rawCallId = req.params.callId;

    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);

      // Client-reported reason (e.g. a real LiveKit disconnect cause like
      // "signalingConnectionFailure") -- previously always defaulted to the
      // generic "completed", which made every call end look like a normal
      // hangup in the stored record even when it was actually a connection
      // failure, masking the true cause for diagnosis.
      const rawReason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 64) : undefined;
      const reason = rawReason && /^[a-zA-Z0-9_.:-]+$/.test(rawReason) ? rawReason : undefined;

      // Group call: hanging up only takes *you* out. The call (and billing)
      // ends when the last person leaves; the watchdog closes empty rooms.
      if (call.joinMethod === "conference") {
        const others = await svc.countOthersInRoom(rawCallId, String(user.id));
        if (others !== null && others > 0) {
          await svc.removeIncomingCall(String(user.id), rawCallId).catch(() => undefined);
          return res.json({ callId: rawCallId, status: "left", remaining: others });
        }
      }

      const result = await svc.endCallById(rawCallId, reason);
      return res.json({
        callId: rawCallId,
        status: SMART_CALL_STATE.ENDED,
        ...result,
      });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });

    const call = await getCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(user, call))) return sendAccessDenied(res);

    const endedCall = await gatewayEndCall(callId);
    if (!endedCall) return res.status(404).json({ error: "Call not found" });
    res.json(endedCall);
  } catch (error) {
    console.error("Error ending call:", error);
    res.status(500).json({ error: "Failed to end call" });
  }
}

async function setHold(req: Request, res: Response, onHold: boolean) {
  try {
    const user = req.user!;
    const callId = req.params.callId;
    if (!svc.isSmartCallId(callId)) {
      return res.status(400).json({ error: "Hold is only supported for app-to-app calls" });
    }

    const call = await svc.getSmartCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);

    const updated = await svc.setCallHold(callId, String(user.id), onHold);
    res.json({ callId, onHold, metadata: updated.metadata });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("CALL_NOT_ACTIVE")) {
      return res.status(409).json({ error: "Call is not active", detail: message });
    }
    if (message === "CALL_NOT_FOUND") {
      return res.status(404).json({ error: "Call not found" });
    }
    logger.error("CallHold", `hold toggle failed: ${message}`);
    res.status(500).json({ error: "Failed to update hold state" });
  }
}

export async function holdCall(req: Request, res: Response) {
  return setHold(req, res, true);
}

export async function resumeCall(req: Request, res: Response) {
  return setHold(req, res, false);
}

export async function startCallRecording(req: Request, res: Response) {
  try {
    const user = req.user!;
    const callId = req.params.callId;
    const call = await svc.getSmartCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);

    const { startRecording } = await import("../../recording-service");
    const result = await startRecording({
      callId,
      requestedByUserId: user.id,
      organizationId: call.callerOrganizationId ?? call.calleeOrganizationId ?? null,
    });

    if (!result.success) {
      const status = result.reason === "CONSENT_REQUIRED" ? 403
        : result.reason === "CALL_NOT_FOUND" ? 404
        : result.reason === "STORAGE_NOT_CONFIGURED" || result.reason === "LIVEKIT_NOT_CONFIGURED" ? 503
        : 500;
      return res.status(status).json({ error: result.reason });
    }

    res.json({ success: true, recordingId: result.recordingId, egressId: result.egressId });
  } catch (error) {
    logger.error("CallController", "startCallRecording failed", error as Error);
    res.status(500).json({ error: "Failed to start recording" });
  }
}

export async function stopCallRecording(req: Request, res: Response) {
  try {
    const user = req.user!;
    const callId = req.params.callId;
    const call = await svc.getSmartCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);

    const { stopRecording } = await import("../../recording-service");
    const stopped = await stopRecording(callId);
    res.json({ success: stopped });
  } catch (error) {
    logger.error("CallController", "stopCallRecording failed", error as Error);
    res.status(500).json({ error: "Failed to stop recording" });
  }
}

export async function getCallRecording(req: Request, res: Response) {
  try {
    const user = req.user!;
    const callId = req.params.callId;
    const call = await svc.getSmartCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);

    const { getRecordingForCall, getRecordingDownloadUrl } = await import("../../recording-service");
    const recording = await getRecordingForCall(callId);
    if (!recording) return res.status(404).json({ error: "No recording for this call" });

    const downloadUrl = await getRecordingDownloadUrl(recording);
    res.json({
      status: recording.status,
      durationSeconds: recording.durationSeconds,
      downloadUrl,
      startedAt: recording.startedAt,
      completedAt: recording.completedAt,
    });
  } catch (error) {
    logger.error("CallController", "getCallRecording failed", error as Error);
    res.status(500).json({ error: "Failed to get recording" });
  }
}

const connectCallSchema = z.object({
  receiverNumber: z.string().min(10),
});

const updateStatusSchema = z.object({
  status: z.enum([
    "pending",
    "ringing",
    "active",
    "on_hold",
    "completed",
    "failed",
    "missed",
    "busy",
    "created",
    "answered",
    "ended",
    "cancelled",
  ]),
  metadata: z.record(z.unknown()).optional(),
  outboundCallSid: z.string().optional(),
});

export async function connect(req: Request, res: Response) {
  // Measure-only instrumentation (approved P1 audit) -- /connect showed a
  // consistent ~3s response time across every real-device call test this
  // session. Not optimizing here, only breaking the ~3s down into its real
  // stages so the actual bottleneck is known before anything is changed.
  const connectReceivedNs = process.hrtime.bigint();
  try {
    const rawCallId = req.params.callId;
    if (svc.isSmartCallId(rawCallId)) {
      const lookupStartNs = process.hrtime.bigint();
      const call = await svc.getSmartCall(rawCallId);
      logConnectStageLatency(rawCallId, call?.joinMethod ?? "pending", "connect_call_lookup", connectElapsedMs(lookupStartNs));
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(req.user!, call)) return sendAccessDenied(res);
      // A call that has already ended can't be joined (e.g. answered from the
      // lock screen after the caller hung up): say so plainly, no room token.
      const currentState = normalizeSmartCallState(call.status);
      if (currentState && isTerminalSmartCallState(currentState)) {
        return res.status(409).json({ error: "This call has ended.", code: "CALL_ENDED" });
      }
      // The AI assistant already answered for the callee, who now picks up
      // themselves: no state change -- they join, and the assistant steps aside.
      const meta = (call.metadata ?? {}) as Record<string, unknown>;
      const side = await svc.getCallSideInfo(rawCallId);
      const byAssistant = (side.answeredBy ?? meta.answeredBy) === "assistant";
      if (call.status === SMART_CALL_STATE.ANSWERED && byAssistant && String(call.calleeUserId ?? "") === String(req.user!.id)) {
        await svc.setCallSideInfo(rawCallId, { answeredBy: "owner", ownerTookOverAt: new Date().toISOString() });
        // (On another server the assistant also leaves when it sees the owner join the room.)
        void import("../../ai-assistant-voice").then((m) => m.ownerTookOver(rawCallId)).catch(() => undefined);
        return res.json(await withSideInfo(call));
      }
      // Answered by the callee's assistant: only the callee can step in.
      if (call.status === SMART_CALL_STATE.ANSWERED && byAssistant) {
        return res.status(409).json({ error: "This call was already answered." });
      }
      let updated;
      const transitionStartNs = process.hrtime.bigint();
      try {
        updated = await svc.updateSmartCallStatus(rawCallId, SMART_CALL_STATE.ANSWERED, {
          receiverNumber: req.body?.receiverNumber,
        });
      } catch (error: any) {
        logConnectStageLatency(rawCallId, call.joinMethod, "connect_state_transition", connectElapsedMs(transitionStartNs), { success: false });
        // Lost a race with the hang-up (the transition re-checks the latest
        // state atomically): tell the app plainly that the call is over.
        const latest = await svc.getSmartCall(rawCallId).catch(() => null);
        const latestState = normalizeSmartCallState(latest?.status);
        if (!latest || (latestState && isTerminalSmartCallState(latestState))) {
          return res.status(409).json({ error: "This call has ended.", code: "CALL_ENDED" });
        }
        return res.status(409).json({ error: error?.message ?? "Invalid call transition" });
      }
      // updateSmartCallStatus() covers persistence (mutateSmartCall) and, for
      // an ANSWERED transition specifically, billing activation
      // (activateBillingForCall) as one sequential unit internally -- not
      // split further here, since that function is shared by every other
      // call-state transition too and splitting it apart is a real code
      // change, not measurement, and is explicitly out of scope for this
      // measure-only pass.
      logConnectStageLatency(rawCallId, call.joinMethod, "connect_state_transition_and_persistence", connectElapsedMs(transitionStartNs));
      logConnectStageLatency(rawCallId, call.joinMethod, "connect_total_response", connectElapsedMs(connectReceivedNs));
      return res.json(updated ? serializeSmartCall(updated) : { callId: rawCallId, status: SMART_CALL_STATE.ANSWERED });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });
    const validation = connectCallSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: "Invalid request", details: validation.error.issues });
    }
    const existingCall = await getCall(callId);
    if (!existingCall) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(req.user!, existingCall))) return sendAccessDenied(res);
    const call = await connectCall(callId, validation.data.receiverNumber);
    if (!call) return res.status(404).json({ error: "Call not found" });
    res.json(call);
  } catch (error) {
    console.error("Error connecting call:", error);
    res.status(500).json({ error: "Failed to connect call" });
  }
}

export async function statusUpdate(req: Request, res: Response) {
  try {
    const validation = updateStatusSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: "Invalid request", details: validation.error.issues });
    }

    const user = req.user!;
    const rawCallId = req.params.callId;
    const { status, metadata } = validation.data;

    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);

      const nextState = normalizeSmartCallState(status);
      if (!nextState) {
        return res.status(400).json({ error: `Unsupported call state: ${status}` });
      }

      if (isTerminalSmartCallState(nextState)) {
        const result = await svc.endCallById(rawCallId, nextState);
        return res.json({
          callId: rawCallId,
          status: nextState,
          ...result,
        });
      }

      let updated;
      try {
        updated = await svc.updateSmartCallStatus(rawCallId, nextState, metadata);
      } catch (error: any) {
        return res.status(409).json({ error: error?.message ?? "Invalid call transition" });
      }
      if (!updated) return res.status(404).json({ error: "Call not found" });
      return res.json(serializeSmartCall(updated));
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });

    const call = await getCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(user, call))) return sendAccessDenied(res);

    const updated = await updateCallStatus(callId, status, metadata);
    if (!updated) return res.status(404).json({ error: "Call not found" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating call status:", error);
    res.status(500).json({ error: "Failed to update call status" });
  }
}

export async function reject(req: Request, res: Response) {
  try {
    const callId = req.params.id;
    const rejectingUserId = req.user!.id;

    // Resolve caller so we can send them a missed-call notification
    let callerUserId: number | null = null;
    if (svc.isSmartCallId(callId)) {
      const smartCall = await svc.getSmartCall(callId).catch(() => null);
      callerUserId = smartCall ? Number(smartCall.callerId) : null;
      // In a group call one person declining must not end it for everyone.
      if (smartCall?.joinMethod === "conference") {
        await svc.removeIncomingCall(String(rejectingUserId), callId);
        return res.json({ success: true });
      }
      void svc.updateSmartCallStatus(callId, CALL_STATUS.MISSED, { rejectedByUserId: rejectingUserId });
    }

    await svc.removeIncomingCall(String(rejectingUserId), callId);

    // Notify the caller that their call was missed
    if (callerUserId && callerUserId !== rejectingUserId) {
      const { createNotification } = await import("../../notification-routes");
      void createNotification({
        userId: callerUserId,
        type: "missed_call",
        title: "Missed Call",
        body: `Your call was not answered.`,
        data: { callId },
      });
    }

    res.json({ success: true });
  } catch {
    res.status(500).json({ message: "Reject failed" });
  }
}

// The callee's join details for one ringing call, by call id -- used when the
// person answers from the lock screen (does not depend on the read-once queue).
export async function incomingById(req: Request, res: Response) {
  const entry = await svc.getIncomingCallForCallee(String(req.user!.id), String(req.params.callId));
  if (!entry) return res.status(404).json({ error: "This call is no longer ringing for you", code: "CALL_NOT_RINGING" });
  res.json({ incoming: entry });
}

export async function incoming(req: Request, res: Response) {
  const next = await svc.popIncomingCall(String(req.user!.id));
  res.json({ incoming: next });
}

// SSE endpoint: the page keeps this open and the server pushes rings and
// "call ended" notices (see incoming-stream.ts). The page falls back to polling.
export async function incomingStream(req: Request, res: Response) {
  await openIncomingStream(req, res);
}

// A short, single-use ticket for opening one live-update stream (EventSource
// can't send the Authorization header, and the login token must not go in a URL).
async function sendStreamTicket(req: Request, res: Response, stream: string) {
  const sessionId = req.user?.sessionId;
  if (!sessionId) {
    return res.status(403).json({ error: "Sign in again to get live updates here.", code: "SESSION_REQUIRED" });
  }
  try {
    const { ticket, expiresInSeconds } = await issueSseTicket(req.user!.id, sessionId, stream);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ticket, expiresInSeconds });
  } catch (error) {
    logger.error("Calls", "Could not issue stream ticket", error as Error);
    res.status(503).json({ error: "Could not start live updates. Try again.", code: "TICKET_UNAVAILABLE" });
  }
}

export async function incomingStreamTicket(req: Request, res: Response) {
  return sendStreamTicket(req, res, INCOMING_CALLS_STREAM);
}

// POST /api/realtime/stream-ticket { stream: "/api/personal-chats/stream" | ... }
// Who may read the stream is still checked by the stream's own route.
export async function streamTicket(req: Request, res: Response) {
  const stream = ticketStreamPath(req.body?.stream);
  if (!stream) {
    return res.status(400).json({ error: "Unknown live-update stream.", code: "INVALID_STREAM" });
  }
  return sendStreamTicket(req, res, stream);
}

function verifyMsg91WebhookSignature(req: Request): boolean {
  const secret = process.env.MSG91_WEBHOOK_SECRET;
  if (!secret) {
    return (process.env.NODE_ENV || "").toLowerCase() !== "production";
  }

  const signature = req.headers["x-msg91-signature"] as string | undefined
    ?? req.headers["x-webhook-signature"] as string | undefined;

  if (!signature) {
    logger.warn("MSG91Webhook", "Webhook received without signature header — rejected");
    return false;
  }

  try {
    const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    const expected = createHmac("sha256", secret).update(body).digest("hex");
    // Constant-time comparison to prevent timing attacks
    const sigBuffer = Buffer.from(signature.replace(/^sha256=/, ""), "hex");
    const expBuffer = Buffer.from(expected, "hex");
    if (sigBuffer.length !== expBuffer.length) return false;
    return timingSafeEqual(sigBuffer, expBuffer);
  } catch {
    return false;
  }
}

function resolveMsg91WebhookCallId(req: Request): string | null {
  const candidates = [
    req.params.id,
    req.body?.metadata?.internalCallId,
    req.body?.internalCallId,
    req.body?.callId,
    req.body?.call_id,
    req.query?.callId,
    req.query?.call_id,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const value = candidate.trim();
    if (value.length > 0) {
      return value;
    }
  }

  return null;
}

function mapMsg91FailureReasonToSmartState(reason: unknown): typeof SMART_CALL_STATE[keyof typeof SMART_CALL_STATE] | null {
  const normalized = String(reason || "").trim().toLowerCase();
  if (!normalized) return null;

  if (normalized.includes("busy")) return SMART_CALL_STATE.BUSY;
  if (normalized.includes("no answer") || normalized.includes("no-answer") || normalized.includes("miss")) {
    return SMART_CALL_STATE.MISSED;
  }
  if (normalized.includes("reject") || normalized.includes("declin") || normalized.includes("cancel")) {
    return SMART_CALL_STATE.CANCELLED;
  }
  if (
    normalized.includes("fail")
    || normalized.includes("timeout")
    || normalized.includes("unreachable")
    || normalized.includes("not reachable")
    || normalized.includes("network")
    || normalized.includes("disconnected")
  ) {
    return SMART_CALL_STATE.FAILED;
  }

  return null;
}

function buildMsg91WebhookFingerprint(callId: string | null, body: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify({
      callId: callId || "unknown",
      providerCallId: (body as any)?.uuid ?? (body as any)?.call_id ?? null,
      providerStatus: (body as any)?.status ?? (body as any)?.event ?? (body as any)?.call_status ?? null,
      body,
    }))
    .digest("hex");
}

async function shouldProcessMsg91Webhook(callId: string | null, body: unknown): Promise<boolean> {
  const fingerprint = buildMsg91WebhookFingerprint(callId, body);
  const key = `msg91:webhook:${fingerprint}`;
  const result = await getRedisClient().set(key, "1", "EX", 60 * 60 * 24, "NX");
  return result === "OK";
}

async function handleMsg91Webhook(req: Request, res: Response, explicitCallId?: string | null) {
  if (!verifyMsg91WebhookSignature(req)) {
    return res.status(401).json({ error: "Invalid webhook signature" });
  }

  const callId = explicitCallId || resolveMsg91WebhookCallId(req);
  if (!(await shouldProcessMsg91Webhook(callId, req.body).catch(() => true))) {
    logger.info("MSG91Webhook", "Duplicate webhook ignored", {
      callId: callId || "unknown",
    });
    return res.json({ received: true, duplicate: true });
  }

  logger.info("MSG91Webhook", `call=${callId || "unknown"}`, {
    callId: callId || "unknown",
    providerCallId: req.body?.uuid ?? req.body?.call_id ?? null,
    providerStatus: req.body?.status ?? req.body?.event ?? req.body?.call_status ?? null,
  });

  const providerStatus = String(
    req.body?.status
      ?? req.body?.event
      ?? req.body?.call_status
      ?? req.body?.data?.status
      ?? "",
  ).toLowerCase();
  const providerFailureReason = req.body?.failureReason
    ?? req.body?.failure_reason
    ?? req.body?.hangup_cause
    ?? req.body?.reason
    ?? req.body?.data?.failureReason
    ?? null;

  const mappedStatus = mapMsg91StatusToSmartState(providerStatus) || mapMsg91FailureReasonToSmartState(providerFailureReason);

  if (mappedStatus && callId && svc.isSmartCallId(callId)) {
    try {
      const current = await svc.getSmartCall(callId);
      if (!current || shouldIgnoreProviderTransition(current.status, mappedStatus)) {
        return res.json({ received: true, ignored: true });
      }

      const providerMetadata = {
        providerStatus,
        providerUuid: req.body?.uuid ?? null,
        providerDirection: req.body?.direction ?? null,
        providerFailureReason,
        providerDurationSeconds: req.body?.duration ?? req.body?.bill_duration ?? req.body?.data?.duration ?? null,
        providerAnsweredAt: req.body?.answered_at ?? req.body?.answer_time ?? null,
        providerEndedAt: req.body?.ended_at ?? req.body?.end_time ?? null,
        webhookPayload: req.body,
      };

      if (mappedStatus === SMART_CALL_STATE.ANSWERED) {
        await svc.updateSmartCallStatus(callId, SMART_CALL_STATE.ANSWERED, {
          ...providerMetadata,
        });
        if (normalizeSmartCallState(current.status) !== SMART_CALL_STATE.ACTIVE) {
          await svc.updateSmartCallStatus(callId, SMART_CALL_STATE.ACTIVE, {
            ...providerMetadata,
          });
        }
      } else if (isTerminalSmartCallState(mappedStatus)) {
        await svc.endCallById(callId, mappedStatus);
      } else {
        await svc.updateSmartCallStatus(callId, mappedStatus, {
          ...providerMetadata,
        });
      }
    } catch (error) {
      logger.warn("MSG91Webhook", `state sync ignored for ${callId}: ${String(error)}`);
    }
  }

  res.json({ received: true });
}

export async function msg91Webhook(req: Request, res: Response) {
  return handleMsg91Webhook(req, res, req.params.id);
}

export async function msg91VoiceWebhook(req: Request, res: Response) {
  return handleMsg91Webhook(req, res, null);
}

/**
 * LiveKit server webhook — room_finished / participant_left / etc.
 * Room name === smart call id (see createCallRoom). This is the real-time
 * complement to the stale-media watchdog: it ends the call and finalizes
 * billing immediately instead of waiting for the poll interval.
 */
async function enforceEndedCallRoom(callId: string, identity: string): Promise<void> {
  try {
    const record = await readSmartCallForRing(callId);
    const state = normalizeSmartCallState(record?.status);
    const over = !record || (state !== null && isTerminalSmartCallState(state));
    if (!over) return;
    const { removeParticipant, endCallRoom } = await import("../../livekit-service");
    logger.warn("LiveKitWebhook", `join into ended call ${callId} refused: removing participant`, { callId, status: record?.status ?? "missing" });
    await removeParticipant(callId, identity).catch(() => undefined);
    await endCallRoom(callId).catch(() => undefined);
  } catch (error) {
    // Couldn't read the call (Redis trouble): leave the participant; the
    // room still empties when the call is cleaned up.
    logger.warn("LiveKitWebhook", `ended-call join check failed for ${callId}: ${String(error)}`);
  }
}

export async function livekitWebhook(req: Request, res: Response) {
  try {
    const rawBody = req.rawBody instanceof Buffer ? req.rawBody.toString("utf8") : JSON.stringify(req.body);
    const authHeader = req.headers.authorization || "";
    const event = await verifyLiveKitWebhook(rawBody, authHeader);

    // Phone lines through LiveKit SIP (Exotel etc.): ring agents for inbound calls,
    // and turn the phone participant joining/leaving into answered/ended call states.
    if (event.event === "participant_joined" || event.event === "participant_left") {
      const sip = await import("../../pstn/livekit-sip");
      if (sip.isSipParticipant(event.participant as any) || event.room?.name?.startsWith(sip.INBOUND_ROOM_PREFIX)) {
        const [{ handleInboundCall }, { processStatusEvent }, { removeParticipant }] = await Promise.all([
          import("../../pstn/inbound"), import("../../pstn/routes"), import("../../livekit-service"),
        ]);
        const outcome = await sip.handleLiveKitSipEvent(event as any, { handleInboundCall, processStatusEvent, removeParticipant })
          .catch((error) => { logger.warn("LiveKitWebhook", `phone line event failed: ${String(error)}`); return "error"; });
        if (outcome !== "ignored") logger.info("LiveKitWebhook", `phone line ${event.event} in ${event.room?.name}: ${outcome}`);
      }
    }

    const callId = event.room?.name;
    if (callId && svc.isSmartCallId(callId)) {
      if (event.event === "participant_joined" && event.participant?.identity) {
        // A room pass can't be revoked once issued (it is valid for its TTL),
        // so a pass handed out just before a hang-up could still be used to
        // join. The join itself is checked here: someone who joins the room
        // of a call that is over is removed, and the room closed.
        await enforceEndedCallRoom(callId, event.participant.identity);
      }
      if (event.event === "room_finished") {
        await svc.endCallById(callId, "room_finished").catch((error) => {
          logger.warn("LiveKitWebhook", `endCallById failed for ${callId}: ${String(error)}`);
        });
      } else if (event.event === "participant_left" && event.participant?.identity === TRANSLATOR_BOT_IDENTITY) {
        logger.warn("LiveKitWebhook", `translator bot participant left mid-call: ${callId}`);
      }
    }

    if (event.event === "egress_ended" && event.egressInfo) {
      const { handleEgressEndedWebhook } = await import("../../recording-service");
      const updated = await handleEgressEndedWebhook(event.egressInfo).catch((error) => {
        logger.warn("LiveKitWebhook", `handleEgressEndedWebhook failed: ${String(error)}`);
        return null;
      });
      if (updated && updated.status === "complete" && updated.organizationId) {
        const { dispatchEvent } = await import("../webhooks/service");
        void dispatchEvent(updated.organizationId, "recording.ready", {
          callId: updated.callId,
          recordingId: updated.id,
          durationSeconds: updated.durationSeconds,
        }).catch((error) => {
          logger.warn("LiveKitWebhook", `recording.ready dispatch failed: ${String(error)}`);
        });
      }
    }

    res.json({ received: true });
  } catch (error) {
    logger.warn("LiveKitWebhook", `signature verification / handling failed: ${String(error)}`);
    res.status(400).json({ received: false });
  }
}

// === CONSENT & PRIVACY ===

export async function consentCheckMe(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    const check = await checkPreCallConsent(userId);
    res.json({ hasConsent: check.canProceed });
  } catch (error) {
    console.error("Error checking consent:", error);
    res.status(500).json({ error: "Failed to check consent" });
  }
}

export async function consentGrantMe(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    const { termsAccepted, translationConsent, recordingConsent } = req.body;
    if (!termsAccepted || !translationConsent) {
      return res.status(400).json({ error: "Terms and translation consent are required" });
    }
    const consent = await grantConsent(userId, {
      translationProcessing: translationConsent,
      audioRecording: recordingConsent || false,
      emotionAnalysis: true,
      dataRetention: "none",
    });
    logConsentAction(userId, "grant", `Consent granted via web: v${consent.consentVersion}`);
    res.status(201).json({ success: true, consent });
  } catch (error) {
    console.error("Error granting consent:", error);
    res.status(500).json({ error: "Failed to grant consent" });
  }
}

export function privacyDisclosures(_req: Request, res: Response) {
  res.json({
    disclosures: PRIVACY_DISCLOSURES,
    disclaimer: getServiceDisclaimer(),
    messaging: TELCO_SAFE_MESSAGING,
  });
}

export async function consentCheckByUser(req: Request, res: Response) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: "Invalid user ID" });
    if (!(await canAccessRequestedUser(req.user!, userId))) return sendAccessDenied(res);
    const check = await checkPreCallConsent(userId);
    logConsentAction(userId, "check", `Consent check: canProceed=${check.canProceed}`);
    res.json(check);
  } catch (error) {
    console.error("Error checking consent:", error);
    res.status(500).json({ error: "Failed to check consent" });
  }
}

export async function consentGrantByUser(req: Request, res: Response) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: "Invalid user ID" });
    if (!(await canAccessRequestedUser(req.user!, userId))) return sendAccessDenied(res);
    const { translationProcessing, audioRecording, emotionAnalysis, dataRetention } = req.body;
    if (translationProcessing !== true) {
      return res.status(400).json({ error: "Translation processing consent is required to use this service" });
    }
    const consent = await grantConsent(userId, {
      translationProcessing,
      audioRecording,
      emotionAnalysis,
      dataRetention,
    });
    logConsentAction(userId, "grant", `Consent granted: v${consent.consentVersion}`);
    res.status(201).json(consent);
  } catch (error) {
    console.error("Error granting consent:", error);
    res.status(500).json({ error: "Failed to grant consent" });
  }
}

export async function consentUpdateByUser(req: Request, res: Response) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: "Invalid user ID" });
    if (!(await canAccessRequestedUser(req.user!, userId))) return sendAccessDenied(res);
    const updates = req.body;
    const consent = await updateConsent(userId, updates);
    if (!consent) return res.status(404).json({ error: "No existing consent found" });
    logConsentAction(userId, "update", `Consent updated`);
    res.json(consent);
  } catch (error) {
    console.error("Error updating consent:", error);
    res.status(500).json({ error: "Failed to update consent" });
  }
}

export async function consentRevokeByUser(req: Request, res: Response) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: "Invalid user ID" });
    if (!(await canAccessRequestedUser(req.user!, userId))) return sendAccessDenied(res);
    await revokeConsent(userId);
    logConsentAction(userId, "revoke", `Consent revoked`);
    res.status(204).send();
  } catch (error) {
    console.error("Error revoking consent:", error);
    res.status(500).json({ error: "Failed to revoke consent" });
  }
}

// === READ / STATUS ===

export function gatewayStatus(_req: Request, res: Response) {
  try {
    const status = getGatewayStatus();
    res.json(status);
  } catch (error) {
    console.error("Error getting gateway status:", error);
    res.status(500).json({ error: "Failed to get gateway status" });
  }
}

export function capabilities(_req: Request, res: Response) {
  res.json({
    pstnAvailable: isPSTNAvailable(),
    simAvailable: isLegacyTwilioBridgeEnabled(),
    c2cAvailable: true,
    faceToFaceAvailable: true,
    b2bAvailable: true,
  });
}

export async function activeCalls(req: Request, res: Response) {
  try {
    const user = req.user!;

    if (canViewAllCalls(user)) {
      const [legacyCalls, smartCalls] = await Promise.all([
        getActiveCalls(),
        svc.listSmartActiveCalls(),
      ]);

      let scopedLegacy = legacyCalls;
      if (user.role !== "super_admin") {
        const allowedLegacyCalls = [];
        for (const call of legacyCalls) {
          if (await canAccessLegacyCall(user, call)) {
            allowedLegacyCalls.push(call);
          }
        }
        scopedLegacy = allowedLegacyCalls;
      }

      const scopedSmart = smartCalls
        .filter((call) => canAccessSmartCall(user, call))
        .map((call) => ({
          ...serializeSmartCall(call),
          session: buildUnifiedSessionFromSmartCall(call),
        }));

      const normalizedLegacy = scopedLegacy.map((call) => ({
        ...call,
        session: buildUnifiedSessionFromLegacyCall(call as unknown as Record<string, unknown>),
      }));

      return res.json([...normalizedLegacy, ...scopedSmart]);
    }

    const [legacyCalls, smartCalls] = await Promise.all([
      getUserCalls(user.id),
      svc.listSmartCallsForUser(String(user.id)),
    ]);

    const activeLegacy = legacyCalls.filter((call) => isActiveStatus(call.status));
    const activeSmart = smartCalls
      .filter((call) => isActiveStatus(call.status))
      .map((call) => ({
        ...serializeSmartCall(call),
        session: buildUnifiedSessionFromSmartCall(call),
      }));

    res.json([
      ...activeLegacy.map((call) => ({
        ...call,
        session: buildUnifiedSessionFromLegacyCall(call as unknown as Record<string, unknown>),
      })),
      ...activeSmart,
    ]);
  } catch (error) {
    console.error("Error getting active calls:", error);
    res.status(500).json({ error: "Failed to get active calls" });
  }
}

// GET /api/calls/history?limit=N — recent calls for the currently logged-in user
/**
 * The signed-in user's calls, newest first. Recent calls come from Redis
 * (live state, ~24 h); older ones from the bridged_calls rows written when a
 * call ends, so history no longer disappears after a day. Each row says who
 * the other person is and whether the call was outgoing, incoming or missed
 * from this user's side, which the apps need to draw a call log.
 */
export async function callHistory(req: Request, res: Response) {
  try {
    const user = req.user!;
    const me = String(user.id);
    const limit = Math.min(Number(req.query.limit) || 20, 100);

    const smartCalls = await svc.listSmartCallsForUser(me);
    type Row = {
      callId: string; callType: string; status: string; joinMethod: string; callerId: string;
      calleeIdentifier: string; calleeUserId: string | null; callerLanguage: string | null; calleeLanguage: string | null;
      createdAt: string; connectedAt: string | null; endedAt: string | null; costInr: number; session?: unknown;
    };
    const rows: Row[] = smartCalls.map((c) => ({
      callId: c.callId,
      callType: c.callType,
      status: c.status,
      joinMethod: c.joinMethod,
      callerId: c.callerId,
      calleeIdentifier: c.calleeIdentifier,
      calleeUserId: c.calleeUserId ?? null,
      callerLanguage: c.callerLanguage ?? null,
      calleeLanguage: c.calleeLanguage ?? null,
      createdAt: c.createdAt,
      connectedAt: c.connectedAt ?? null,
      endedAt: c.endedAt ?? null,
      costInr: c.estimatedRateInrPerMin > 0 && c.connectedAt && c.endedAt
        ? Number(((c.estimatedRateInrPerMin / 60) * ((new Date(c.endedAt).getTime() - new Date(c.connectedAt).getTime()) / 1000)).toFixed(2))
        : 0,
      session: buildUnifiedSessionFromSmartCall(c),
    }));

    const seen = new Set(rows.map((r) => r.callId));
    const persisted = await db.select().from(bridgedCalls)
      .where(or(eq(bridgedCalls.callerUserId, user.id), eq(bridgedCalls.receiverUserId, user.id), eq(bridgedCalls.callerNumber, me)))
      .orderBy(desc(bridgedCalls.createdAt))
      .limit(limit)
      .catch(() => [] as Array<typeof bridgedCalls.$inferSelect>);
    for (const p of persisted) {
      if (!p.callSid || seen.has(p.callSid)) continue;
      const meta = (p.metadata || {}) as Record<string, unknown>;
      const outgoing = p.callerUserId === user.id || p.callerNumber === me;
      rows.push({
        callId: p.callSid,
        callType: (meta.callType as string) || "voice",
        status: p.status,
        joinMethod: (meta.joinMethod as string) || p.gatewayNumber,
        callerId: outgoing ? me : String(p.callerUserId ?? p.callerNumber),
        calleeIdentifier: p.receiverNumber,
        calleeUserId: p.receiverUserId != null ? String(p.receiverUserId) : null,
        callerLanguage: p.callerLanguage ?? null,
        calleeLanguage: p.receiverLanguage ?? null,
        createdAt: (p.startedAt ?? p.createdAt ?? new Date()).toISOString(),
        connectedAt: p.connectedAt ? p.connectedAt.toISOString() : null,
        endedAt: p.endedAt ? p.endedAt.toISOString() : null,
        costInr: Number(meta.totalCostInr ?? 0) || 0,
      });
    }
    rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const page = rows.slice(0, limit);

    const remoteIds = new Set<number>();
    for (const r of page) {
      const remote = r.callerId === me ? r.calleeUserId : r.callerId;
      const n = Number(remote);
      // Phone-number calls store the number here (e.g. 918125251546): that is
      // not a user id, and an out-of-range id used to fail the whole history.
      if (remote && Number.isInteger(n) && n > 0 && n <= 2_147_483_647) remoteIds.add(n);
    }
    const people = remoteIds.size
      ? await db.select({ id: users.id, username: users.username, displayName: users.displayName, phone: users.phone, avatarUrl: users.avatarUrl }).from(users).where(inArray(users.id, Array.from(remoteIds)))
      : [];
    const byId = new Map(people.map((p) => [String(p.id), p]));

    const calls = page.map((r) => {
      const outgoing = r.callerId === me;
      const remoteId = outgoing ? r.calleeUserId : r.callerId;
      const person = remoteId ? byId.get(String(remoteId)) : undefined;
      const answered = Boolean(r.connectedAt);
      const durationSeconds = r.connectedAt && r.endedAt
        ? Math.max(0, Math.round((new Date(r.endedAt).getTime() - new Date(r.connectedAt).getTime()) / 1000))
        : null;
      return {
        ...r,
        displayCategory: r.joinMethod === "app_to_pstn" ? "PSTN (Phone)" : r.joinMethod === "conference" ? "B2B (Conference)" : "C2C (App-to-App)",
        direction: outgoing ? "outgoing" : "incoming",
        outcome: answered ? "answered" : outgoing ? "not_answered" : "missed",
        remoteUserId: person ? person.id : null,
        remoteName: person?.displayName?.trim() || (person && person.username && person.username !== person.phone ? person.username : null),
        remotePhone: person?.phone ?? (outgoing ? r.calleeIdentifier : null),
        remoteAvatarUrl: person?.avatarUrl ?? null,
        durationSeconds,
      };
    });

    res.json({ calls });
  } catch (error) {
    logger.error("CallController", `callHistory failed: ${String(error)}`);
    res.status(500).json({ error: "Failed to get call history" });
  }
}

export async function userCalls(req: Request, res: Response) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: "Invalid user ID" });
    if (!(await canAccessRequestedUser(req.user!, userId))) return sendAccessDenied(res);

    const [legacyCalls, smartCalls] = await Promise.all([
      getUserCalls(userId),
      svc.listSmartCallsForUser(String(userId)),
    ]);

    res.json([
      ...legacyCalls.map((call) => ({
        ...call,
        session: buildUnifiedSessionFromLegacyCall(call as unknown as Record<string, unknown>),
      })),
      ...smartCalls.map((call) => ({
        ...serializeSmartCall(call),
        session: buildUnifiedSessionFromSmartCall(call),
      })),
    ]);
  } catch (error) {
    console.error("Error getting user calls:", error);
    res.status(500).json({ error: "Failed to get user calls" });
  }
}

/** The callee's phone is showing the incoming call. Only the callee may say so. */
export async function calleeRinging(req: Request, res: Response) {
  try {
    const rawCallId = req.params.callId;
    if (!svc.isSmartCallId(rawCallId)) return res.status(400).json({ error: "Invalid call ID" });
    const call = await svc.getSmartCall(rawCallId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (String(call.calleeUserId ?? "") !== String(req.user!.id)) return sendAccessDenied(res);
    const side = await svc.getCallSideInfo(rawCallId);
    if (!side.calleeRingingAt) await svc.setCallSideInfo(rawCallId, { calleeRingingAt: new Date().toISOString() });
    return res.json({ success: true });
  } catch (error) {
    logger.warn("Calls", `ringing ack failed: ${String(error)}`);
    return res.status(500).json({ error: "Failed" });
  }
}

export async function callById(req: Request, res: Response) {
  try {
    const user = req.user!;
    const rawCallId = req.params.callId;

    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);
      return res.json({
        ...(await withSideInfo(call)),
        session: buildUnifiedSessionFromSmartCall(call),
      });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });

    const call = await getCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(user, call))) return sendAccessDenied(res);
    res.json({
      ...call,
      session: buildUnifiedSessionFromLegacyCall(call as unknown as Record<string, unknown>),
    });
  } catch (error) {
    console.error("Error getting call:", error);
    res.status(500).json({ error: "Failed to get call" });
  }
}

export async function callDetails(req: Request, res: Response) {
  try {
    const user = req.user!;
    const rawCallId = req.params.callId;

    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(user, call)) return sendAccessDenied(res);
      return res.json({
        ...(await withSideInfo(call)),
        session: buildUnifiedSessionFromSmartCall(call),
      });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });

    const call = await getCallWithDetails(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(user, call))) return sendAccessDenied(res);
    res.json({
      ...call,
      session: buildUnifiedSessionFromLegacyCall(call as unknown as Record<string, unknown>),
    });
  } catch (error) {
    console.error("Error getting call details:", error);
    res.status(500).json({ error: "Failed to get call details" });
  }
}

export function iceServers(_req: Request, res: Response) {
  try {
    const servers = getIceServers();
    res.json({ iceServers: servers });
  } catch (error) {
    console.error("Error getting ICE servers:", error);
    res.status(500).json({ error: "Failed to get ICE servers" });
  }
}

export function signalingInfo(_req: Request, res: Response) {
  try {
    const status = getGatewayStatus();
    res.json({
      signalingUrl: null,
      legacySignalingUrl: process.env.ENABLE_LEGACY_SIGNALING_WS === "true" ? `ws://localhost:${status.signalingPort}` : null,
      infrastructure: status.infrastructure,
      connectedClients: status.connectedClients,
      activeCalls: status.activeCalls,
      authoritativeTransport: "livekit",
      legacySignalingEnabled: process.env.ENABLE_LEGACY_SIGNALING_WS === "true",
    });
  } catch (error) {
    console.error("Error getting signaling info:", error);
    res.status(500).json({ error: "Failed to get signaling info" });
  }
}

// === PARTICIPANTS ===

const addParticipantSchema = z.object({
  phoneNumber: z.string().min(10),
  userId: z.number().optional(),
  role: z.string().optional(),
  language: z.string().optional(),
});

export async function participantAdd(req: Request, res: Response) {
  try {
    const rawCallId = req.params.callId;
    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(req.user!, call)) return sendAccessDenied(res);
      return res.status(400).json({ error: "Participant management is not supported for smart WebRTC sessions" });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });
    const validation = addParticipantSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: "Invalid request", details: validation.error.issues });
    }

    const call = await getCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(req.user!, call))) return sendAccessDenied(res);

    const { phoneNumber, ...options } = validation.data;
    const participant = await addParticipant(callId, phoneNumber, options);
    res.status(201).json(participant);
  } catch (error) {
    console.error("Error adding participant:", error);
    res.status(500).json({ error: "Failed to add participant" });
  }
}

export async function participantRemove(req: Request, res: Response) {
  try {
    const rawCallId = req.params.callId;
    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(req.user!, call)) return sendAccessDenied(res);
      return res.status(400).json({ error: "Participant management is not supported for smart WebRTC sessions" });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });
    const call = await getCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(req.user!, call))) return sendAccessDenied(res);

    const participantId = parseInt(req.params.participantId);
    if (isNaN(participantId)) return res.status(400).json({ error: "Invalid participant ID" });
    await removeParticipant(participantId);
    res.status(204).send();
  } catch (error) {
    console.error("Error removing participant:", error);
    res.status(500).json({ error: "Failed to remove participant" });
  }
}

export async function participantMute(req: Request, res: Response) {
  try {
    const rawCallId = req.params.callId;
    if (svc.isSmartCallId(rawCallId)) {
      const call = await svc.getSmartCall(rawCallId);
      if (!call) return res.status(404).json({ error: "Call not found" });
      if (!canAccessSmartCall(req.user!, call)) return sendAccessDenied(res);
      return res.status(400).json({ error: "Participant management is not supported for smart WebRTC sessions" });
    }

    const callId = parseNumericCallId(rawCallId);
    if (callId === null) return res.status(400).json({ error: "Invalid call ID" });
    const call = await getCall(callId);
    if (!call) return res.status(404).json({ error: "Call not found" });
    if (!(await canAccessLegacyCall(req.user!, call))) return sendAccessDenied(res);

    const participantId = parseInt(req.params.participantId);
    if (isNaN(participantId)) return res.status(400).json({ error: "Invalid participant ID" });
    const { muted } = req.body;
    if (typeof muted !== "boolean") return res.status(400).json({ error: "muted must be a boolean" });
    await muteParticipant(participantId, muted);
    res.status(204).send();
  } catch (error) {
    console.error("Error muting participant:", error);
    res.status(500).json({ error: "Failed to mute participant" });
  }
}

// === NATIVE TELEPHONY & DISPOSITION ===

export async function nativeBridge(req: Request, res: Response) {
  try {
    const event = req.body as NativeTelephonyEvent;
    if (!event.type || !event.callId) {
      return res.status(400).json({ error: "Invalid event payload" });
    }
    const result = await handleNativeTelephonyEvent(event);
    if (result.success) {
      res.json(result);
    } else {
      res.status(400).json({ error: result.error });
    }
  } catch (error) {
    console.error("Error handling native telephony event:", error);
    res.status(500).json({ error: "Failed to handle telephony event" });
  }
}

export async function disposition(req: Request, res: Response) {
  try {
    const { callId, disposition, notes } = req.body;
    if (!disposition) return res.status(400).json({ error: "Disposition is required" });

    if (callId) {
      if (typeof callId === "string" && svc.isSmartCallId(callId)) {
        const smartCall = await svc.getSmartCall(callId);
        if (!smartCall) return res.status(404).json({ error: "Call not found" });
        if (!canAccessSmartCall(req.user!, smartCall)) return sendAccessDenied(res);
      } else {
        const numericCallId = parseNumericCallId(String(callId));
        if (numericCallId === null) return res.status(400).json({ error: "Invalid call ID" });
        const call = await getCall(numericCallId);
        if (!call) return res.status(404).json({ error: "Call not found" });
        if (!(await canAccessLegacyCall(req.user!, call))) return sendAccessDenied(res);
      }
    }

    await svc.recordDisposition({
      userId: req.user?.id ?? null,
      callId,
      disposition,
      notes,
      ipAddress: req.ip || "unknown",
    });
    res.json({ success: true, disposition });
  } catch (error) {
    console.error("Failed to save disposition:", error);
    res.status(500).json({ error: "Failed to save disposition" });
  }
}

// === DEVICES ===

const deviceRegistrationSchema = z.object({
  deviceId: z.string().min(1, "deviceId is required"),
  platform: z.enum(["android", "ios", "web"], { errorMap: () => ({ message: "platform must be android, ios, or web" }) }),
  pushToken: z.string().optional().nullable(),
  voipToken: z.string().optional().nullable(),
  deviceName: z.string().optional().nullable(),
  appVersion: z.string().optional().nullable(),
  osVersion: z.string().optional().nullable(),
  capabilities: z.record(z.unknown()).optional().default({}),
});

const deviceTokenUpdateSchema = z.object({
  pushToken: z.string().optional().nullable(),
  voipToken: z.string().optional().nullable(),
});

export async function deviceRegister(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    const validation = deviceRegistrationSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: "Invalid request", details: validation.error.issues });
    }
    const device = await svc.upsertDevice({ userId, ...validation.data });
    res.status(201).json({ success: true, device });
  } catch (error) {
    console.error("Error registering device:", error);
    res.status(500).json({ error: "Failed to register device" });
  }
}

export async function deviceList(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    const devices = await svc.listDevicesForUser(userId);
    res.json({ devices });
  } catch (error) {
    console.error("Error fetching devices:", error);
    res.status(500).json({ error: "Failed to fetch devices" });
  }
}

export async function deviceUnregister(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    await svc.deactivateDevice(userId, req.params.deviceId);
    res.json({ success: true, message: "Device unregistered" });
  } catch (error) {
    console.error("Error unregistering device:", error);
    res.status(500).json({ error: "Failed to unregister device" });
  }
}

export async function deviceUpdateToken(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    const validation = deviceTokenUpdateSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: "Invalid request", details: validation.error.issues });
    }
    await svc.updateDeviceToken(userId, req.params.deviceId, validation.data);
    res.json({ success: true, message: "Token updated" });
  } catch (error) {
    console.error("Error updating device token:", error);
    res.status(500).json({ error: "Failed to update token" });
  }
}

export async function consentAudioPolicy(req: Request, res: Response) {
  try {
    const userId = parseInt(req.params.userId);
    if (isNaN(userId)) return res.status(400).json({ error: "Invalid user ID" });
    if (!(await canAccessRequestedUser(req.user!, userId))) return sendAccessDenied(res);
    const policy = await getAudioPolicy(userId);
    res.json(policy);
  } catch (error) {
    console.error("Error getting audio policy:", error);
    res.status(500).json({ error: "Failed to get audio policy" });
  }
}

// === TRANSLATION / VOICE / MISC-STATUS ===

const VALID_VOICE_IDS = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"] as const;
type VoiceId = typeof VALID_VOICE_IDS[number];

const EMOTION_SPEED_MAP: Record<string, number> = {
  happy: 1.05,
  excited: 1.1,
  calm: 0.95,
  sad: 0.88,
  angry: 1.08,
  stressed: 1.02,
  neutral: 1.0,
};

const EMOTION_VOICE_MAP: Record<string, { voice: string; speed: number }> = {
  happy: { voice: "nova", speed: 1.05 },
  excited: { voice: "nova", speed: 1.1 },
  calm: { voice: "shimmer", speed: 0.95 },
  sad: { voice: "onyx", speed: 0.88 },
  angry: { voice: "echo", speed: 1.08 },
  stressed: { voice: "fable", speed: 1.02 },
  neutral: { voice: "alloy", speed: 1.0 },
};

const MALE_VOICES: VoiceId[] = ["echo", "onyx", "fable"];
const FEMALE_VOICES: VoiceId[] = ["nova", "shimmer", "alloy"];

function createWavHeader(dataSize: number, sampleRate: number, bitsPerSample: number, channels: number): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return header;
}

function analyzeAudioPitch(audioBuffer: Buffer): { estimatedGender: "male" | "female"; fundamentalFrequency: number; confidence: number } {
  const samples: number[] = [];
  const headerOffset = 44;
  for (let i = headerOffset; i < audioBuffer.length - 1; i += 2) {
    if (i + 1 < audioBuffer.length) {
      samples.push(audioBuffer.readInt16LE(i));
    }
  }

  if (samples.length < 1600) {
    return { estimatedGender: "male", fundamentalFrequency: 120, confidence: 0.3 };
  }

  const sampleRate = 16000;
  const minPeriod = Math.floor(sampleRate / 400);
  const maxPeriod = Math.floor(sampleRate / 60);
  const frameSize = Math.min(4096, samples.length);
  const frame = samples.slice(0, frameSize);

  let bestCorrelation = -1;
  let bestPeriod = minPeriod;

  for (let period = minPeriod; period <= Math.min(maxPeriod, frameSize / 2); period++) {
    let correlation = 0;
    let energy1 = 0;
    let energy2 = 0;
    const len = Math.min(frameSize - period, 2048);

    for (let i = 0; i < len; i++) {
      correlation += frame[i] * frame[i + period];
      energy1 += frame[i] * frame[i];
      energy2 += frame[i + period] * frame[i + period];
    }

    const normalizer = Math.sqrt(energy1 * energy2);
    if (normalizer > 0) {
      correlation /= normalizer;
    }

    if (correlation > bestCorrelation) {
      bestCorrelation = correlation;
      bestPeriod = period;
    }
  }

  const fundamentalFrequency = sampleRate / bestPeriod;
  const confidence = Math.max(0, Math.min(1, bestCorrelation));

  const estimatedGender: "male" | "female" = fundamentalFrequency < 180 ? "male" : "female";

  return { estimatedGender, fundamentalFrequency, confidence };
}

function selectVoiceForGender(gender: "male" | "female"): VoiceId {
  if (gender === "male") {
    return MALE_VOICES[Math.floor(Math.random() * MALE_VOICES.length)];
  }
  return FEMALE_VOICES[Math.floor(Math.random() * FEMALE_VOICES.length)];
}

export async function detectVoice(req: Request, res: Response) {
  try {
    const { audio } = req.body;

    if (!audio) {
      return res.status(400).json({ error: "Missing required field: audio (base64 encoded)" });
    }

    const audioBuffer = Buffer.from(audio, "base64");
    const wavHeader = createWavHeader(audioBuffer.length, 16000, 16, 1);
    const wavBuffer = Buffer.concat([wavHeader, audioBuffer]);

    const pitchAnalysis = analyzeAudioPitch(wavBuffer);
    const suggestedVoiceId = selectVoiceForGender(pitchAnalysis.estimatedGender);

    res.json({
      suggestedVoiceId,
      estimatedGender: pitchAnalysis.estimatedGender,
      fundamentalFrequency: Math.round(pitchAnalysis.fundamentalFrequency),
      confidence: Math.round(pitchAnalysis.confidence * 100) / 100,
      maleVoices: MALE_VOICES,
      femaleVoices: FEMALE_VOICES,
    });
  } catch (error) {
    console.error("Voice detection error:", error);
    res.status(500).json({ error: "Voice detection failed" });
  }
}

export async function translate(req: Request, res: Response) {
  try {
    const { audio, sourceLanguage, targetLanguage, detectEmotion, includeAudio = true, voiceId } = req.body;

    if (!audio || !sourceLanguage || !targetLanguage) {
      res.status(400).json({ error: "Missing required fields: audio, sourceLanguage, targetLanguage" });
      return;
    }
    // Spoken call translation: text-only languages are refused (server/call-language.ts).
    const notVoiceReady = firstNonVoiceLanguage(sourceLanguage, targetLanguage);
    if (notVoiceReady) {
      res.status(409).json(callLanguageRequiredBody(notVoiceReady));
      return;
    }

    const pipelineStart = Date.now();

    const audioBuffer = Buffer.from(audio, "base64");
    const wavHeader = createWavHeader(audioBuffer.length, 16000, 16, 1);
    const wavBuffer = Buffer.concat([wavHeader, audioBuffer]);

    const preferLocal = process.env.PREFER_LOCAL_AI === "true";
    if (preferLocal) {
      try {
        const { isLocalAIAvailable, localTranslateSpeech } = await import("../../local-ai-service");
        const availability = await isLocalAIAvailable();

        if (availability.whisper && availability.translation) {
          const result = await localTranslateSpeech(
            wavBuffer,
            sourceLanguage,
            targetLanguage,
            detectEmotion
          );

          let audioBase64: string | null = null;
          let usedVoice: string = "alloy";
          if (includeAudio && result.translatedText) {
            try {
              const validVoiceId = voiceId && VALID_VOICE_IDS.includes(voiceId) ? voiceId as VoiceId : null;
              if (validVoiceId) {
                usedVoice = validVoiceId;
              } else {
                const voiceConfig = EMOTION_VOICE_MAP[result.emotion || "neutral"] || EMOTION_VOICE_MAP.neutral;
                usedVoice = voiceConfig.voice;
              }
              const { textToSpeech } = await import("../../ai_integrations/audio/client");
              const ttsBuffer = await textToSpeech(result.translatedText, usedVoice as any, "mp3", targetLanguage);
              audioBase64 = ttsBuffer.toString("base64");
            } catch (ttsErr) {
              console.warn("[Translation] TTS failed for local result:", ttsErr);
            }
          }

          res.json({
            originalText: result.originalText,
            translatedText: result.translatedText,
            emotion: result.emotion || null,
            audioBase64,
            voiceId: usedVoice,
            sourceLanguage,
            targetLanguage,
            latencyMs: Date.now() - pipelineStart,
            provider: "local",
          });
          return;
        }
      } catch (localError) {
        console.warn("[Translation] Local AI unavailable, falling back to OpenAI");
      }
    }

    const { speechToText, textToSpeech, openai } = await import("../../ai_integrations/audio/client");
    let transcribedText = "";
    try {
      transcribedText = await speechToText(wavBuffer, "wav", sourceLanguage);
    } catch (sttError: any) {
      console.warn("[Translation] STT failed (possibly bad audio):", sttError?.message || sttError);
      res.json({ originalText: "", translatedText: "", emotion: null, audioBase64: null });
      return;
    }

    if (!transcribedText || transcribedText.trim().length === 0) {
      res.json({ originalText: "", translatedText: "", emotion: null, audioBase64: null });
      return;
    }

    let translatedText = transcribedText;
    try {
      const { getCachedTranslation, setCachedTranslation } = await import("../../ultra-pipeline");
      const cached = getCachedTranslation(transcribedText, sourceLanguage, targetLanguage);
      if (cached) {
        translatedText = cached;
      } else {
        try {
          const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [
              { role: "system", content: "You are a fast translator. Output only the translation, nothing else." },
              { role: "user", content: `Translate from ${sourceLanguage} to ${targetLanguage}:\n\n${transcribedText}` }
            ],
            max_tokens: 300,
            temperature: 0.3,
          });
          translatedText = response.choices[0]?.message?.content?.trim() || transcribedText;
          if (translatedText && translatedText !== transcribedText) {
            setCachedTranslation(transcribedText, sourceLanguage, targetLanguage, translatedText);
          }
        } catch {
          try {
            const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(transcribedText)}&langpair=${sourceLanguage}|${targetLanguage}`;
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 2000);
            const resp = await fetch(url, { signal: ctrl.signal });
            clearTimeout(t);
            if (resp.ok) {
              const data = (await resp.json()) as any;
              if (data.responseStatus === 200 && data.responseData?.translatedText) {
                translatedText = data.responseData.translatedText;
              }
            }
          } catch { /* keep original text */ }
        }
      }
    } catch {
      translatedText = transcribedText;
    }

    let emotion: string | null = null;
    if (detectEmotion) {
      const text = transcribedText.toLowerCase();
      if (/\b(happy|glad|great|wonderful|love|yay|haha|😊|😄)\b/i.test(text)) emotion = "happy";
      else if (/\b(sad|sorry|miss|cry|😢|😞)\b/i.test(text)) emotion = "sad";
      else if (/\b(angry|mad|furious|hate|damn|😡)\b/i.test(text)) emotion = "angry";
      else if (/\b(excited|amazing|wow|awesome|incredible|🎉)\b/i.test(text)) emotion = "excited";
      else if (/\b(calm|peaceful|relax|gentle)\b/i.test(text)) emotion = "calm";
      else if (/\b(stressed|anxious|worried|nervous)\b/i.test(text)) emotion = "stressed";
      else emotion = "neutral";
    }

    let audioBase64: string | null = null;
    let usedVoiceId: string = "alloy";
    if (includeAudio && translatedText && translatedText.trim().length > 0) {
      try {
        const validVoiceId = voiceId && VALID_VOICE_IDS.includes(voiceId) ? voiceId as VoiceId : null;

        if (validVoiceId) {
          usedVoiceId = validVoiceId;
        } else {
          const voiceConfig = EMOTION_VOICE_MAP[emotion || "neutral"] || EMOTION_VOICE_MAP.neutral;
          usedVoiceId = voiceConfig.voice;
        }

        let emotionModulatedText = translatedText.trim();
        const emotionSpeed = EMOTION_SPEED_MAP[emotion || "neutral"] || 1.0;
        if (emotion && emotion !== "neutral") {
          const intensity = emotionSpeed;
          if (emotion === "sad" && intensity < 1.0) {
            emotionModulatedText = emotionModulatedText.replace(/\./g, "...");
          } else if (emotion === "angry" && intensity > 1.0) {
            emotionModulatedText = emotionModulatedText.replace(/\./g, "!");
          }
        }

        const ttsBuffer = await textToSpeech(
          emotionModulatedText,
          usedVoiceId as any,
          "mp3",
          targetLanguage
        );
        audioBase64 = ttsBuffer.toString("base64");
      } catch (ttsError) {
        console.warn("[Translation] Voice identity TTS failed:", ttsError);
      }
    }

    res.json({
      originalText: transcribedText,
      translatedText: translatedText.trim(),
      emotion,
      audioBase64,
      voiceId: usedVoiceId,
      sourceLanguage,
      targetLanguage,
      latencyMs: Date.now() - pipelineStart,
      provider: "openai",
    });
  } catch (error) {
    console.error("Call translation error:", error);
    res.status(500).json({ error: "Translation failed" });
  }
}

export async function localAiStatus(_req: Request, res: Response) {
  try {
    const { isLocalAIAvailable, DOCKER_COMPOSE_CONFIG, ENV_VARS_TEMPLATE } = await import("../../local-ai-service");
    const availability = await isLocalAIAvailable();

    res.json({
      available: availability.whisper && availability.translation,
      services: availability,
      preferLocal: process.env.PREFER_LOCAL_AI === "true",
      expectedLatency: availability.whisper && availability.translation ? "<300ms" : "500-1500ms",
      setupGuide: {
        dockerCompose: DOCKER_COMPOSE_CONFIG,
        envVars: ENV_VARS_TEMPLATE,
      },
    });
  } catch (error) {
    res.json({
      available: false,
      services: { whisper: false, translation: false, emotion: false },
      preferLocal: false,
      expectedLatency: "500-1500ms",
      error: "Local AI services not configured",
    });
  }
}

export async function ultraLowLatencyStatus(_req: Request, res: Response) {
  try {
    const { isUltraLowLatencyAvailable, ULTRA_LOW_LATENCY_DOCKER_CONFIG, ULTRA_LOW_LATENCY_ENV_TEMPLATE } =
      await import("../../ultra-low-latency-service");
    const availability = await isUltraLowLatencyAvailable();

    res.json({
      available: availability.streamingSTT && availability.streamingTranslation && availability.streamingTTS,
      services: {
        streamingSTT: availability.streamingSTT,
        streamingTranslation: availability.streamingTranslation,
        streamingTTS: availability.streamingTTS,
      },
      enabled: process.env.ULTRA_LOW_LATENCY === "true",
      expectedLatencyMs: availability.expectedLatencyMs,
      target: "<100ms",
      setupGuide: {
        dockerCompose: ULTRA_LOW_LATENCY_DOCKER_CONFIG,
        envVars: ULTRA_LOW_LATENCY_ENV_TEMPLATE,
      },
    });
  } catch (error) {
    res.json({
      available: false,
      services: { streamingSTT: false, streamingTranslation: false, streamingTTS: false },
      enabled: false,
      expectedLatencyMs: 1500,
      error: "Ultra-low latency services not configured",
    });
  }
}

export async function voiceCloningStatus(_req: Request, res: Response) {
  try {
    const { isVoiceCloningAvailable, VOICE_CLONING_DOCKER_CONFIG, VOICE_CLONING_ENV_TEMPLATE } =
      await import("../../voice-cloning-service");
    const availability = await isVoiceCloningAvailable();

    res.json({
      available: availability.rvc || availability.xtts,
      services: availability,
      enabled: process.env.ENABLE_VOICE_CLONING === "true",
      features: {
        voicePreservation: availability.rvc || availability.xtts,
        prosodyExtraction: availability.prosody,
        emotionPreservation: availability.prosody,
      },
      setupGuide: {
        dockerCompose: VOICE_CLONING_DOCKER_CONFIG,
        envVars: VOICE_CLONING_ENV_TEMPLATE,
      },
    });
  } catch (error) {
    res.json({
      available: false,
      services: { rvc: false, xtts: false, prosody: false },
      enabled: false,
      error: "Voice cloning services not configured",
    });
  }
}

export async function translateNatural(req: Request, res: Response) {
  try {
    const { audio, sourceLanguage, targetLanguage, voiceProfileId } = req.body;

    if (!audio || !sourceLanguage || !targetLanguage) {
      res.status(400).json({ error: "Missing required fields" });
      return;
    }
    const notVoiceReady = firstNonVoiceLanguage(sourceLanguage, targetLanguage);
    if (notVoiceReady) {
      res.status(409).json(callLanguageRequiredBody(notVoiceReady));
      return;
    }

    const audioBuffer = Buffer.from(audio, "base64");
    const wavHeader = createWavHeader(audioBuffer.length, 16000, 16, 1);
    const wavBuffer = Buffer.concat([wavHeader, audioBuffer]);

    const { speechToText, textToSpeech: ttsFunc, openai } = await import("../../ai_integrations/audio/client");
    let transcribedText = "";
    try {
      transcribedText = await speechToText(wavBuffer, "wav", sourceLanguage);
    } catch (sttError: any) {
      console.warn("[Translation-Natural] STT failed:", sttError?.message || sttError);
      res.json({ originalText: "", translatedText: "", audioBase64: null });
      return;
    }

    if (!transcribedText || transcribedText.trim().length === 0) {
      res.json({ originalText: "", translatedText: "", audioBase64: null });
      return;
    }

    let translatedText = "";

    try {
      const { isAzureTranslatorAvailable, azureTranslate } = await import("../../azure-service");
      if (isAzureTranslatorAvailable()) {
        const result = await azureTranslate(transcribedText, sourceLanguage, targetLanguage);
        if (result && result !== transcribedText) translatedText = result;
      }
    } catch {
      // Azure not available
    }

    if (!translatedText) {
      try {
        const translationResponse = await openai.chat.completions.create({
          model: "gpt-4o-mini",
          messages: [
            {
              role: "system",
              content: `Translate the following text from ${sourceLanguage} to ${targetLanguage}.
              Preserve the emotional tone and speaking style.
              Return only the translated text, nothing else.`,
            },
            { role: "user", content: transcribedText },
          ],
          temperature: 0.3,
        });
        translatedText = translationResponse.choices[0]?.message?.content?.trim() || "";
      } catch {
        console.warn("[Translation-Natural] OpenAI failed, using free fallback");
        try {
          const { translateText: freeTranslate } = await import("../../elevenlabs-service");
          translatedText = await freeTranslate(transcribedText, sourceLanguage, targetLanguage);
        } catch {
          translatedText = transcribedText;
        }
      }
    }

    let audioBase64: string | null = null;
    let provider = "none";

    if (process.env.ENABLE_VOICE_CLONING === "true" && voiceProfileId) {
      try {
        const { translateWithVoicePreservation } = await import("../../voice-cloning-service");
        const { storage } = await import("../../storage");

        const numericProfileId = Number(voiceProfileId);
        const voiceProfile = Number.isFinite(numericProfileId)
          ? await storage.getVoiceProfile(numericProfileId)
          : undefined;

        // A profile is only usable in a real call once training succeeded,
        // an admin has moderated it, the owner hasn't disabled it, and it
        // belongs to the requesting user (voiceProfile.userId check prevents
        // one user's call from using another user's cloned voice by guessing
        // an id).
        const usable = voiceProfile
          && voiceProfile.trainingStatus === "ready"
          && voiceProfile.moderationStatus === "approved"
          && voiceProfile.isEnabled
          && voiceProfile.userId === req.user!.id;

        if (usable) {
          const result = await translateWithVoicePreservation(
            wavBuffer,
            translatedText,
            voiceProfile.voiceId,
            voiceProfile.voiceId,
          );

          audioBase64 = result.audioBuffer.toString("base64");
          provider = result.provider;
        }
      } catch (vcError) {
        console.warn("[Translation] Voice cloning unavailable:", vcError);
      }
    }

    if (!audioBase64) {
      try {
        const { textToSpeech } = await import("../../ai_integrations/audio/client");
        const ttsBuffer = await textToSpeech(translatedText, "nova", "mp3", targetLanguage);
        audioBase64 = ttsBuffer.toString("base64");
        provider = "openai-tts";
      } catch (ttsError) {
        console.warn("[Translation] TTS failed:", ttsError);
      }
    }

    res.json({
      originalText: transcribedText,
      translatedText,
      audioBase64,
      provider,
      sourceLanguage,
      targetLanguage,
    });
  } catch (error) {
    console.error("Natural translation error:", error);
    res.status(500).json({ error: "Translation failed" });
  }
}

// === AUDIO / STREAMING PIPELINE ===

export async function audio(req: Request, res: Response) {
  try {
    const callId = parseInt(req.params.callId);
    if (isNaN(callId)) {
      return res.status(400).json({ error: "Invalid call ID" });
    }

    const direction = req.query.direction as "caller" | "receiver";
    if (!direction || !["caller", "receiver"].includes(direction)) {
      return res.status(400).json({ error: "Invalid direction. Must be 'caller' or 'receiver'" });
    }

    const audioData = req.body as Buffer;
    if (!audioData || audioData.length === 0) {
      return res.status(400).json({ error: "No audio data provided" });
    }

    const result = await processAudioChunk(callId, audioData, direction);

    if (result.error) {
      return res.status(400).json({ error: result.error });
    }

    if (result.translatedAudio) {
      res.set("Content-Type", "audio/wav");
      res.send(result.translatedAudio);
    } else {
      res.status(204).send();
    }
  } catch (error) {
    console.error("Error processing audio:", error);
    res.status(500).json({ error: "Failed to process audio" });
  }
}

export async function stream(req: Request, res: Response) {
  try {
    const callId = parseInt(req.params.callId);
    if (isNaN(callId)) {
      return res.status(400).json({ error: "Invalid call ID" });
    }

    const direction = req.query.direction as "caller" | "receiver";
    const sequence = parseInt(req.query.sequence as string) || 0;

    if (!direction || !["caller", "receiver"].includes(direction)) {
      return res.status(400).json({ error: "Invalid direction" });
    }

    const consentInfo = hasCallConsent(callId);
    if (!consentInfo.verified) {
      const userId = direction === "caller" ? consentInfo.callerUserId : consentInfo.receiverUserId;
      if (userId) {
        const hasConsent = await hasValidConsent(userId);
        if (!hasConsent) {
          return res.status(403).json({
            error: "Consent required",
            message: "User must provide consent before audio processing"
          });
        }
        verifyCallConsent(callId);
      }
    }

    const audioData = req.body as Buffer;
    if (!audioData || audioData.length === 0) {
      return res.status(400).json({ error: "No audio data" });
    }

    const result = await processStreamingAudio(callId, audioData, direction, sequence);

    if (result.error) {
      return res.status(400).json({ error: result.error });
    }

    if (result.outputAudio) {
      res.set("Content-Type", "audio/wav");
      if (result.translation) {
        res.set("X-Translation-Latency", String(result.translation.latencyMs));
        res.set("X-Emotion-Detected", result.translation.emotion.emotion);
        if (result.translation.latencyMs > 500) {
          res.set("X-Latency-Warning", "true");
        }
      }
      res.send(result.outputAudio);
    } else {
      res.status(204).send();
    }
  } catch (error) {
    console.error("Error in streaming audio:", error);
    res.status(500).json({ error: "Streaming error" });
  }
}

export async function callHealth(req: Request, res: Response) {
  try {
    const callId = parseInt(req.params.callId);
    if (isNaN(callId)) {
      return res.status(400).json({ error: "Invalid call ID" });
    }

    const health = getCallHealth(callId);
    if (!health) {
      return res.status(404).json({ error: "Call not found" });
    }

    res.json(health);
  } catch (error) {
    console.error("Error getting call health:", error);
    res.status(500).json({ error: "Failed to get call health" });
  }
}

export async function interrupt(req: Request, res: Response) {
  try {
    const callId = parseInt(req.params.callId);
    if (isNaN(callId)) {
      return res.status(400).json({ error: "Invalid call ID" });
    }

    handleConnectionInterrupt(callId);
    res.status(204).send();
  } catch (error) {
    console.error("Error handling interrupt:", error);
    res.status(500).json({ error: "Failed to handle interrupt" });
  }
}

export async function resume(req: Request, res: Response) {
  try {
    const callId = parseInt(req.params.callId);
    if (isNaN(callId)) {
      return res.status(400).json({ error: "Invalid call ID" });
    }

    const success = handleConnectionResume(callId);
    if (!success) {
      return res.status(404).json({ error: "Call not found or ended" });
    }

    res.status(204).send();
  } catch (error) {
    console.error("Error resuming connection:", error);
    res.status(500).json({ error: "Failed to resume connection" });
  }
}

// === ADMIN METRICS ===

export function callMetrics(_req: Request, res: Response) {
  const pipeline = getMetricsSnapshot();
  const voice = getVoiceMetricsSnapshot();
  res.json({
    ...pipeline,
    pipeline,
    voice,
  });
}

// === CALL TRANSFER ===

const transferSchema = z.object({
  targetIdentifier: z.string().min(1),  // phone, userId, or email of transfer target
  mode: z.enum(["blind", "attended"]).default("blind"),
  reason: z.string().optional(),
});

export async function transferCall(req: Request, res: Response) {
  try {
    const callId = req.params.id;
    const user = req.user!;
    const parsed = transferSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: zodMessage(parsed.error) });
    }

    const { targetIdentifier, mode, reason } = parsed.data;

    // Only the caller or a company admin may transfer
    const record = await svc.getSmartCall(callId);
    if (!record) return res.status(404).json({ error: "Call not found" });

    const userId = String(user.id);
    const isParticipant = record.callerId === userId || record.calleeUserId === userId;
    const isAdmin = (user as any).role === "super_admin"
      || (user as any).role === "company_admin"
      || (user as any).role === "org_admin";
    if (!isParticipant && !isAdmin) {
      return res.status(403).json({ error: "Not a participant in this call" });
    }

    if (!(await svc.isActiveSmartCall(callId))) {
      return res.status(409).json({ error: "Call is not active" });
    }

    // Resolve target
    const { resolveCalleeForTransfer } = await import("./smart-router");
    const target = await resolveCalleeForTransfer(targetIdentifier);

    if (!target.userId && !target.phoneNumber) {
      return res.status(404).json({ error: "Transfer target not found" });
    }

    if (mode === "blind") {
      if (target.userId) {
        // Ring the transfer target as a new incoming call on the same room
        const newCallResult = await svc.initiateCall({
          callerId: record.callerId,
          callerNumber: record.callerNumber ?? "",
          callerDisplayName: `Transfer from call ${callId}`,
          calleeIdentifier: target.userId,
          callType: record.callType,
          transportPreference: "app_to_app",
          sessionIdOverride: `call_xfer_${callId}`,
        });

        await svc.updateSmartCallStatus(callId, "ended" as any, {
          transferredTo: target.userId,
          transferMode: mode,
          transferReason: reason,
        });

        logger.info("CallController", "Blind transfer initiated", {
          callId,
          from: userId,
          to: targetIdentifier,
          newCallId: newCallResult.callId,
        });

        return res.json({
          success: true,
          originalCallId: callId,
          newCallId: newCallResult.callId,
          mode,
          target: { userId: target.userId },
        });
      }

      return res.status(400).json({ error: "Blind transfer to PSTN not yet supported" });
    }

    // Attended transfer — add target as participant, caller bridges intro
    return res.json({
      success: true,
      callId,
      mode,
      message: "Attended transfer: connect target using /api/calls/:id/participants",
      target: { userId: target.userId, phoneNumber: target.phoneNumber },
    });
  } catch (error) {
    logger.error("CallController", `Transfer failed: ${String(error)}`);
    res.status(500).json({ error: "Transfer failed" });
  }
}
