/**
 * Calls service — orchestrates call initiation, conference, hang-up, and the
 * in-memory incoming-call queue. Wraps smart-call-router (the unified routing
 * engine) so controllers never touch low-level LiveKit/MSG91 concerns.
 *
 * NOTE: smart-call-router.ts itself is kept at server/smart-call-router.ts
 * until call-streaming + call-gateway also migrate (Phase 2). It is imported
 * through this service as the single integration point.
 */

import { EventEmitter } from "node:events";
import {
  initiateCall as routerInitiateCall,
  initiateConference as routerInitiateConference,
  activatePstnFallback as routerActivatePstnFallback,
  endCall as routerEndCall,
  getSmartCall as routerGetSmartCall,
  listSmartActiveCalls as routerListSmartActiveCalls,
  listSmartCallsForUser as routerListSmartCallsForUser,
  updateSmartCallStatus as routerUpdateSmartCallStatus,
  isSmartCallId as routerIsSmartCallId,
  isActiveSmartCall as routerIsActiveSmartCall,
  resolveCalleeForTransfer as routerResolveCalleeForTransfer,
  setCallHold as routerSetCallHold,
  readSmartCallForRing,
  getCallSideInfo as routerGetCallSideInfo,
  smartCallEvents,
  type CallInitiateRequest,
  type CallInitiateResponse,
  type SmartCallRecord,
} from "./smart-router";
import { getClientConfig, issueAccessToken } from "../../livekit-service";
import { storage } from "../../storage";
import { db } from "../../db";
import { getRedisClient } from "../../redis";
import { logger } from "../../observability";
import { publishIncomingCallCancel, publishIncomingCallEvent } from "../messaging/realtime";
import { SMART_CALL_STATE, isTerminalSmartCallState, normalizeSmartCallState } from "./lifecycle";
import { registeredDevices, auditLogs, users } from "@shared/schema";
import { eq, and, or, sql } from "drizzle-orm";
import type { StrictBillingPlanConfig } from "../../billing-config";
import type { ListenerTranslationMode } from "../../translation/translation-service";
import { languageForOtherParty } from "../../call-language";

// SSE notification bus — emits "incoming:<userId>" when a call arrives
export const incomingCallBus = new EventEmitter();
incomingCallBus.setMaxListeners(512);

const INCOMING_TTL_MS = 45_000;
const INCOMING_QUEUE_TTL_SECONDS = Math.max(60, Math.ceil((INCOMING_TTL_MS * 2) / 1000));
const INCOMING_QUEUE_KEY_PREFIX = "incoming_call_queue:";

interface IncomingCallEntry {
  callId: string;
  callerId: string;
  callerName?: string;
  callType: "voice" | "video";
  livekitUrl: string;
  livekitToken: string;
  expiresAt: number;
}

const incomingQueue = new Map<string, IncomingCallEntry[]>();

function incomingQueueKey(userId: string): string {
  return `${INCOMING_QUEUE_KEY_PREFIX}${userId}`;
}

function queueIncomingCallInMemory(userId: string, entry: IncomingCallEntry): void {
  const list = (incomingQueue.get(userId) ?? []).filter((existing) => existing.callId !== entry.callId);
  list.push(entry);
  incomingQueue.set(userId, list);
}

function popIncomingCallFromMemory(userId: string): IncomingCallEntry | null {
  const list = incomingQueue.get(userId);
  if (!list || list.length === 0) return null;
  const now = Date.now();
  const alive = list.filter(c => c.expiresAt > now);
  const [next, ...rest] = alive;
  incomingQueue.set(userId, rest);
  return next ?? null;
}

function removeIncomingCallFromMemory(userId: string, callId: string): void {
  const list = incomingQueue.get(userId);
  if (!list) return;
  incomingQueue.set(userId, list.filter(c => c.callId !== callId));
}

function parseIncomingCallEntry(raw: string): IncomingCallEntry | null {
  try {
    const parsed = JSON.parse(raw) as Partial<IncomingCallEntry>;
    if (
      typeof parsed.callId !== "string" ||
      typeof parsed.callerId !== "string" ||
      typeof parsed.callType !== "string" ||
      typeof parsed.livekitUrl !== "string" ||
      typeof parsed.livekitToken !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }

    return {
      callId: parsed.callId,
      callerId: parsed.callerId,
      callerName: typeof parsed.callerName === "string" ? parsed.callerName : undefined,
      callType: parsed.callType === "video" ? "video" : "voice",
      livekitUrl: parsed.livekitUrl,
      livekitToken: parsed.livekitToken,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

async function queueIncomingCallInRedis(userId: string, entry: IncomingCallEntry): Promise<boolean> {
  try {
    const queueKey = incomingQueueKey(userId);
    const client = getRedisClient();
    const members = await client.zrange(queueKey, 0, -1);
    const toRemove = members.filter((member) => parseIncomingCallEntry(member)?.callId === entry.callId);
    const multi = client.multi();
    if (toRemove.length > 0) {
      multi.zrem(queueKey, ...toRemove);
    }
    await multi
      .zadd(queueKey, entry.expiresAt, JSON.stringify(entry))
      .expire(queueKey, INCOMING_QUEUE_TTL_SECONDS)
      .exec();
    return true;
  } catch (error) {
    logger.warn("CallsService", `incoming queue Redis write failed for ${userId}: ${String(error)}`);
    return false;
  }
}

async function popIncomingCallFromRedis(userId: string): Promise<IncomingCallEntry | null> {
  try {
    const queueKey = incomingQueueKey(userId);
    const client = getRedisClient();
    const now = Date.now();
    await client.zremrangebyscore(queueKey, 0, now);
    const members = await client.zrange(queueKey, 0, -1);

    for (const member of members) {
      const entry = parseIncomingCallEntry(member);
      if (!entry || entry.expiresAt <= now) {
        await client.zrem(queueKey, member).catch(() => undefined);
        continue;
      }

      const removed = await client.zrem(queueKey, member);
      if (removed > 0) {
        removeIncomingCallFromMemory(userId, entry.callId);
        return entry;
      }
    }
  } catch (error) {
    logger.warn("CallsService", `incoming queue Redis read failed for ${userId}: ${String(error)}`);
  }

  return null;
}

async function removeIncomingCallFromRedis(userId: string, callId: string): Promise<void> {
  try {
    const queueKey = incomingQueueKey(userId);
    const client = getRedisClient();
    const members = await client.zrange(queueKey, 0, -1);
    if (members.length === 0) return;

    const toRemove = members.filter((member) => parseIncomingCallEntry(member)?.callId === callId);
    if (toRemove.length > 0) {
      await client.zrem(queueKey, ...toRemove);
    }
  } catch (error) {
    logger.warn("CallsService", `incoming queue Redis remove failed for ${userId}/${callId}: ${String(error)}`);
  }
}

// Each ringing call's join details, readable by its callee by call id. The
// queue above is read-once ("pop"): with the app, a lock-screen Accept and
// a web tab all checking it, one of them took the entry and the device the
// person actually answered on found nothing -- the call never connected.
// Kept per person: a group call rings several people, and one shared
// record per call used to hold only the last person rung.
const INCOMING_BY_CALL_KEY_PREFIX = "incoming_call:";
const incomingByCall = new Map<string, { userId: string; entry: IncomingCallEntry }>();
const byCallKey = (callId: string, userId: string) => `${INCOMING_BY_CALL_KEY_PREFIX}${callId}:${userId}`;

async function rememberIncomingCall(userId: string, entry: IncomingCallEntry): Promise<void> {
  const key = byCallKey(entry.callId, userId);
  incomingByCall.set(key, { userId, entry });
  setTimeout(() => {
    if (incomingByCall.get(key)?.entry === entry) incomingByCall.delete(key);
  }, INCOMING_TTL_MS * 2).unref?.();
  try {
    await getRedisClient().set(key, JSON.stringify({ userId, entry }), "EX", INCOMING_QUEUE_TTL_SECONDS);
  } catch (error) {
    logger.warn("CallsService", `incoming call record Redis write failed for ${entry.callId}: ${String(error)}`);
  }
}

/**
 * Whether a call may still ring, from the call record (the authority):
 * "over" once it ended -- or, for a 1:1 call, once it was answered (except
 * by the person's AI assistant, which they can still take over from).
 * "unavailable" when the record can't be read (Redis down): rings are then
 * held back (fail closed). While Redis is down a call can't be created or
 * answered anyway, so such a ring could only be a ghost.
 * "unknown" for ids that aren't smart calls (older call paths): delivered as before.
 */
export type RingState = "ringing" | "over" | "unknown" | "unavailable";

export async function getRingState(callId: string): Promise<RingState> {
  if (!routerIsSmartCallId(callId)) return "unknown";
  let record: SmartCallRecord | null;
  try {
    record = await readSmartCallForRing(callId);
  } catch {
    return "unavailable";
  }
  if (!record) return "over";
  const state = normalizeSmartCallState(record.status);
  if (!state) return "unknown";
  if (isTerminalSmartCallState(state)) return "over";
  if (record.joinMethod !== "conference" && (state === SMART_CALL_STATE.ANSWERED || state === SMART_CALL_STATE.ACTIVE)) {
    const side = await routerGetCallSideInfo(callId).catch(() => ({} as Record<string, unknown>));
    const answeredBy = (side as { answeredBy?: unknown }).answeredBy ?? (record.metadata as Record<string, unknown> | undefined)?.answeredBy;
    return answeredBy === "assistant" ? "ringing" : "over";
  }
  return "ringing";
}

/** The join details of a call ringing for this user (null if not theirs, expired or over). */
export async function getIncomingCallForCallee(userId: string, callId: string): Promise<IncomingCallEntry | null> {
  let record = incomingByCall.get(byCallKey(callId, userId)) ?? null;
  if (!record) {
    try {
      const client = getRedisClient();
      const raw = (await client.get(byCallKey(callId, userId)))
        // Written by a server still running the previous version (one record per call).
        ?? (await client.get(`${INCOMING_BY_CALL_KEY_PREFIX}${callId}`));
      record = raw ? JSON.parse(raw) : null;
    } catch {
      record = null;
    }
  }
  if (!record || record.userId !== userId) return null;
  const state = await getRingState(callId);
  if (state === "over" || state === "unavailable") return null;
  return record.entry;
}

// Who was rung for each call, so ending the call can un-ring all of them.
const INCOMING_RECIPIENTS_KEY_PREFIX = "incoming_call_users:";
const incomingRecipients = new Map<string, Set<string>>();

async function rememberRecipient(callId: string, userId: string): Promise<void> {
  const set = incomingRecipients.get(callId) ?? new Set<string>();
  set.add(userId);
  incomingRecipients.set(callId, set);
  setTimeout(() => {
    if (incomingRecipients.get(callId) === set) incomingRecipients.delete(callId);
  }, INCOMING_QUEUE_TTL_SECONDS * 1000).unref?.();
  try {
    await getRedisClient().multi()
      .sadd(`${INCOMING_RECIPIENTS_KEY_PREFIX}${callId}`, userId)
      .expire(`${INCOMING_RECIPIENTS_KEY_PREFIX}${callId}`, INCOMING_QUEUE_TTL_SECONDS)
      .exec();
  } catch (error) {
    logger.warn("CallsService", `incoming recipients Redis write failed for ${callId}: ${String(error)}`);
  }
}

/**
 * A call ended: remove its rings from every queue and lock-screen record,
 * and tell open streams (here and on other instances) to stop ringing.
 */
export async function cancelIncomingRingsForCall(callId: string): Promise<string[]> {
  const userIds = new Set(incomingRecipients.get(callId) ?? []);
  incomingRecipients.delete(callId);
  try {
    const client = getRedisClient();
    for (const u of await client.smembers(`${INCOMING_RECIPIENTS_KEY_PREFIX}${callId}`)) userIds.add(u);
    await client.del(`${INCOMING_RECIPIENTS_KEY_PREFIX}${callId}`, `${INCOMING_BY_CALL_KEY_PREFIX}${callId}`);
  } catch (error) {
    logger.warn("CallsService", `incoming recipients Redis read failed for ${callId}: ${String(error)}`);
  }
  for (const userId of Array.from(userIds)) {
    removeIncomingCallFromMemory(userId, callId);
    incomingByCall.delete(byCallKey(callId, userId));
    await removeIncomingCallFromRedis(userId, callId);
    try {
      await getRedisClient().del(byCallKey(callId, userId));
    } catch {
      // The ring state check still refuses an ended call.
    }
    incomingCallBus.emit(`cancel:${userId}`, callId);
    publishIncomingCallCancel(userId, callId);
  }
  return Array.from(userIds);
}

smartCallEvents.on("call_terminal", (event: { callId?: string }) => {
  if (!event?.callId) return;
  void cancelIncomingRingsForCall(event.callId).catch((error) => {
    logger.warn("CallsService", `cancel rings failed for ${event.callId}: ${String(error)}`);
  });
});

export async function queueIncomingCall(userId: string, payload: Omit<IncomingCallEntry, "expiresAt">): Promise<void> {
  const entry: IncomingCallEntry = { ...payload, expiresAt: Date.now() + INCOMING_TTL_MS };
  await rememberRecipient(entry.callId, userId);
  await rememberIncomingCall(userId, entry);
  const persisted = await queueIncomingCallInRedis(userId, entry);
  if (!persisted) {
    queueIncomingCallInMemory(userId, entry);
  } else {
    removeIncomingCallFromMemory(userId, entry.callId);
  }

  // The caller may have hung up while this was being written: then the
  // end-of-call clean-up already ran, so undo this ring instead of sending it.
  const ringState = await getRingState(entry.callId);
  if (ringState === "over") {
    await cancelIncomingRingsForCall(entry.callId);
    return;
  }
  // Call record unreadable right now: keep the ring queued (a later poll
  // re-checks it) but don't push it live.
  if (ringState === "unavailable") return;

  // Ring open SSE connections immediately: this instance's directly, other
  // instances' through Redis (the callee's stream may live on another server).
  incomingCallBus.emit(`incoming:${userId}`, entry);
  publishIncomingCallEvent(userId, { ...entry });
}

/**
 * Aggregate depth of the incoming-call queue across all users — the one
 * real queue in this architecture (calls/translation themselves are
 * synchronous/real-time via LiveKit, not queued). Used by /metrics and the
 * SLA dashboard. SCANs rather than KEYS to avoid blocking Redis on a large
 * keyspace; acceptable here since this only runs on a periodic metrics
 * scrape, not a request hot path.
 */
export async function getIncomingCallQueueDepth(): Promise<number> {
  try {
    const client = getRedisClient();
    let cursor = "0";
    let total = 0;
    do {
      const [nextCursor, keys] = await client.scan(cursor, "MATCH", `${INCOMING_QUEUE_KEY_PREFIX}*`, "COUNT", "100");
      cursor = nextCursor;
      for (const key of keys) {
        total += await client.zcard(key);
      }
    } while (cursor !== "0");
    return total;
  } catch (error) {
    logger.warn("CallsService", `Failed to compute incoming queue depth: ${String(error)}`);
    return Array.from(incomingQueue.values()).reduce((sum, list) => sum + list.length, 0);
  }
}

async function popIncomingCallRaw(userId: string): Promise<IncomingCallEntry | null> {
  const redisEntry = await popIncomingCallFromRedis(userId);
  if (redisEntry) {
    return redisEntry;
  }

  return popIncomingCallFromMemory(userId);
}

/** The next call still ringing for this user; rings for calls that are over are dropped. */
export async function popIncomingCall(userId: string): Promise<IncomingCallEntry | null> {
  for (let i = 0; i < 20; i++) {
    const entry = await popIncomingCallRaw(userId);
    if (!entry) return null;
    const state = await getRingState(entry.callId);
    if (state === "ringing" || state === "unknown") return entry;
    // "over": dropped. "unavailable" (Redis down): dropped too -- the call
    // can't be answered without Redis, and the caller's side times out.
  }
  return null;
}

export async function removeIncomingCall(userId: string, callId: string): Promise<void> {
  removeIncomingCallFromMemory(userId, callId);
  await removeIncomingCallFromRedis(userId, callId);
}

export function getLivekitClientConfig() {
  return getClientConfig();
}

/**
 * Resolve a callee identifier (phone, email, username, or numeric user id) to a stored user, if any.
 */
async function resolveCalleeUser(identifier: string) {
  const rawIdentifier = (identifier ?? "").trim();
  const normalized = rawIdentifier.replace(/\s+/g, "");
  if (/^\+?\d{10,15}$/.test(normalized)) {
    return (
      (await storage.getUserByPhone(normalized)) ??
      (normalized.startsWith("+")
        ? await storage.getUserByPhone(normalized.slice(1))
        : await storage.getUserByPhone(`+${normalized}`))
    );
  }
  const asNum = Number(rawIdentifier);
  if (Number.isFinite(asNum)) {
    const byId = await storage.getUser(asNum);
    if (byId) {
      return byId;
    }
  }

  const loweredIdentifier = rawIdentifier.toLowerCase();
  return await db.query.users.findFirst({
    where: and(
      eq(users.isActive, true),
      or(
        eq(users.username, rawIdentifier),
        sql`LOWER(${users.email}) = ${loweredIdentifier}`,
        sql`REPLACE(COALESCE(${users.phone}, ''), ' ', '') = ${normalized}`,
      ),
    ),
  });
}

export interface InitiateCallParams {
  sessionIdOverride?: string;
  callerId: string;
  callerUsername?: string;
  callerDisplayName?: string;
  callerNumber: string;
  calleeIdentifier: string;
  calleeDisplayName?: string;
  callerLanguage?: string;
  /** Client can ask the caller for a call language (CALL_LANGUAGE_REQUIRED). */
  callLanguageAware?: boolean;
  calleeLanguage?: string;
  translationEnabled?: boolean;
  callerTranslationMode?: ListenerTranslationMode;
  calleeTranslationMode?: ListenerTranslationMode;
  callType: "voice" | "video";
  enableLipsync?: boolean;
  enableRecording?: boolean;
  transportPreference?: "app_to_app" | "app_to_pstn" | "auto";
  organizationIdOverride?: number | null;
  pricingOverride?: Partial<StrictBillingPlanConfig> | null;
  pstnFallbackRatePerMinutePaise?: number;
}

export async function initiateCall(params: InitiateCallParams): Promise<CallInitiateResponse> {
  const routerReq: CallInitiateRequest = {
    sessionIdOverride: params.sessionIdOverride,
    callerId: params.callerId,
    callerNumber: params.callerNumber,
    callerLanguage: params.callerLanguage || "auto",
    callLanguageAware: params.callLanguageAware,
    calleeIdentifier: params.calleeIdentifier,
    calleeLanguage: params.calleeLanguage || "auto",
    translationEnabled: params.translationEnabled,
    callType: params.callType,
    enableLipsync: params.enableLipsync,
    enableRecording: params.enableRecording,
    transportPreference: params.transportPreference || "auto",
    callerDisplayName: params.callerDisplayName || params.callerUsername,
    calleeDisplayName: params.calleeDisplayName,
    callerOrganizationIdOverride: params.organizationIdOverride ?? null,
    pricingOverride: params.pricingOverride ?? null,
    pstnFallbackRatePerMinutePaise: params.pstnFallbackRatePerMinutePaise ?? 0,
  };

  const result = await routerInitiateCall(routerReq);

  // For app-to-app calls, issue a callee LiveKit token and queue an incoming notification.
  if (result.joinMethod === "app_to_app") {
    const callee = await resolveCalleeUser(params.calleeIdentifier);
    if (callee && result.livekitUrl) {
      // params.calleeLanguage is the app's client-guessed "theirLanguage"
      // (usually "auto"). Same rule as the router: the callee's call
      // language, else a voice-ready chat language, else auto-detect --
      // never a text-only language (server/call-language.ts).
      const calleeToken = await issueAccessToken(result.callId, {
        userId: String(callee.id),
        displayName: (callee as any).displayName?.trim() || (callee as any).username || String(callee.id),
        language: languageForOtherParty(callee as any, params.calleeLanguage),
        // Voice by default: the callee may be on the mobile app, which has
        // no subtitle UI; web callees switch mode via participant metadata.
        translationMode: params.calleeTranslationMode
          || (params.translationEnabled === false || result.translationActive === false ? "off" : "voice"),
        role: "callee",
      });
      await queueIncomingCall(String(callee.id), {
        callId: result.callId,
        callerId: params.callerId,
        callerName: params.callerDisplayName || params.callerUsername || params.callerId,
        callType: params.callType,
        livekitUrl: result.livekitUrl,
        livekitToken: calleeToken,
      });
    }
  }

  return result;
}

export interface InitiateConferenceParams {
  hostId: string;
  hostUsername?: string;
  hostLanguage?: string;
  participantIds: string[];
  title?: string;
  callType?: "voice" | "video";
  roomSize?: number;
  extraMetadata?: Record<string, unknown>;
}

export async function initiateConference(params: InitiateConferenceParams) {
  const callType = params.callType === "video" ? "video" : "voice";
  const result = await routerInitiateConference({
    hostId: params.hostId,
    hostLanguage: params.hostLanguage || "auto",
    participantIds: params.participantIds,
    title: params.title,
    callType,
    roomSize: params.roomSize,
    extraMetadata: params.extraMetadata,
  });

  for (const pid of params.participantIds) {
    const tok = result.participantTokens[pid];
    if (tok && result.livekitUrl) {
      await queueIncomingCall(pid, {
        callId: result.callId,
        callerId: params.hostId,
        // Group calls ring as "Family · Kiran" so people know which group.
        callerName: params.title ? `${params.title} · ${params.hostUsername || "Someone"}` : params.hostUsername,
        callType,
        livekitUrl: result.livekitUrl,
        livekitToken: tok,
      });
    }
  }

  return result;
}

export { countOthersInRoom, addConferenceParticipant } from "./smart-router";

export async function endCallById(callId: string, reason?: string) {
  return await routerEndCall(callId, reason);
}

export async function setCallHold(callId: string, requesterIdentity: string, onHold: boolean) {
  return await routerSetCallHold(callId, requesterIdentity, onHold);
}

export async function activatePstnFallback(callId: string, input: {
  callerNumber: string;
  calleePhoneNumber: string;
}) {
  return await routerActivatePstnFallback(callId, input);
}

export function isSmartCallId(callId: string): boolean {
  return routerIsSmartCallId(callId);
}

export async function getSmartCall(callId: string): Promise<SmartCallRecord | null> {
  return routerGetSmartCall(callId);
}

export async function listSmartCallsForUser(userId: string): Promise<SmartCallRecord[]> {
  return routerListSmartCallsForUser(userId);
}

export async function listSmartActiveCalls(): Promise<SmartCallRecord[]> {
  return routerListSmartActiveCalls();
}

export { setCallSideInfo, getCallSideInfo } from "./smart-router";

export async function updateSmartCallStatus(
  callId: string,
  status: string,
  metadata?: Record<string, unknown>,
): Promise<SmartCallRecord | null> {
  return routerUpdateSmartCallStatus(callId, status, metadata);
}

export type { SmartCallRecord } from "./smart-router";
export type { CallInitiateResponse } from "./smart-router";

export async function isActiveSmartCall(callId: string): Promise<boolean> {
  return routerIsActiveSmartCall(callId);
}

export async function resolveCalleeForTransfer(identifier: string) {
  return routerResolveCalleeForTransfer(identifier);
}

// === DEVICE REGISTRATION ===

export interface DeviceUpsertInput {
  userId: number;
  deviceId: string;
  platform: "android" | "ios" | "web";
  pushToken?: string | null;
  voipToken?: string | null;
  deviceName?: string | null;
  appVersion?: string | null;
  osVersion?: string | null;
  capabilities?: Record<string, unknown>;
}

export async function upsertDevice(input: DeviceUpsertInput) {
  const existing = await db.select()
    .from(registeredDevices)
    .where(and(
      eq(registeredDevices.userId, input.userId),
      eq(registeredDevices.deviceId, input.deviceId),
    ))
    .limit(1);

  if (existing.length > 0) {
    const [device] = await db.update(registeredDevices)
      .set({
        pushToken: input.pushToken,
        voipToken: input.voipToken,
        deviceName: input.deviceName,
        appVersion: input.appVersion,
        osVersion: input.osVersion,
        capabilities: input.capabilities || {},
        isActive: true,
        lastSeenAt: new Date(),
      })
      .where(eq(registeredDevices.id, existing[0].id))
      .returning();
    return device;
  }

  const [device] = await db.insert(registeredDevices)
    .values({
      userId: input.userId,
      deviceId: input.deviceId,
      platform: input.platform,
      pushToken: input.pushToken,
      voipToken: input.voipToken,
      deviceName: input.deviceName,
      appVersion: input.appVersion,
      osVersion: input.osVersion,
      capabilities: input.capabilities || {},
    })
    .returning();
  return device;
}

export async function listDevicesForUser(userId: number) {
  return await db.select()
    .from(registeredDevices)
    .where(eq(registeredDevices.userId, userId));
}

export async function deactivateDevice(userId: number, deviceId: string) {
  await db.update(registeredDevices)
    .set({ isActive: false })
    .where(and(
      eq(registeredDevices.userId, userId),
      eq(registeredDevices.deviceId, deviceId),
    ));
}

export async function updateDeviceToken(
  userId: number,
  deviceId: string,
  tokens: { pushToken?: string | null; voipToken?: string | null },
) {
  const updateData: { pushToken?: string | null; voipToken?: string | null; lastSeenAt: Date } = {
    lastSeenAt: new Date(),
  };
  if (tokens.pushToken !== undefined) updateData.pushToken = tokens.pushToken ?? undefined;
  if (tokens.voipToken !== undefined) updateData.voipToken = tokens.voipToken ?? undefined;

  await db.update(registeredDevices)
    .set(updateData)
    .where(and(
      eq(registeredDevices.userId, userId),
      eq(registeredDevices.deviceId, deviceId),
    ));
}

// === DISPOSITION ===

export interface DispositionInput {
  userId: number | null;
  callId?: string | number | null;
  disposition: string;
  notes?: string;
  ipAddress: string;
}

export async function recordDisposition(input: DispositionInput) {
  await db.insert(auditLogs).values({
    userId: input.userId,
    action: "call_disposition",
    entityType: "call",
    entityId: input.callId ? parseInt(String(input.callId)) || null : null,
    metadata: { disposition: input.disposition, notes: input.notes, callId: input.callId },
    ipAddress: input.ipAddress,
  });
}
