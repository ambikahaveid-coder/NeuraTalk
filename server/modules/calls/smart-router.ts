import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  BillingEngine,
  billingEvents,
  type CallBillingActivation,
} from "../../billing-engine";
import {
  finalizeCallBilling,
  initCallLanguageTracking,
  setParticipantLanguagePreference,
} from "../../universal-language-runtime";
import { createCallRoom, endCallRoom, isRoomMissingError, issueAccessToken, issueBotToken, listParticipants, setParticipantHold } from "../../livekit-service";
import { getPSTNProvider, isPSTNAvailable } from "../../pstn/registry";
import { checkOrgBillingStatus, checkUserBillingStatus } from "../../usage-enforcement";
import { recordCallOutcome } from "../../pstn/monitor";
import { checkOutboundCallFraud } from "../../fraud-detection-service";
import { db } from "../../db";
import { eq } from "drizzle-orm";
import { organizations } from "@shared/schema";
import { logger } from "../../observability";
import { persistCompletedCall } from "../../call-persistence";
import { getRedisClient } from "../../redis";
import { storage } from "../../storage";
import type { StrictBillingPlanConfig } from "../../billing-config";
import { normalizePhoneNumber } from "@shared/phone";
import { languageForInitiator, languageForOtherParty } from "../../call-language";
import type { ListenerTranslationMode } from "../../translation/translation-service";
import {
  resolveEffectiveCallMode,
  resolveTranslationEnabled,
  type JoinMethod,
} from "@shared/call-behavior";
import {
  resolveCallerIdentityMode,
  resolveRequestedJoinMethod,
  type CallerIdentityMode,
} from "@shared/call-routing";
import {
  assertSmartCallTransition,
  isActiveSmartCallState,
  isTerminalSmartCallState,
  normalizeSmartCallState,
  SMART_CALL_STATE,
  type SmartCallState,
} from "./lifecycle";

function redisClient() {
  return getRedisClient();
}

const SMART_CALL_TTL_SECONDS = 60 * 60 * 24;
const PROVIDER_TIMEOUT_ACTIVE_MS = parsePositiveInt(process.env.SMART_CALL_PROVIDER_TIMEOUT_ACTIVE_MS, 60_000);
const PROVIDER_TIMEOUT_RINGING_MS = parsePositiveInt(process.env.SMART_CALL_PROVIDER_TIMEOUT_RINGING_MS, 90_000);
const MEDIA_HEARTBEAT_INTERVAL_MS = parsePositiveInt(process.env.SMART_CALL_MEDIA_HEARTBEAT_INTERVAL_MS, 1_000);
const MEDIA_STALL_WARN_MS = parsePositiveInt(process.env.SMART_CALL_MEDIA_STALL_WARN_MS, 30_000);
// An app-to-app call with no media for this long and no person left in its
// LiveKit room is abandoned (app killed, phone lost network) and is ended so
// it stops billing and stops blocking that user's next call.
const APP_CALL_ABANDON_MS = parsePositiveInt(process.env.SMART_CALL_APP_ABANDON_MS, 60_000);
// P0 diagnostic (2026-08-23): a real cross-language call showed a bot token
// issued with zero TranslatorBot log output afterward -- no success, no
// retry warning, no final failure, no latency trace -- for the entire call.
// Every branch of spawnTranslatorBot()/startBotWorker() logs something on
// both success and failure, so total silence means the startup promise
// chain (dynamic import and/or worker.start()'s LiveKit connect) never
// settled at all, rather than failing loudly. This bounds that wait so a
// hang becomes an observable, retried, eventually-reported failure instead
// of an indefinitely pending operation.
// 20 s: a slow-but-working LiveKit connect must not be killed and retried.
const TRANSLATOR_BOT_STARTUP_TIMEOUT_MS = parsePositiveInt(process.env.TRANSLATOR_BOT_STARTUP_TIMEOUT_MS, 20_000);
let billingTerminationBound = false;

function withStartupTimeout<T>(promise: Promise<T>, callId: string, stage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`TRANSLATOR_BOT_STARTUP_TIMEOUT:${stage}:${callId}:${TRANSLATOR_BOT_STARTUP_TIMEOUT_MS}ms`));
    }, TRANSLATOR_BOT_STARTUP_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
let watchdogStarted = false;
// Poll fast only while calls exist; idle 5s polling was ~520K Redis reads/month.
const WATCHDOG_ACTIVE_MS = 5_000;
const WATCHDOG_IDLE_MS = 30_000;
let watchdogHasCalls = false;
let watchdogTimer: NodeJS.Timeout | null = null;
let watchdogDueAtMs = 0;
let scheduleWatchdog: ((delayMs: number) => void) | null = null;

export const smartCallEvents = new EventEmitter();
smartCallEvents.setMaxListeners(64);

export function elapsedMs(startNs: bigint): number {
  return Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(3));
}

export function logSetupLatency(
  callId: string,
  joinMethod: JoinMethod | "pending",
  stage: string,
  latencyMs: number,
  opts: { success?: boolean; provider?: string } = {},
): void {
  try {
    console.log(JSON.stringify({
      type: "call_setup_latency",
      callId,
      joinMethod,
      stage,
      latencyMs,
      success: opts.success ?? true,
      provider: opts.provider ?? null,
      ts: Date.now(),
    }));
  } catch {
    // ignore setup audit logging failures
  }
}

export interface CallInitiateRequest {
  sessionIdOverride?: string;
  callerId: string;
  callerNumber: string;
  callerLanguage?: string;
  /** Set by clients that can ask the caller for a call language (CALL_LANGUAGE_REQUIRED). */
  callLanguageAware?: boolean;
  calleeIdentifier: string;
  calleeLanguage?: string;
  translationEnabled?: boolean;
  callerTranslationMode?: ListenerTranslationMode;
  calleeTranslationMode?: ListenerTranslationMode;
  callType: "voice" | "video";
  enableLipsync?: boolean;
  enableRecording?: boolean;
  transportPreference?: "app_to_app" | "app_to_pstn" | "auto";
  callerDisplayName?: string;
  calleeDisplayName?: string;
  callerOrganizationIdOverride?: number | null;
  pricingOverride?: Partial<StrictBillingPlanConfig> | null;
  pstnFallbackRatePerMinutePaise?: number;
}

export interface CallInitiateResponse {
  callId: string;
  joinMethod: JoinMethod;
  effectiveCallType?: "voice" | "video";
  callerIdentityMode?: "app_identity" | "organization_caller_id" | "user_verified_number" | "provider_caller_id";
  callerIdentityDisclaimer?: string;
  livekitUrl?: string;
  livekitToken?: string;
  pstnCallId?: string;
  estimatedRateInrPerMin: number;
  languageDetectionActive: boolean;
  operationalWarnings?: string[];
  /** False when this call runs without AI translation (same language, turned off, or no AI minutes). */
  translationActive?: boolean;
  /** Why translation is off although the languages differ, e.g. "NO_AI_MINUTES". */
  translationUnavailableReason?: string | null;
}

export interface SmartCallRecord {
  callId: string;
  joinMethod: JoinMethod;
  status: SmartCallState;
  callerId: string;
  callerOrganizationId?: number | null;
  callerNumber?: string | null;
  calleeIdentifier: string;
  calleeUserId?: string | null;
  calleeOrganizationId?: number | null;
  callType: "voice" | "video";
  callerLanguage: string;
  calleeLanguage?: string | null;
  livekitUrl?: string | null;
  pstnCallId?: string | null;
  languageDetectionActive: boolean;
  estimatedRateInrPerMin: number;
  createdAt: string;
  billingActivatedAt?: string | null;
  connectedAt?: string | null;
  endedAt?: string | null;
  lastProviderEventAt?: string | null;
  lastMediaActivityAt?: string | null;
  terminationReason?: string | null;
  provider?: "livekit" | "msg91_sip" | "conference";
  metadata?: Record<string, unknown>;
}

/** The caller explicitly turned translation off: for this call, or in their settings. */
function callerTurnedTranslationOff(req: { translationEnabled?: boolean }, callerUser: unknown): boolean {
  return req.translationEnabled === false || (callerUser as { translationEnabled?: boolean } | undefined)?.translationEnabled === false;
}

function smartCallKey(callId: string): string {
  return `smart_call:${callId}`;
}

function smartCallUserIndexKey(userId: string): string {
  return `smart_call:user:${userId}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function latestHeartbeat(record: SmartCallRecord): number {
  const timestamps = [
    record.lastMediaActivityAt,
    record.lastProviderEventAt,
    record.connectedAt,
    record.billingActivatedAt,
    record.createdAt,
  ]
    .map((value) => (value ? Date.parse(value) : NaN))
    .filter((value) => Number.isFinite(value));

  return timestamps.length > 0 ? Math.max(...timestamps) : Date.now();
}

function emitStructuredCallEvent(
  event: string,
  record: SmartCallRecord,
  metadata: Record<string, unknown> = {},
): void {
  const recordMetadata = (record.metadata || {}) as Record<string, unknown>;
  const callerIdentityMode = typeof recordMetadata.callerIdentityMode === "string"
    ? recordMetadata.callerIdentityMode
    : null;
  const requestedCallType = typeof recordMetadata.requestedCallType === "string"
    ? recordMetadata.requestedCallType
    : record.callType;
  const billingDurationSeconds = typeof recordMetadata.billingDurationSeconds === "number"
    ? recordMetadata.billingDurationSeconds
    : null;
  const totalCostInr = typeof recordMetadata.totalCostInr === "number"
    ? recordMetadata.totalCostInr
    : null;

  const payload = {
    event,
    callId: record.callId,
    joinMethod: record.joinMethod,
    status: record.status,
    provider: record.provider || null,
    // Included so external subscribers (e.g. the outbound webhook dispatcher
    // in server/modules/webhooks) can route this event to the right org's
    // registered endpoints without a second DB lookup.
    callerOrganizationId: record.callerOrganizationId ?? null,
    calleeOrganizationId: record.calleeOrganizationId ?? null,
    callerId: record.callerId,
    calleeIdentifier: record.calleeIdentifier,
    callType: record.callType,
    requestedCallType,
    callerIdentityMode,
    languageDetectionActive: record.languageDetectionActive,
    estimatedRateInrPerMin: record.estimatedRateInrPerMin,
    billingDurationSeconds,
    totalCostInr,
    ...metadata,
  };

  logger.info("SmartCallLifecycle", event, payload);
  smartCallEvents.emit(event, payload);
}

function isActiveSmartCallStatus(status: string): boolean {
  const state = normalizeSmartCallState(status);
  return !!state && isActiveSmartCallState(state);
}

function buildLiveKitSipUri(callId: string): string {
  const sipDomain = process.env.LIVEKIT_SIP_DOMAIN || "sip.livekit.local";
  return `sip:${callId}@${sipDomain}`;
}

function buildCallerIdentityDisclaimer(
  callerIdentityMode: CallerIdentityMode,
  joinMethod: JoinMethod,
): string | undefined {
  if (joinMethod !== "app_to_pstn") {
    return undefined;
  }

  if (callerIdentityMode === "provider_caller_id") {
    return "Carrier/provider caller ID may be shown instead of the user's number.";
  }

  if (callerIdentityMode === "user_verified_number") {
    return "Verified personal number is best-effort only and may be overridden by carrier or compliance rules.";
  }

  if (callerIdentityMode === "organization_caller_id") {
    return "Business caller ID depends on carrier acceptance and local telecom rules.";
  }

  return undefined;
}

async function resolveCallee(identifier: string): Promise<{
  hasApp: boolean;
  userId?: string;
  phoneNumber?: string;
  preferredLanguage?: string;
  callLanguage?: string | null;
}> {
  const rawIdentifier = (identifier ?? "").trim();
  const normalizedPhone = rawIdentifier.replace(/\s+/g, "");
  const isPhone = /^\+?\d{10,15}$/.test(normalizedPhone);

  const toResolvedCallee = (user: any, fallbackPhone?: string) => ({
    hasApp: true as const,
    userId: String(user.id),
    phoneNumber: (user as any).phone ?? fallbackPhone,
    preferredLanguage: (user as any).preferredLanguage,
    callLanguage: (user as any).callLanguage ?? null,
  });

  if (isPhone) {
    const user =
      (await storage.getUserByPhone(normalizedPhone)) ??
      (normalizedPhone.startsWith("+")
        ? await storage.getUserByPhone(normalizedPhone.slice(1))
        : await storage.getUserByPhone(`+${normalizedPhone}`));
    if (user) {
      return toResolvedCallee(user, normalizedPhone);
    }

    return { hasApp: false, phoneNumber: normalizedPhone };
  }

  const asNum = Number(rawIdentifier);
  if (Number.isFinite(asNum)) {
    const byId = await storage.getUser(asNum);
    if (byId) {
      return toResolvedCallee(byId);
    }
  }

  const loweredIdentifier = rawIdentifier.toLowerCase();
  const byIdentity = await db.query.users.findFirst({
    where: (users, { and, eq, or, sql }) =>
      and(
        eq(users.isActive, true),
        or(
          eq(users.username, rawIdentifier),
          sql`LOWER(${users.email}) = ${loweredIdentifier}`,
          sql`REPLACE(COALESCE(${users.phone}, ''), ' ', '') = ${normalizedPhone}`,
        ),
      ),
  });

  if (byIdentity) {
    return toResolvedCallee(byIdentity);
  }

  return { hasApp: false };
}

async function storeSmartCall(record: SmartCallRecord, options: { recordAlreadyWritten?: boolean } = {}): Promise<void> {
  const score = Date.parse(record.createdAt) || Date.now();
  // Use expiry timestamp as ZSET score so watchdog uses ZRANGEBYSCORE instead of SMEMBERS (O(log N) vs O(N))
  const expiryScore = score + SMART_CALL_TTL_SECONDS * 1000;
  const multi = redisClient().multi();

  // mutateSmartCall() writes the record itself (compare-and-set); only the
  // indexes are updated here then, so a stale copy can't be written back.
  if (!options.recordAlreadyWritten) {
    multi.set(smartCallKey(record.callId), JSON.stringify(record), "EX", SMART_CALL_TTL_SECONDS);
  }

  if (isActiveSmartCallStatus(record.status)) {
    watchdogHasCalls = true;
    if (scheduleWatchdog && watchdogDueAtMs - Date.now() > WATCHDOG_ACTIVE_MS) scheduleWatchdog(WATCHDOG_ACTIVE_MS);
    // ZADD with expiry score — watchdog queries ZRANGEBYSCORE(0, now) to find expired, ZRANGEBYSCORE(0, +inf) to find active
    multi.zadd("smart_call:active_z", expiryScore, record.callId);
  } else {
    multi.zrem("smart_call:active_z", record.callId);
    // Backward compat: also remove from legacy SET key if it exists
    multi.srem("smart_call:active", record.callId);
  }

  multi.zadd(smartCallUserIndexKey(record.callerId), score, record.callId);
  multi.expire(smartCallUserIndexKey(record.callerId), SMART_CALL_TTL_SECONDS);

  if (record.calleeUserId) {
    multi.zadd(smartCallUserIndexKey(record.calleeUserId), score, record.callId);
    multi.expire(smartCallUserIndexKey(record.calleeUserId), SMART_CALL_TTL_SECONDS);
  }

  const participantIds = Array.isArray(record.metadata?.participantIds)
    ? (record.metadata?.participantIds as unknown[]).filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      )
    : [];

  for (const participantId of participantIds) {
    multi.zadd(smartCallUserIndexKey(participantId), score, record.callId);
    multi.expire(smartCallUserIndexKey(participantId), SMART_CALL_TTL_SECONDS);
  }

  await multi.exec();
}

/**
 * Small facts about a live call kept beside it (push result, callee's phone
 * ringing, owner took over from the assistant). A separate Redis hash, written
 * field by field, so it can never overwrite a state change happening at the
 * same moment (rewriting the whole call record did exactly that).
 */
const callSideKey = (callId: string) => `smartcall:side:${callId}`;
export async function setCallSideInfo(callId: string, info: Record<string, string>): Promise<void> {
  const key = callSideKey(callId);
  // One field per HSET: works on every Redis version (multi-field HSET needs Redis 4+).
  for (const [field, value] of Object.entries(info)) await redisClient().hset(key, field, value);
  await redisClient().expire(key, 4 * 60 * 60);
}
export async function getCallSideInfo(callId: string): Promise<Record<string, string>> {
  try {
    return (await redisClient().hgetall(callSideKey(callId))) ?? {};
  } catch {
    return {};
  }
}

// Write the new record only if nobody changed it since it was read.
const COMPARE_AND_SET_LUA = `
local cur = redis.call('GET', KEYS[1])
if cur ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
return 1
`;
const MUTATE_MAX_ATTEMPTS = 8;

/**
 * Read-modify-write of a call record, atomically: the record is written only
 * if it is unchanged since it was read; otherwise the updater runs again on
 * the fresh record (so its transition checks see the latest state). Without
 * this, an accept and a hang-up arriving together could each read "ringing"
 * and the later write would win -- e.g. "answered" overwriting "ended",
 * bringing an ended call back to life with billing started.
 */
async function mutateSmartCall(
  callId: string,
  updater: (current: SmartCallRecord) => SmartCallRecord,
): Promise<SmartCallRecord | null> {
  if (!isSmartCallId(callId)) return null;
  const key = smartCallKey(callId);
  for (let attempt = 0; attempt < MUTATE_MAX_ATTEMPTS; attempt++) {
    const raw = await redisClient().get(key);
    if (!raw) return null;
    let current: SmartCallRecord;
    try {
      current = parseSmartCallRecord(raw);
    } catch {
      return null;
    }
    const next = updater(current);
    const written = await redisClient().eval(COMPARE_AND_SET_LUA, 1, key, raw, JSON.stringify(next), SMART_CALL_TTL_SECONDS);
    if (Number(written) === 1) {
      await storeSmartCall(next, { recordAlreadyWritten: true });
      return next;
    }
    // Changed meanwhile by another request or server: try again on the new state.
  }
  throw new Error(`CALL_UPDATE_CONFLICT:${callId}`);
}

function billingStatusForState(state: SmartCallState): string {
  switch (state) {
    case SMART_CALL_STATE.CREATED:
      return "created";
    case SMART_CALL_STATE.RINGING:
      return "ringing";
    case SMART_CALL_STATE.ANSWERED:
      return "answered";
    case SMART_CALL_STATE.ACTIVE:
      return "active";
    default:
      return state;
  }
}

/**
 * Registers a call created by the inbound PSTN handler (server/pstn/inbound.ts)
 * with the smart-router's own state store. Without this, the call is invisible
 * to updateSmartCallStatus/endCall/the watchdog/persistCompletedCall — the
 * MSG91 status webhook silently no-ops (getSmartCall returns null), billing
 * is started but never finalized, and no CDR is ever written.
 */
export async function registerInboundSmartCall(input: {
  callId: string;
  callerNumber: string;
  calleeUserId: string;
  calleeOrganizationId?: number | null;
  calleeLanguage: string;
  livekitUrl?: string | null;
  providerCallId?: string | null;
}): Promise<SmartCallRecord> {
  const record: SmartCallRecord = {
    callId: input.callId,
    joinMethod: "app_to_pstn",
    status: SMART_CALL_STATE.RINGING,
    callerId: `pstn:${input.callerNumber}`,
    callerNumber: input.callerNumber,
    calleeIdentifier: input.calleeUserId,
    calleeUserId: input.calleeUserId,
    calleeOrganizationId: input.calleeOrganizationId ?? null,
    callType: "voice",
    callerLanguage: "auto",
    calleeLanguage: input.calleeLanguage,
    livekitUrl: input.livekitUrl ?? null,
    pstnCallId: input.providerCallId ?? null,
    languageDetectionActive: true,
    estimatedRateInrPerMin: 0,
    createdAt: nowIso(),
    provider: "msg91_sip",
    metadata: { inboundPstn: true, providerCallId: input.providerCallId ?? null },
  };
  await storeSmartCall(record);
  emitStructuredCallEvent("call_created", record, {});
  return record;
}

async function activateBillingForCall(callId: string): Promise<CallBillingActivation | null> {
  try {
    return await BillingEngine.activateCallSession(callId);
  } catch (error) {
    logger.warn("SmartCallRouter", `billing activation failed for ${callId}: ${String(error)}`);
    return null;
  }
}

async function clearProvisionedCall(callId: string, callerId?: string | null): Promise<void> {
  if (callerId) {
    await redisClient().del(`user:active_call:${callerId}`);
  } else {
    const storedCallerId = await redisClient().get(`call_metadata:${callId}:caller`);
    if (storedCallerId) {
      await redisClient().del(`user:active_call:${storedCallerId}`);
    }
  }

  const multi = redisClient().multi();
  multi.del(`call_metadata:${callId}:caller`);
  multi.srem("smart_call:active", callId);       // legacy SET (backward compat)
  multi.zrem("smart_call:active_z", callId);     // new ZSET
  await multi.exec();

  try {
    await endCallRoom(callId);
  } catch (error) {
    logger.warn("SmartCallRouter", `failed to cleanup room ${callId}: ${String(error)}`);
  }
}

async function noteProviderEvent(
  callId: string,
  metadata?: Record<string, unknown>,
): Promise<SmartCallRecord | null> {
  const timestamp = nowIso();
  return await mutateSmartCall(callId, (current) => ({
    ...current,
    lastProviderEventAt: timestamp,
    metadata: metadata ? { ...(current.metadata || {}), ...metadata } : current.metadata,
  }));
}

export async function recordSmartCallProviderEvent(
  callId: string,
  metadata?: Record<string, unknown>,
): Promise<SmartCallRecord | null> {
  return await noteProviderEvent(callId, metadata).catch(() => null);
}

export async function recordSmartCallMediaActivity(
  callId: string,
  participantIdentity?: string,
): Promise<SmartCallRecord | null> {
  const timestamp = nowIso();
  return await mutateSmartCall(callId, (current) => {
    if (current.lastMediaActivityAt) {
      const elapsed = Date.now() - Date.parse(current.lastMediaActivityAt);
      if (Number.isFinite(elapsed) && elapsed < MEDIA_HEARTBEAT_INTERVAL_MS) {
        return current;
      }
    }

    return {
      ...current,
      lastMediaActivityAt: timestamp,
      metadata: {
        ...(current.metadata || {}),
        ...(participantIdentity ? { lastMediaParticipant: participantIdentity } : {}),
        mediaStallWarningAt: null,
        mediaStallMs: null,
        mediaStallStatus: "healthy",
      },
    };
  }).catch(() => null);
}

/** People (not the translator bot) still connected to a call's room; null when LiveKit can't be asked. */
async function countPeopleInRoom(roomName: string): Promise<number | null> {
  try {
    const participants = await listParticipants(roomName);
    return participants.filter((p) => !isTranslatorBotIdentity(p.identity, p.metadata)).length;
  } catch (error) {
    if (isRoomMissingError(error)) return 0;
    const message = String((error as { message?: string })?.message || error);
    logger.warn("SmartCallRouter", `could not list participants for ${roomName}: ${message}`);
    return null;
  }
}

/**
 * People still in a group call's room, not counting the translator or the
 * person who is leaving. null when LiveKit can't be reached.
 */
export async function countOthersInRoom(roomName: string, leavingIdentity: string): Promise<number | null> {
  try {
    const participants = await listParticipants(roomName);
    return participants.filter((p) => p.identity !== leavingIdentity && !isTranslatorBotIdentity(p.identity, p.metadata)).length;
  } catch (error) {
    if (isRoomMissingError(error)) return 0;
    return null;
  }
}

function isTranslatorBotIdentity(identity: string, metadata?: string): boolean {
  if (identity === "neuratalk-translator" || identity.startsWith("assistant-") || identity.startsWith("neuratalk-translator")) return true;
  try {
    return JSON.parse(metadata || "{}")?.role === "bot";
  } catch {
    return false;
  }
}

/**
 * True when a call holding a user's active-call lock is really over: its
 * record is gone or ended, or it went quiet with nobody left in the room.
 */
async function isCallAbandoned(callId: string): Promise<boolean> {
  const record = await getSmartCall(callId).catch(() => null);
  if (!record) return true;
  const state = normalizeSmartCallState(record.status);
  if (!state || !isActiveSmartCallState(state)) return true;
  if (record.joinMethod === "app_to_pstn") return false;
  const quietMs = Date.now() - latestHeartbeat(record);
  const inCall = record.status === SMART_CALL_STATE.ACTIVE || record.status === SMART_CALL_STATE.ANSWERED;
  const ringingTooLong = !inCall && quietMs >= PROVIDER_TIMEOUT_RINGING_MS;
  if (quietMs < APP_CALL_ABANDON_MS && !ringingTooLong) return false;
  return (await countPeopleInRoom(callId)) === 0;
}

function ensureSmartCallWatchdog(): void {
  if (watchdogStarted) {
    return;
  }

  watchdogStarted = true;
  const schedule = (delayMs: number) => {
    if (watchdogTimer) clearTimeout(watchdogTimer);
    watchdogDueAtMs = Date.now() + delayMs;
    watchdogTimer = setTimeout(() => {
      void processSmartCallWatchdog()
        .catch((error) => {
          logger.warn("SmartCallRouter", `watchdog tick skipped: ${String(error)}`);
        })
        .finally(() => schedule(watchdogHasCalls ? WATCHDOG_ACTIVE_MS : WATCHDOG_IDLE_MS));
    }, delayMs);
    watchdogTimer.unref?.();
  };
  scheduleWatchdog = schedule;
  schedule(WATCHDOG_ACTIVE_MS);
}

async function processSmartCallWatchdog(): Promise<void> {
  let activeCalls: SmartCallRecord[] = [];
  try {
    activeCalls = await listSmartActiveCalls();
  } catch (error) {
    logger.warn("SmartCallRouter", `watchdog failed to load active calls: ${String(error)}`);
    return;
  }
  watchdogHasCalls = activeCalls.length > 0;
  const nowMs = Date.now();

  await Promise.all(activeCalls.map(async (record) => {
    const referenceMs = latestHeartbeat(record);
    if (!Number.isFinite(referenceMs)) {
      return;
    }
    const inactiveMs = nowMs - referenceMs;

    if (
      record.status === SMART_CALL_STATE.ACTIVE
      && record.joinMethod !== "app_to_pstn"
      && inactiveMs >= MEDIA_STALL_WARN_MS
      && record.metadata?.mediaStallStatus !== "warning"
    ) {
      logger.warn("SmartCallRouter", `media stall detected for ${record.callId}`, {
        callId: record.callId,
        joinMethod: record.joinMethod,
        inactiveMs,
        lastProviderEventAt: record.lastProviderEventAt ?? null,
        lastMediaActivityAt: record.lastMediaActivityAt ?? null,
      });
      await mutateSmartCall(record.callId, (current) => ({
        ...current,
        metadata: {
          ...(current.metadata || {}),
          mediaStallStatus: "warning",
          mediaStallWarningAt: nowIso(),
          mediaStallMs: inactiveMs,
        },
      })).catch((error) => {
        logger.warn("SmartCallRouter", `media stall metadata update failed for ${record.callId}: ${String(error)}`);
      });
      emitStructuredCallEvent("call_media_stall_warning", record, {
        inactiveMs,
        joinMethod: record.joinMethod,
      });
    }

    if (record.joinMethod !== "app_to_pstn") {
      if (
        (record.status === SMART_CALL_STATE.ACTIVE || record.status === SMART_CALL_STATE.ANSWERED)
        && inactiveMs >= APP_CALL_ABANDON_MS
        && (await countPeopleInRoom(record.callId)) === 0
      ) {
        logger.warn("SmartCallRouter", `ending abandoned app call ${record.callId}`, { callId: record.callId, status: record.status, inactiveMs });
        await endCall(record.callId, "ABANDONED").catch((error) => {
          logger.error("SmartCallRouter", `watchdog failed to end abandoned call ${record.callId}`, error as Error);
        });
      }
      return;
    }
    const timeoutMs = record.status === SMART_CALL_STATE.ACTIVE
      ? PROVIDER_TIMEOUT_ACTIVE_MS
      : PROVIDER_TIMEOUT_RINGING_MS;

    if (inactiveMs < timeoutMs) {
      return;
    }

    logger.warn("SmartCallRouter", `provider timeout watchdog ending ${record.callId}`, {
      callId: record.callId,
      status: record.status,
      lastProviderEventAt: record.lastProviderEventAt ?? null,
      lastMediaActivityAt: record.lastMediaActivityAt ?? null,
      timeoutMs,
    });

    await endCall(record.callId, "PROVIDER_TIMEOUT").catch((error) => {
      logger.error("SmartCallRouter", `watchdog failed to end ${record.callId}`, error as Error);
    });
  }));
}

export function startSmartCallWatchdog(): void {
  ensureSmartCallWatchdog();
}

export function isSmartCallId(callId: string): boolean {
  return callId.startsWith("call_") || callId.startsWith("conf_");
}

function ensureBillingTerminationBinding() {
  if (billingTerminationBound) {
    return;
  }

  billingTerminationBound = true;
  billingEvents.on("session.termination_requested", ({ sessionId, reason }) => {
    if (!isSmartCallId(sessionId)) {
      return;
    }

    if (reason === "INSUFFICIENT_BALANCE" || reason === "CREDIT_LIMIT_EXCEEDED" || reason === "DAILY_USAGE_LIMIT_REACHED") {
      logger.warn("SmartCallBilling", "balance_low_triggered", {
        callId: sessionId,
        reason,
      });
      smartCallEvents.emit("balance_low_triggered", {
        callId: sessionId,
        reason,
      });
    }

    void endCall(sessionId, reason).catch((error) => {
      logger.error("SmartCallRouter", `failed to end ${sessionId} after billing termination: ${String(error)}`);
    });
  });
}

ensureBillingTerminationBinding();

/**
 * Like getSmartCall, but a Redis failure throws instead of looking like
 * "no such call". Used to decide whether a call may still ring: a missing
 * record means the call is over; an unreadable one means "don't know".
 */
export async function readSmartCallForRing(callId: string): Promise<SmartCallRecord | null> {
  if (!isSmartCallId(callId)) return null;
  const raw = await redisClient().get(smartCallKey(callId));
  if (!raw) return null;
  try {
    return parseSmartCallRecord(raw);
  } catch {
    return null;
  }
}

export async function getSmartCall(callId: string): Promise<SmartCallRecord | null> {
  if (!isSmartCallId(callId)) {
    return null;
  }

  let raw: string | null = null;
  try {
    raw = await redisClient().get(smartCallKey(callId));
  } catch (error) {
    logger.warn("SmartCallRouter", `failed to read smart call ${callId}: ${String(error)}`);
    return null;
  }
  if (!raw) {
    return null;
  }

  try {
    return parseSmartCallRecord(raw);
  } catch (error) {
    logger.warn("SmartCallRouter", `invalid smart call payload for ${callId}: ${String(error)}`);
    return null;
  }
}

function parseSmartCallRecord(raw: string): SmartCallRecord {
  const parsed = JSON.parse(raw) as SmartCallRecord;
  const normalizedStatus = normalizeSmartCallState(parsed.status) ?? SMART_CALL_STATE.CREATED;
  return {
    ...parsed,
    status: normalizedStatus,
    provider: parsed.provider || (parsed.joinMethod === "app_to_pstn" ? "msg91_sip" : parsed.joinMethod === "conference" ? "conference" : "livekit"),
    billingActivatedAt: parsed.billingActivatedAt ?? null,
    lastProviderEventAt: parsed.lastProviderEventAt ?? null,
    lastMediaActivityAt: parsed.lastMediaActivityAt ?? null,
    terminationReason: parsed.terminationReason ?? null,
  };
}

export async function listSmartCallsForUser(userId: string): Promise<SmartCallRecord[]> {
  let callIds: string[] = [];
  try {
    callIds = await redisClient().zrevrange(smartCallUserIndexKey(userId), 0, 99);
  } catch (error) {
    logger.warn("SmartCallRouter", `failed to list smart calls for user ${userId}: ${String(error)}`);
    return [];
  }
  if (callIds.length === 0) {
    return [];
  }

  let rawRecords: (string | null)[] = [];
  try {
    rawRecords = await redisClient().mget(callIds.map((callId) => smartCallKey(callId)));
  } catch (error) {
    logger.warn("SmartCallRouter", `failed to load smart call records for user ${userId}: ${String(error)}`);
    return [];
  }
  return rawRecords.flatMap((raw) => {
    if (!raw) {
      return [];
    }

    try {
      return [parseSmartCallRecord(raw)];
    } catch {
      return [];
    }
  });
}

export async function listSmartActiveCalls(): Promise<SmartCallRecord[]> {
  let callIds: string[] = [];
  try {
    // ZRANGEBYSCORE with +inf ceiling — O(log N + M) vs SMEMBERS O(N)
    // Score = expiry timestamp so expired ghosts are naturally excluded by TTL
    callIds = await redisClient().zrangebyscore("smart_call:active_z", "-inf", "+inf");
  } catch (error) {
    logger.warn("SmartCallRouter", `failed to list active smart calls (ZSET): ${String(error)}`);
    // Fallback to legacy SET key during migration
    try {
      callIds = await redisClient().smembers("smart_call:active");
    } catch (fallbackErr) {
      logger.warn("SmartCallRouter", `fallback SMEMBERS also failed: ${String(fallbackErr)}`);
      return [];
    }
  }
  if (callIds.length === 0) {
    return [];
  }

  // Fetch in batches of 100 to avoid blocking Redis with huge MGET
  const BATCH = 100;
  const allRaw: (string | null)[] = [];
  for (let i = 0; i < callIds.length; i += BATCH) {
    const batch = callIds.slice(i, i + BATCH);
    try {
      const results = await redisClient().mget(batch.map((id) => smartCallKey(id)));
      allRaw.push(...results);
    } catch (error) {
      logger.warn("SmartCallRouter", `failed to load active smart call batch: ${String(error)}`);
    }
  }

  return allRaw.flatMap((raw) => {
    if (!raw) return [];
    try {
      const record = parseSmartCallRecord(raw);
      return isActiveSmartCallStatus(record.status) ? [record] : [];
    } catch {
      return [];
    }
  });
}

export async function updateSmartCallStatus(
  callId: string,
  status: string,
  metadata?: Record<string, unknown>,
): Promise<SmartCallRecord | null> {
  const nextState = normalizeSmartCallState(status);
  if (!nextState) {
    throw new Error(`UNSUPPORTED_CALL_STATE:${status}`);
  }

  const previous = await getSmartCall(callId);
  const previousStatus = previous?.status ?? null;

  const nowIso = new Date().toISOString();
  const updated = await mutateSmartCall(callId, (current) => {
    const currentState = normalizeSmartCallState(current.status) ?? SMART_CALL_STATE.CREATED;
    assertSmartCallTransition(currentState, nextState);
    const providerEvent = current.joinMethod === "app_to_pstn"
      && (metadata?.providerStatus !== undefined || nextState === SMART_CALL_STATE.RINGING || nextState === SMART_CALL_STATE.ANSWERED || nextState === SMART_CALL_STATE.ACTIVE);

    return {
      ...current,
      status: nextState,
      billingActivatedAt: current.billingActivatedAt ?? null,
      lastProviderEventAt: providerEvent ? nowIso : current.lastProviderEventAt ?? null,
      // App-to-app calls stop at ANSWERED (billing starts there too), so
      // only stamping ACTIVE left every such call looking unanswered, 0 s long.
      connectedAt: nextState === SMART_CALL_STATE.ACTIVE || nextState === SMART_CALL_STATE.ANSWERED
        ? current.connectedAt || nowIso
        : current.connectedAt ?? null,
      endedAt: isTerminalSmartCallState(nextState) ? current.endedAt || nowIso : null,
      terminationReason: isTerminalSmartCallState(nextState)
        ? String(metadata?.endReason || current.terminationReason || status)
        : current.terminationReason ?? null,
      metadata: metadata
        ? { ...(current.metadata || {}), ...metadata }
        : current.metadata,
    };
  });

  if (!updated) {
    return null;
  }

  if (nextState === SMART_CALL_STATE.ANSWERED || nextState === SMART_CALL_STATE.ACTIVE) {
    const activation = await activateBillingForCall(callId);
    if (activation && updated.billingActivatedAt !== new Date(activation.activatedAtMs).toISOString()) {
      const activatedAt = new Date(activation.activatedAtMs).toISOString();
      updated.billingActivatedAt = activatedAt;
      // Only this field, atomically: a blind write of `updated` here could
      // overwrite a hang-up that landed meanwhile.
      await mutateSmartCall(callId, (current) => ({ ...current, billingActivatedAt: current.billingActivatedAt ?? activatedAt }));
      logger.info("SmartCallBilling", "billing_started", {
        callId,
        activatedAt: updated.billingActivatedAt,
        estimatedRateInrPerMin: updated.estimatedRateInrPerMin,
        joinMethod: updated.joinMethod,
        callerIdentityMode: updated.metadata?.callerIdentityMode ?? null,
      });
      smartCallEvents.emit("billing_started", {
        callId,
        activatedAt: updated.billingActivatedAt,
        estimatedRateInrPerMin: updated.estimatedRateInrPerMin,
      });
    }
  }

  if (!isTerminalSmartCallState(nextState)) {
    await BillingEngine.setCallSessionStatus(callId, billingStatusForState(nextState)).catch((error) => {
      logger.warn("SmartCallRouter", `billing status sync failed for ${callId}: ${String(error)}`);
    });
  } else {
    // Real, confirmed production bug: a call that ends up MISSED/DECLINED/
    // BUSY/CANCELLED/FAILED here (e.g. server/modules/calls/controller.ts's
    // reject handler, which calls this function directly and never calls
    // the separate endCall()) never released the caller's
    // user:active_call:{id} lock -- that only happened in endCall(), a
    // SEPARATE code path only reached when the client explicitly hits
    // POST /api/calls/:id/end. If a caller's app is backgrounded/killed
    // before their own ringing-timeout poll loop gets a chance to call
    // that endpoint (very easy in real use -- call, no answer, switch
    // apps), the lock sits until its own 1-hour TTL expires, and every
    // call they place in the meantime fails with CONCURRENT_CALL_RESTRICTED
    // (surfaced to the user as a raw "Restricted"-looking error in
    // conversation_screen.dart, which shows ApiException.message directly).
    // Terminal-state transitions must release both locks themselves,
    // unconditionally, regardless of whether/when endCall() also runs.
    const lockCallerId = await redisClient().get(`call_metadata:${callId}:caller`);
    if (lockCallerId) await redisClient().del(`user:active_call:${lockCallerId}`);
    const lockCalleeId = await redisClient().get(`call_metadata:${callId}:callee`);
    if (lockCalleeId) await redisClient().del(`user:active_call:${lockCalleeId}`);
    // Stop ringing everywhere (queued rings, open streams, lock-screen accept).
    smartCallEvents.emit("call_terminal", { callId, status: nextState });
  }

  // Mark the callee busy once they've actually answered (not merely rung) --
  // this key was previously only ever set for the caller and for PSTN
  // inbound callees, so a user already mid-call had no busy state at all:
  // a second app-to-app call to them would ring straight through as if they
  // were idle instead of surfacing as call-waiting. Released above on this
  // same call's terminal transition, or in endCall() if that runs first.
  if (nextState === SMART_CALL_STATE.ANSWERED && updated.joinMethod === "app_to_app" && updated.calleeUserId) {
    await redisClient().set(`user:active_call:${updated.calleeUserId}`, callId, "EX", 3600);
    await redisClient().set(`call_metadata:${callId}:callee`, String(updated.calleeUserId), "EX", 7200);
  }

  const lifecycleEvent = nextState === SMART_CALL_STATE.RINGING
    ? "call_ringing"
    : nextState === SMART_CALL_STATE.ANSWERED
      ? "call_answered"
      : nextState === SMART_CALL_STATE.ACTIVE
        ? "call_active"
        : nextState === SMART_CALL_STATE.CREATED
          ? "call_created"
          : "call_state_terminal";
  emitStructuredCallEvent(lifecycleEvent, updated, {
    previousStatus,
    metadata: metadata || {},
  });
  smartCallEvents.emit("status_changed", {
    callId,
    status: updated.status,
    metadata: metadata || {},
  });

  return updated;
}

/**
 * Hold/resume for an app-to-app smart call. There is no PSTN leg on this
 * flow (see msg91-service.ts — MSG91's voice API has no hold primitive),
 * so this only applies to LiveKit-connected participants. The call stays
 * in ACTIVE state; hold is tracked as call metadata, not a lifecycle state.
 */
export async function setCallHold(
  callId: string,
  requesterIdentity: string,
  onHold: boolean,
): Promise<SmartCallRecord> {
  const current = await getSmartCall(callId);
  if (!current) {
    throw new Error("CALL_NOT_FOUND");
  }
  const state = normalizeSmartCallState(current.status);
  if (state !== SMART_CALL_STATE.ACTIVE) {
    throw new Error(`CALL_NOT_ACTIVE:${current.status}`);
  }

  await setParticipantHold(callId, requesterIdentity, onHold);

  const updated = await mutateSmartCall(callId, (record) => ({
    ...record,
    metadata: {
      ...(record.metadata || {}),
      onHold,
      holdBy: onHold ? requesterIdentity : null,
    },
  }));
  if (!updated) {
    throw new Error("CALL_NOT_FOUND");
  }

  smartCallEvents.emit("hold_changed", { callId, onHold, requesterIdentity });
  return updated;
}

async function sendIncomingCallPush(
  userId: string,
  payload: { callId: string; callerId: string; callType: string; callerName?: string },
): Promise<void> {
  try {
    const mod: any = await import("../../firebase-admin").catch((err) => {
      logger.debug("SmartCallRouter", `firebase-admin optional module not loaded (push unavailable): ${String(err)}`);
      return {};
    });
    if (typeof mod.sendVoIPPush === "function") {
      const result = await mod.sendVoIPPush(userId, payload) as { sent: number; failed: number } | undefined;
      // Remember whether the callee's phone could be reached, so the caller sees
      // "Calling…" (not reached yet) vs "Ringing…" (their phone is ringing), like WhatsApp.
      await setCallSideInfo(payload.callId, { calleePush: result && result.sent > 0 ? "sent" : "no_device" }).catch(() => undefined);
    }
  } catch (error) {
    logger.warn("SmartCallRouter", `push failed for ${userId}: ${String(error)}`);
  }
}

async function resolveOrgOutboundCallerId(orgId: number | null | undefined): Promise<string | null> {
  if (!orgId) return null;
  try {
    const [org] = await db.select({ settings: organizations.settings })
      .from(organizations).where(eq(organizations.id, orgId));
    const callerId = (org?.settings as Record<string, unknown>)?.outboundCallerId;
    return typeof callerId === "string" && callerId.length > 0 ? callerId : null;
  } catch {
    return null;
  }
}

/**
 * Skill-based routing: given an org and required skills, find the best available agent.
 * Returns the userId of the chosen agent, or null if none available.
 * Scoring: availability > priority > least-loaded (active calls count).
 */
export async function routeToSkillAgent(
  organizationId: number,
  requiredSkills: string[],
): Promise<string | null> {
  try {
    const { agentSkills } = await import("@shared/schema");
    const agents = await db.select().from(agentSkills)
      .where(eq(agentSkills.organizationId, organizationId));

    const available = agents.filter((a) => {
      if (!a.isAvailable) return false;
      if (requiredSkills.length === 0) return true;
      const agentSkillList = Array.isArray(a.skills) ? (a.skills as string[]) : [];
      return requiredSkills.every((s) => agentSkillList.includes(s));
    });

    if (available.length === 0) return null;

    // Pick highest priority; break ties by id (FIFO)
    available.sort((a, b) => b.priority - a.priority || a.id - b.id);

    return String(available[0].userId);
  } catch (error) {
    logger.warn("SmartCallRouter", `skill routing failed: ${String(error)}`);
    return null;
  }
}

async function spawnTranslatorBot(callId: string, botToken: string): Promise<void> {
  const spawnStartedAt = Date.now();
  const elapsed = () => Date.now() - spawnStartedAt;
  logger.info("SmartCallRouter", `[translator-diag] ENTER spawnTranslatorBot`, { callId, elapsedMs: elapsed() });

  const attemptStart = async (): Promise<boolean> => {
    logger.info("SmartCallRouter", `[translator-diag] dynamic import START`, { callId, elapsedMs: elapsed() });
    const mod: any = await import("../../translator-bot").catch((err) => {
      logger.debug("SmartCallRouter", `translator-bot optional module not loaded: ${String(err)}`);
      return {};
    });
    logger.info("SmartCallRouter", `[translator-diag] dynamic import RESOLVED`, { callId, elapsedMs: elapsed() });
    if (typeof mod.startBotWorker !== "function") {
      logger.warn("SmartCallRouter", `translator-bot module not found - call ${callId} has no translation`);
      return false;
    }
    logger.info("SmartCallRouter", `[translator-diag] startBotWorker INVOKED`, { callId, elapsedMs: elapsed() });
    try {
      await withStartupTimeout(mod.startBotWorker(callId, botToken), callId, "startBotWorker");
    } catch (error) {
      // On timeout specifically, startBotWorker's own promise is still
      // running in the background -- we only stopped waiting for it, we
      // didn't cancel it. Its activeSessions entry (status "starting")
      // would otherwise make the next attemptStart() call hit the
      // "already active" guard in startBotWorker and silently no-op
      // instead of actually retrying. Force-clean it so a real retry can
      // happen.
      if (error instanceof Error && error.message.startsWith("TRANSLATOR_BOT_STARTUP_TIMEOUT")) {
        await mod.stopBotWorker?.(callId).catch(() => undefined);
      }
      throw error;
    }
    logger.info("SmartCallRouter", `[translator-diag] startBotWorker RESOLVED`, { callId, elapsedMs: elapsed() });
    return true;
  };

  try {
    const started = await attemptStart();
    if (!started) {
      await markTranslationUnavailable(callId, "bot_module_missing");
    } else {
      logger.info("SmartCallRouter", `[translator-diag] TranslatorBot ACTIVE`, { callId, elapsedMs: elapsed() });
      smartCallEvents.emit("translation_started", { callId });
    }
    return;
  } catch (firstError) {
    logger.warn("SmartCallRouter", `[translator-diag] TranslatorBot START FAILED (attempt 1), retrying once`, {
      callId,
      elapsedMs: elapsed(),
      error: String(firstError),
    });
  }

  try {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await attemptStart();
    logger.info("SmartCallRouter", `[translator-diag] TranslatorBot ACTIVE (retry)`, { callId, elapsedMs: elapsed() });
    smartCallEvents.emit("translation_started", { callId });
  } catch (error) {
    logger.error("SmartCallRouter", `[translator-diag] TranslatorBot START FAILED (retry) -- giving up`, undefined, {
      callId,
      elapsedMs: elapsed(),
      error: String(error),
    });
    await markTranslationUnavailable(callId, String(error instanceof Error ? error.message : error));
  }
}

async function markTranslationUnavailable(callId: string, reason: string): Promise<void> {
  try {
    const updated = await mutateSmartCall(callId, (current) => ({
      ...current,
      metadata: {
        ...(current.metadata || {}),
        translationUnavailable: true,
        translationFailedReason: reason,
      },
    }));
    // The caller pays for translation; without it the call is free.
    await BillingEngine.waiveCallSessionCharges(callId, `translation unavailable: ${reason}`).catch((error) => {
      logger.warn("SmartCallRouter", `Could not waive charges for ${callId}: ${String(error)}`);
    });
    if (updated) {
      smartCallEvents.emit("translation_unavailable", { callId, reason });
    }
  } catch (error) {
    logger.error("SmartCallRouter", `failed to record translation_unavailable for ${callId}: ${String(error)}`);
  }
}

export async function initiateCall(req: CallInitiateRequest): Promise<CallInitiateResponse> {
  // T0 -- entry to call-creation logic. Does not include the auth/
  // subscription-check middleware chain in front of the HTTP route
  // (loadUser/requireAuth/requireCallAccess/requireActiveSubscription/
  // warnLowBalance) -- instrumenting that is a separate, unapproved change.
  const requestReceivedNs = process.hrtime.bigint();
  const callId = req.sessionIdOverride?.trim() || `call_${randomUUID()}`;
  const callerLanguage = (req.callerLanguage || "auto").trim().toLowerCase() || "auto";
  const activeCallKey = `user:active_call:${req.callerId}`;

  // Atomic SET NX — the previous GET-then-SET-later pattern left a wide window
  // (callee resolution, billing auth, room creation, token issuance — all real
  // I/O) during which two concurrent initiateCall calls for the same caller
  // (double-tap, client retry) could both pass the "already in a call" check
  // and both end up as fully created, fully billed calls. Acquiring the lock
  // up front closes that window; it's released on any failure below.
  const lockStartNs = process.hrtime.bigint();
  let acquiredLock = await redisClient().set(activeCallKey, callId, "EX", 3600, "NX");
  if (!acquiredLock) {
    // A crashed app never calls /end, so the previous call can still hold
    // this lock. Release it when that call is really over instead of
    // blocking the user from calling anyone for up to an hour.
    const heldBy = await redisClient().get(activeCallKey);
    if (heldBy && heldBy !== callId && await isCallAbandoned(heldBy)) {
      logger.warn("SmartCallRouter", `releasing abandoned call ${heldBy} for caller ${req.callerId}`);
      await endCall(heldBy, "ABANDONED").catch(() => undefined);
      await redisClient().del(activeCallKey).catch(() => undefined);
      acquiredLock = await redisClient().set(activeCallKey, callId, "EX", 3600, "NX");
    }
  }
  logSetupLatency(callId, "pending", "redis_lock_acquire", elapsedMs(lockStartNs));
  if (!acquiredLock) {
    throw new Error("CONCURRENT_CALL_RESTRICTED");
  }

  try {
    return await initiateCallLocked(req, callId, callerLanguage, requestReceivedNs);
  } catch (error) {
    await redisClient().del(activeCallKey).catch(() => undefined);
    throw error;
  }
}

async function initiateCallLocked(
  req: CallInitiateRequest,
  callId: string,
  callerLanguage: string,
  requestReceivedNs?: bigint,
): Promise<CallInitiateResponse> {
  const callerUserId = Number.isFinite(Number(req.callerId)) ? Number(req.callerId) : null;

  // Parallelize: callee resolution + caller user lookup are independent DB reads
  const resolveStartNs = process.hrtime.bigint();
  const [callee, callerUser] = await Promise.all([
    resolveCallee(req.calleeIdentifier),
    callerUserId ? storage.getUser(callerUserId) : Promise.resolve(undefined),
  ]);
  logSetupLatency(callId, "pending", "resolve_caller_callee", elapsedMs(resolveStartNs));

  const calleeUserId = callee.userId && Number.isFinite(Number(callee.userId)) ? Number(callee.userId) : null;
  // Fetch callee user in background — only needed for org routing, non-blocking
  const calleeUserPromise = calleeUserId ? storage.getUser(calleeUserId) : Promise.resolve(undefined);

  // The app sends the literal string "auto" for myLanguage/theirLanguage, so
  // "auto" means "not specified": the person's call language is used, then
  // their chat language if it has a voice, else runtime auto-detect. A
  // text-only language (Odia, Italian, Dutch) is never used on a call -- see
  // server/call-language.ts, which every call path shares.
  const requestedCalleeLanguage = req.calleeLanguage?.trim().toLowerCase();
  const effectiveCalleeLanguage = languageForOtherParty(callee, requestedCalleeLanguage);
  const effectiveCallerLanguage = languageForInitiator(callerUser as any, callerLanguage, req.callLanguageAware === true);
  const requestedJoinMethod = resolveRequestedJoinMethod({
    transportPreference: req.transportPreference ?? "auto",
    calleeHasApp: callee.hasApp,
    calleeUserId: callee.userId,
  });
  const { effectiveCallType, effectiveLipsync } = resolveEffectiveCallMode(
    requestedJoinMethod,
    req.callType,
    req.enableLipsync,
  );
  let callerIdentityMode: CallerIdentityMode = resolveCallerIdentityMode({
    joinMethod: requestedJoinMethod,
  });
  let callerIdentityDisclaimer = buildCallerIdentityDisclaimer(callerIdentityMode, requestedJoinMethod);
  // The Translation Settings screen's real on/off toggle (users.translationEnabled)
  // previously had nowhere to plug in -- calls always fell through to pure
  // language-difference inference with no way for a user to actually turn
  // call translation off. An explicit per-call request (req.translationEnabled)
  // still wins; otherwise, respect the caller's own saved preference when
  // they've turned it off.
  let translationEnabled = resolveTranslationEnabled({
    callerLanguage: effectiveCallerLanguage,
    calleeLanguage: effectiveCalleeLanguage,
    requestedTranslationEnabled: req.translationEnabled ?? (
      (callerUser as any)?.translationEnabled === false ? false : undefined
    ),
  });
  const operationalWarnings: string[] = [];
  // Personal app-to-app calls: a plain call is free, like WhatsApp; AI
  // translation runs only on the caller's AI minutes and stops when they run
  // out. Business calls and phone (PSTN) calls keep their paid billing.
  // Business accounts follow the same rule for app-to-app calls: a plain
  // call is free (like the WhatsApp Business app); only translation is
  // charged, to the company's balance, and the call still connects without
  // translation when that balance is used up.
  const callerOrgIdForBilling = req.callerOrganizationIdOverride ?? callerUser?.organizationId ?? null;
  const appToAppCall = requestedJoinMethod === "app_to_app";
  const personalAppCall = !callerOrgIdForBilling && appToAppCall;
  let translationActive = !callerTurnedTranslationOff(req, callerUser);
  let translationUnavailableReason: string | null = null;
  if (personalAppCall) {
    translationActive = translationActive && translationEnabled;
    if (translationActive && callerUserId && !(await checkUserBillingStatus(callerUserId)).allowed) {
      translationActive = false;
      translationUnavailableReason = "NO_AI_MINUTES";
      operationalWarnings.push("Your AI translation minutes are used up, so this call connects without translation.");
    }
    translationEnabled = translationActive;
  } else if (appToAppCall && callerOrgIdForBilling) {
    translationActive = translationActive && translationEnabled;
    if (translationActive && !(await checkOrgBillingStatus(callerOrgIdForBilling)).allowed) {
      translationActive = false;
      translationUnavailableReason = "NO_AI_MINUTES";
      operationalWarnings.push("Your business balance is used up, so this call connects without translation.");
    }
    translationEnabled = translationActive;
  }
  if (requestedJoinMethod === "app_to_pstn" && req.callType === "video") {
    operationalWarnings.push("PSTN routes are audio-only. Video is downgraded to voice.");
  }
  const billingOverride: Partial<StrictBillingPlanConfig> | null = req.pricingOverride
    ? JSON.parse(JSON.stringify(req.pricingOverride)) as Partial<StrictBillingPlanConfig>
    : null;

  if (requestedJoinMethod === "app_to_pstn" && req.pstnFallbackRatePerMinutePaise && billingOverride) {
    const currentRates = billingOverride.rates || {
      voicePerMinutePaise: 0,
      videoPerMinutePaise: 0,
      translationPerMinutePaise: 0,
      recordingPerMinutePaise: 0,
    };
    const pstnRate = Math.max(0, req.pstnFallbackRatePerMinutePaise);
    billingOverride.rates = {
      ...currentRates,
      voicePerMinutePaise: Math.max(0, (currentRates.voicePerMinutePaise || 0) + pstnRate),
      videoPerMinutePaise: Math.max(0, (currentRates.videoPerMinutePaise || currentRates.voicePerMinutePaise || 0) + pstnRate),
      translationPerMinutePaise: currentRates.translationPerMinutePaise || 0,
      recordingPerMinutePaise: currentRates.recordingPerMinutePaise || 0,
    };
  }

  const billingAuthStartNs = process.hrtime.bigint();
  const auth = await BillingEngine.startCallSession({
    sessionId: callId,
    userId: callerUserId,
    organizationId: req.callerOrganizationIdOverride ?? callerUser?.organizationId ?? null,
    callType: effectiveCallType,
    translationEnabled,
    recordingEnabled: !!req.enableRecording,
    joinMethod: requestedJoinMethod,
    activateOnAnswer: true,
    pricingOverride: billingOverride,
    freeCall: appToAppCall && !translationActive,
    aiMinutesOnly: personalAppCall && translationActive,
  });
  logSetupLatency(callId, requestedJoinMethod, "billing_authorization", elapsedMs(billingAuthStartNs), { success: auth.allowed });
  if (!auth.allowed) {
    throw new Error(auth.reason || "PAYMENT_REQUIRED");
  }

  const planRateInrPerMin = auth.estimatedRatePerMinutePaise / 100;

  let stageStartNs = process.hrtime.bigint();
  // LiveKit creates the room by itself when the first person joins, and this
  // API call takes ~2 s (a cold connection to LiveKit). App calls don't wait
  // for it; phone (SIP) calls do, because the dial-out needs the room.
  const roomCreation = createCallRoom({
    callId,
    maxParticipants: effectiveCallType === "video" ? 10 : 4,
    emptyTimeoutSec: 120,
    metadata: {
      callerId: req.callerId,
      calleeIdentifier: req.calleeIdentifier,
      callType: effectiveCallType,
      lipsync: effectiveLipsync,
      recording: !!req.enableRecording,
      translationEnabled,
    },
  });
  if (requestedJoinMethod === "app_to_app") {
    const roomStartNs = stageStartNs;
    roomCreation
      .then(() => logSetupLatency(callId, requestedJoinMethod, "create_room_background", elapsedMs(roomStartNs)))
      .catch((error) => logger.warn("SmartCallRouter", `background room create failed for ${callId} (it is created on join): ${String(error)}`));
  } else {
    await roomCreation;
  }
  logSetupLatency(callId, requestedJoinMethod, "create_room", elapsedMs(stageStartNs));

  await initCallLanguageTracking(callId, [
    { speakerId: req.callerId, preferredLanguage: effectiveCallerLanguage },
    ...(callee.userId ? [{ speakerId: callee.userId, preferredLanguage: effectiveCalleeLanguage }] : []),
    ...(!callee.userId && callee.phoneNumber ? [{ speakerId: `pstn:${callee.phoneNumber}`, preferredLanguage: effectiveCalleeLanguage }] : []),
  ]);

  stageStartNs = process.hrtime.bigint();
  const callerToken = await issueAccessToken(callId, {
    userId: req.callerId,
    displayName: req.callerDisplayName || req.callerId,
    language: effectiveCallerLanguage,
    // Matching profile languages no longer switch the translator off: it
    // listens and translates only sentences actually spoken in different
    // languages. Only a caller who turned translation off gets "off". Billing
    // still follows `translationEnabled` above (profile languages).
    translationMode: !translationActive ? "off" : (req.callerTranslationMode || "voice"),
    role: "caller",
  });
  logSetupLatency(callId, requestedJoinMethod, "issue_caller_token", elapsedMs(stageStartNs));

  stageStartNs = process.hrtime.bigint();
  // No translator for a personal call without translation: nothing to bill, nothing to run.
  if (!personalAppCall || translationActive) {
    const botToken = await issueBotToken(callId);
    logSetupLatency(callId, requestedJoinMethod, "issue_bot_token", elapsedMs(stageStartNs));
    spawnTranslatorBot(callId, botToken).catch((error) =>
      logger.error("SmartCallRouter", `bot spawn failed: ${String(error)}`),
    );
  }

  await redisClient().set(`call_metadata:${callId}:caller`, req.callerId, "EX", 7200);

  // Captured directly rather than re-read from Redis after the write below --
  // storeSmartCall() persists this exact object verbatim (JSON.stringify(record),
  // see storeSmartCall()'s implementation), so a getSmartCall(callId) read-back
  // immediately afterward returned byte-for-byte the same data at the cost of
  // an extra unmeasured Redis round trip on every single call creation.
  const smartCallRecord: SmartCallRecord = {
    callId,
    joinMethod: requestedJoinMethod,
    status: SMART_CALL_STATE.CREATED,
    callerId: req.callerId,
    callerOrganizationId: req.callerOrganizationIdOverride ?? callerUser?.organizationId ?? null,
    callerNumber: req.callerNumber,
    calleeIdentifier: callee.phoneNumber || req.calleeIdentifier,
    calleeUserId: requestedJoinMethod === "app_to_app" ? callee.userId ?? null : null,
    calleeOrganizationId: (await calleeUserPromise)?.organizationId ?? null,
    callType: effectiveCallType,
    callerLanguage: effectiveCallerLanguage,
    calleeLanguage: effectiveCalleeLanguage ?? null,
    livekitUrl: process.env.LIVEKIT_URL ?? null,
    languageDetectionActive: translationEnabled,
    estimatedRateInrPerMin: planRateInrPerMin,
    createdAt: nowIso(),
    lastProviderEventAt: requestedJoinMethod === "app_to_pstn" ? nowIso() : null,
    lastMediaActivityAt: null,
    provider: requestedJoinMethod === "app_to_app" ? "livekit" : "msg91_sip",
    metadata: {
      enableLipsync: effectiveLipsync,
      enableRecording: !!req.enableRecording,
      translationEnabled,
      calleeDisplayName: req.calleeDisplayName ?? null,
      transportPreference: req.transportPreference ?? "auto",
      callerIdentityMode,
      callerIdentityDisclaimer,
      requestedCallType: req.callType,
      pstnVideoDowngraded: requestedJoinMethod === "app_to_pstn" && req.callType === "video",
    },
  };
  const persistStartNs = process.hrtime.bigint();
  await storeSmartCall(smartCallRecord);
  logSetupLatency(callId, requestedJoinMethod, "smart_call_persistence", elapsedMs(persistStartNs));
  emitStructuredCallEvent("call_created", smartCallRecord, {
    requestedJoinMethod,
    translationEnabled,
  });

  try {
    if (requestedJoinMethod === "app_to_app") {
      // Fix (approved): the caller's response previously waited for this FCM
      // delivery to Google's servers to fully complete before returning --
      // the caller doesn't need the callee's push to be delivered before
      // seeing their own "Calling..." UI. sendIncomingCallPush() already has
      // its own internal try/catch with logger.warn on failure (this file,
      // ~line 917), so firing it without awaiting doesn't lose error
      // visibility -- it just stops blocking the caller on it.
      if (callee.hasApp && callee.userId) {
        // sendIncomingCallPush() already catches and logs its own failures
        // internally (this file, sendIncomingCallPush) and never rejects --
        // its returned promise resolving is not itself proof of delivery
        // success, only that the attempt (successful or not) finished. Real
        // success/failure for this dispatch is in that function's own log
        // line; this timing entry is purely "how long did the attempt take".
        const pushStartNs = process.hrtime.bigint();
        void sendIncomingCallPush(callee.userId, {
          callId,
          callerId: req.callerId,
          callType: req.callType,
          callerName: req.callerDisplayName || req.callerId,
        }).then(() => {
          logSetupLatency(callId, requestedJoinMethod, "fcm_dispatch", elapsedMs(pushStartNs), { provider: "fcm" });
        });
      }

      await updateSmartCallStatus(callId, SMART_CALL_STATE.RINGING, {
        calleeIdentifier: req.calleeIdentifier,
      });

      // Not picked up in time (or the person set themselves busy): their AI assistant answers, if they have it on.
      if (callee.userId && Number.isFinite(Number(callee.userId))) {
        void import("../../ai-assistant-voice").then((m) => m.scheduleAssistantForCall({
          callId, calleeUserId: Number(callee.userId), callerIdentity: req.callerId, callerLanguage: effectiveCallerLanguage,
        })).catch((error) => logger.warn("SmartCallRouter", `assistant schedule failed for ${callId}: ${String(error)}`));
      }

      if (requestReceivedNs) {
        logSetupLatency(callId, requestedJoinMethod, "total_call_response", elapsedMs(requestReceivedNs));
      }

      return {
        callId,
        joinMethod: "app_to_app",
        effectiveCallType,
        callerIdentityMode: "app_identity",
        callerIdentityDisclaimer: undefined,
        livekitUrl: process.env.LIVEKIT_URL,
        livekitToken: callerToken,
        estimatedRateInrPerMin: planRateInrPerMin,
        languageDetectionActive: translationEnabled,
        operationalWarnings,
        translationActive,
        translationUnavailableReason,
      };
    }

    if (!callee.phoneNumber) {
      throw new Error("CALLEE_PHONE_REQUIRED_FOR_PSTN");
    }
    if (!isPSTNAvailable()) {
      throw new Error("PSTN_NOT_CONFIGURED");
    }
    if (!process.env.APP_BASE_URL?.trim()) {
      throw new Error("APP_BASE_URL_REQUIRED_FOR_PSTN_WEBHOOKS");
    }
    // LiveKit SIP dials straight into the room, so it needs no SIP domain; provider-API bridges (MSG91/Twilio) do.
    const dialsThroughLiveKit = ["livekit_sip", "exotel"].includes((process.env.PSTN_PROVIDER || "").toLowerCase());
    if (!dialsThroughLiveKit && !process.env.LIVEKIT_SIP_DOMAIN?.trim()) {
      throw new Error("LIVEKIT_SIP_DOMAIN_REQUIRED_FOR_PSTN");
    }

    // Per-org outbound caller ID: use org setting if set, else fall back to caller's verified number
    const callerOrgId = req.callerOrganizationIdOverride ?? callerUser?.organizationId ?? null;
    const orgOutboundCallerId = await resolveOrgOutboundCallerId(callerOrgId);
    const normalizedCallerNumber = normalizePhoneNumber(req.callerNumber);
    const callerOwnNumberAllowed = Boolean((callerUser as any)?.callerIdVerified && normalizedCallerNumber);
    const effectiveCallerNumber = orgOutboundCallerId || (callerOwnNumberAllowed ? normalizedCallerNumber : "") || process.env.MSG91_VOICE_CALLER_ID || "";
    callerIdentityMode = resolveCallerIdentityMode({
      joinMethod: requestedJoinMethod,
      organizationCallerId: orgOutboundCallerId,
      callerVerifiedNumber: normalizedCallerNumber,
      callerPhoneVerified: Boolean((callerUser as any)?.callerIdVerified),
    });
    callerIdentityDisclaimer = buildCallerIdentityDisclaimer(callerIdentityMode, requestedJoinMethod);
    if (callerIdentityDisclaimer) {
      operationalWarnings.push(callerIdentityDisclaimer);
    }

    const fraudCheck = await checkOutboundCallFraud({
      organizationId: callerOrgId,
      userId: callerUser?.id ?? null,
      callerIdentity: req.callerId,
      calleeNumber: callee.phoneNumber,
    });
    if (fraudCheck.blocked) {
      throw new Error(`FRAUD_CHECK_BLOCKED:${fraudCheck.reason}`);
    }

    const pstnProvider = getPSTNProvider();
    let pstnProviderCallId = "";
    let pstnProviderStatus = "queued";
    let attempts = 0;
    while (attempts < 3) {
      try {
        stageStartNs = process.hrtime.bigint();
        const pstnResult = await pstnProvider.initiateCall({
          to: callee.phoneNumber,
          from: effectiveCallerNumber,
          sipUri: buildLiveKitSipUri(callId),
          callbackUrl: `${process.env.APP_BASE_URL}/api/pstn/status`,
          internalCallId: callId,
          metadata: { callerId: req.callerId },
          timeoutSeconds: 30,
        });
        pstnProviderCallId = pstnResult.providerCallId;
        pstnProviderStatus = pstnResult.status;
        logSetupLatency(callId, "app_to_pstn", "bridge_pstn", elapsedMs(stageStartNs));
        await recordCallOutcome({
          callId,
          success: true,
          provider: pstnProvider.name,
          setupLatencyMs: elapsedMs(stageStartNs),
        });
        break;
      } catch (error) {
        attempts++;
        if (attempts >= 3) {
          await recordCallOutcome({
            callId,
            success: false,
            provider: pstnProvider.name,
            failureReason: String(error).slice(0, 60),
          });
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    await mutateSmartCall(callId, (current) => ({
      ...current,
      pstnCallId: pstnProviderCallId,
      calleeIdentifier: callee.phoneNumber || current.calleeIdentifier,
      lastProviderEventAt: nowIso(),
    }));

    await updateSmartCallStatus(callId, SMART_CALL_STATE.RINGING, {
      pstnCallId: pstnProviderCallId,
      calleeIdentifier: callee.phoneNumber,
      providerStatus: pstnProviderStatus,
    });

    return {
      callId,
      joinMethod: "app_to_pstn",
      effectiveCallType,
      callerIdentityMode,
      callerIdentityDisclaimer,
      livekitUrl: process.env.LIVEKIT_URL,
      livekitToken: callerToken,
      pstnCallId: pstnProviderCallId,
      estimatedRateInrPerMin: planRateInrPerMin,
      languageDetectionActive: translationEnabled,
      operationalWarnings,
    };
  } catch (error) {
    await mutateSmartCall(callId, (current) => ({
      ...current,
      status: SMART_CALL_STATE.FAILED,
      endedAt: current.endedAt || nowIso(),
      terminationReason: String(error),
      metadata: {
        ...(current.metadata || {}),
        provisioningFailed: true,
        provisioningError: String(error),
      },
    })).catch(() => null);
    await clearProvisionedCall(callId, req.callerId);
    await BillingEngine.finalizeCallSession(callId, "failed").catch(() => undefined);
    throw error;
  }
}

export async function initiateConference(params: {
  hostId: string;
  hostLanguage?: string;
  /** The host's client can ask for a call language (CALL_LANGUAGE_REQUIRED). */
  callLanguageAware?: boolean;
  participantIds: string[];
  title?: string;
  callType?: "voice" | "video";
  roomSize?: number;
  extraMetadata?: Record<string, unknown>;
}): Promise<CallInitiateResponse & { participantTokens: Record<string, string> }> {
  const activeCallKey = `user:active_call:${params.hostId}`;
  const callId = `conf_${randomUUID()}`;

  // Same atomic SET NX pattern as initiateCall — without this, two concurrent
  // conference-start requests from the same host (or a conference started
  // while the host already has an active call) could both pass unguarded and
  // both become fully created, fully billed calls.
  const acquiredLock = await redisClient().set(activeCallKey, callId, "EX", 3600, "NX");
  if (!acquiredLock) {
    throw new Error("CONCURRENT_CALL_RESTRICTED");
  }

  try {
    return await initiateConferenceLocked(params, callId);
  } catch (error) {
    await redisClient().del(activeCallKey).catch(() => undefined);
    throw error;
  }
}

async function initiateConferenceLocked(
  params: {
    hostId: string;
    hostLanguage?: string;
    callLanguageAware?: boolean;
    participantIds: string[];
    title?: string;
    callType?: "voice" | "video";
    roomSize?: number;
    extraMetadata?: Record<string, unknown>;
  },
  callId: string,
): Promise<CallInitiateResponse & { participantTokens: Record<string, string> }> {
  const callType = params.callType === "video" ? "video" : "voice";
  const hostUserId = Number.isFinite(Number(params.hostId)) ? Number(params.hostId) : null;
  const hostUser = hostUserId ? await storage.getUser(hostUserId) : undefined;
  const participantUsers = new Map<string, Awaited<ReturnType<typeof storage.getUser>>>();
  for (const participantId of params.participantIds) {
    const numericId = Number(participantId);
    participantUsers.set(participantId, Number.isFinite(numericId) ? await storage.getUser(numericId) : undefined);
  }
  // Same call-language rule as every other call (server/call-language.ts).
  const hostLanguage = languageForInitiator(hostUser as any, params.hostLanguage, params.callLanguageAware === true);
  const callLanguages = new Set([
    hostLanguage,
    ...Array.from(participantUsers.values()).map((user) => languageForOtherParty(user as any)),
  ]);
  // Translation is needed when people speak different (or unknown) languages.
  const languagesDiffer = callLanguages.size > 1 || callLanguages.has("auto");
  // Personal group calls follow the same rule as one-to-one calls: free
  // without translation; translation only on the host's AI minutes.
  const personalConference = !hostUser?.organizationId;
  let conferenceTranslationActive = true;
  if (personalConference) {
    conferenceTranslationActive = languagesDiffer
      && Boolean(hostUserId)
      && (await checkUserBillingStatus(hostUserId!)).allowed;
  }
  const auth = await BillingEngine.startCallSession({
    sessionId: callId,
    userId: hostUserId,
    organizationId: hostUser?.organizationId ?? null,
    callType,
    translationEnabled: personalConference ? conferenceTranslationActive : false,
    recordingEnabled: false,
    joinMethod: "conference",
    activateOnAnswer: true,
    // Business group calls never charge translation here (translationEnabled
    // is false for them), so like one-to-one plain calls they are free.
    freeCall: !personalConference || !conferenceTranslationActive,
    aiMinutesOnly: personalConference && conferenceTranslationActive,
  });
  if (!auth.allowed) {
    throw new Error(auth.reason || "PAYMENT_REQUIRED");
  }

  const planRateInrPerMin = auth.estimatedRatePerMinutePaise / 100;

  // Created on join by LiveKit anyway; don't make the group wait ~2 s for the API.
  createCallRoom({
    callId,
    maxParticipants: Math.max(params.participantIds.length + 5, params.roomSize ?? 0),
    emptyTimeoutSec: 300,
    metadata: { type: "conference", hostId: params.hostId, title: params.title, callType },
  }).catch((error) => logger.warn("SmartCallRouter", `background room create failed for ${callId}: ${String(error)}`));
  await initCallLanguageTracking(callId, [
    { speakerId: params.hostId, preferredLanguage: hostLanguage },
  ]);

  const hostToken = await issueAccessToken(callId, {
    userId: params.hostId,
    displayName: (hostUser as any)?.displayName?.trim() || (hostUser as any)?.username || params.hostId,
    language: hostLanguage,
    translationMode: conferenceTranslationActive ? "voice" : "off",
    role: "caller",
  });

  const participantTokens: Record<string, string> = {};
  for (const participantId of params.participantIds) {
    const user = participantUsers.get(participantId);
    const language = languageForOtherParty(user as any);
    await setParticipantLanguagePreference(callId, participantId, language);
    participantTokens[participantId] = await issueAccessToken(callId, {
      userId: participantId,
      displayName: (user as any)?.displayName?.trim() || (user as any)?.username || participantId,
      language,
      translationMode: conferenceTranslationActive ? "voice" : "off",
      role: "caller",
    });
    await sendIncomingCallPush(participantId, {
      callId,
      callerId: params.hostId,
      callType,
      callerName: params.title || (hostUser as any)?.displayName?.trim() || (hostUser as any)?.username,
    });
  }

  if (conferenceTranslationActive) {
    const botToken = await issueBotToken(callId);
    spawnTranslatorBot(callId, botToken).catch((err) => {
      logger.error("SmartCallRouter", `Failed to spawn translator bot for call ${callId}: ${String(err)}`);
    });
  }
  const participantOrganizations = await Promise.all(
    params.participantIds.map(async (participantId) => {
      const numericId = Number(participantId);
      if (!Number.isFinite(numericId)) {
        return null;
      }
      const user = await storage.getUser(numericId);
      return user?.organizationId ?? null;
    }),
  );

  await redisClient().set(`call_metadata:${callId}:caller`, params.hostId, "EX", 7200);

  await storeSmartCall({
    callId,
    joinMethod: "conference",
    status: SMART_CALL_STATE.CREATED,
    callerId: params.hostId,
    callerOrganizationId: hostUser?.organizationId ?? null,
    callerNumber: hostUser?.phone ?? null,
    calleeIdentifier: params.participantIds.join(","),
    callType,
    callerLanguage: hostLanguage,
    livekitUrl: process.env.LIVEKIT_URL ?? null,
    languageDetectionActive: true,
    estimatedRateInrPerMin: planRateInrPerMin,
    createdAt: nowIso(),
    provider: "conference",
    metadata: {
      participantIds: params.participantIds,
      participantOrganizations,
      title: params.title ?? null,
      translationActive: conferenceTranslationActive,
      ...(params.extraMetadata ?? {}),
    },
  });
  const createdConference = await getSmartCall(callId);
  if (createdConference) {
    emitStructuredCallEvent("call_created", createdConference, {
      requestedJoinMethod: "conference",
      translationEnabled: false,
    });
  }

  await updateSmartCallStatus(callId, SMART_CALL_STATE.RINGING, {
    participantIds: params.participantIds,
  });

  return {
    callId,
    joinMethod: "conference",
    callerIdentityMode: "app_identity",
    livekitUrl: process.env.LIVEKIT_URL,
    livekitToken: hostToken,
    estimatedRateInrPerMin: planRateInrPerMin,
    languageDetectionActive: false,
    participantTokens,
  };
}

export async function activatePstnFallback(callId: string, input: {
  callerNumber: string;
  calleePhoneNumber: string;
}): Promise<{ callId: string; pstnCallId: string; providerStatus: string }> {
  const current = await getSmartCall(callId);
  if (!current) {
    throw new Error("SESSION_NOT_FOUND");
  }

  if (current.joinMethod === "app_to_pstn" && current.pstnCallId) {
    return {
      callId,
      pstnCallId: current.pstnCallId,
      providerStatus: "already_active",
    };
  }

  const orgOutboundFallback = await resolveOrgOutboundCallerId(current.callerOrganizationId ?? null);
  const normalizedCallerNumber = normalizePhoneNumber(input.callerNumber);
  const callerOwnNumberAllowed = Boolean(normalizedCallerNumber);
  const effectiveCallerNumber = orgOutboundFallback || (callerOwnNumberAllowed ? normalizedCallerNumber : "");
  const callerIdentityMode: CallerIdentityMode = resolveCallerIdentityMode({
    joinMethod: "app_to_pstn",
    organizationCallerId: orgOutboundFallback,
    callerVerifiedNumber: normalizedCallerNumber,
    callerPhoneVerified: callerOwnNumberAllowed,
  });
  if (!isPSTNAvailable()) {
    throw new Error("PSTN_NOT_CONFIGURED");
  }
  if (!process.env.APP_BASE_URL?.trim()) {
    throw new Error("APP_BASE_URL_REQUIRED_FOR_PSTN_WEBHOOKS");
  }
  if (!process.env.LIVEKIT_SIP_DOMAIN?.trim()) {
    throw new Error("LIVEKIT_SIP_DOMAIN_REQUIRED_FOR_PSTN");
  }

  // This is a SECOND, independent outbound-PSTN-dialing path (distinct from
  // initiateCallLocked's app_to_pstn branch) — reachable externally via
  // API-key-authenticated integration routes (communication-api-routes.ts,
  // jago-integration-routes.ts, secplus-integration-routes.ts). An earlier
  // pass added toll-fraud detection only to initiateCallLocked and missed
  // this path entirely, leaving a live, externally-reachable bypass of
  // velocity/premium-destination checking. Fixed by applying the identical
  // check here.
  const fraudCheck = await checkOutboundCallFraud({
    organizationId: current.callerOrganizationId ?? null,
    userId: Number.isFinite(Number(current.callerId)) ? Number(current.callerId) : null,
    callerIdentity: current.callerId,
    calleeNumber: input.calleePhoneNumber,
  });
  if (fraudCheck.blocked) {
    throw new Error(`FRAUD_CHECK_BLOCKED:${fraudCheck.reason}`);
  }

  const pstnProvider = getPSTNProvider();
  const pstnResult = await pstnProvider.initiateCall({
    to: input.calleePhoneNumber,
    from: effectiveCallerNumber || process.env.MSG91_VOICE_CALLER_ID || "",
    sipUri: buildLiveKitSipUri(callId),
    callbackUrl: `${process.env.APP_BASE_URL}/api/pstn/status`,
    internalCallId: callId,
    metadata: { callerId: current.callerId },
    timeoutSeconds: 30,
  });

  await mutateSmartCall(callId, (record) => ({
    ...record,
    joinMethod: "app_to_pstn",
    provider: pstnProvider.name === "twilio" ? "msg91_sip" : "msg91_sip",
    calleeIdentifier: input.calleePhoneNumber,
    pstnCallId: pstnResult.providerCallId,
    lastProviderEventAt: nowIso(),
    metadata: {
      ...(record.metadata || {}),
      callerIdentityMode,
      pstnFallbackActivated: true,
      pstnProvider: pstnProvider.name,
    },
  }));

  await updateSmartCallStatus(callId, SMART_CALL_STATE.RINGING, {
    pstnCallId: pstnResult.providerCallId,
    calleeIdentifier: input.calleePhoneNumber,
    providerStatus: pstnResult.status,
  });

  return {
    callId,
    pstnCallId: pstnResult.providerCallId,
    providerStatus: pstnResult.status,
  };
}

export async function endCall(callId: string, reason = "completed"): Promise<{
  totalCostInr: number;
  translationMinutes: number;
  relayOnlyMinutes: number;
}> {
  const existing = await getSmartCall(callId).catch(() => null);
  if (existing && isTerminalSmartCallState(existing.status)) {
    return {
      totalCostInr: Number(existing.metadata?.totalCostInr || 0),
      translationMinutes: Number(existing.metadata?.translationMinutes || 0),
      relayOnlyMinutes: Number(existing.metadata?.relayOnlyMinutes || 0),
    };
  }

  // Pull the rings first: the status only turns terminal after the bot,
  // room and billing steps below, and nobody should be rung meanwhile.
  // (updateSmartCallStatus emits this again once the status is terminal.)
  smartCallEvents.emit("call_terminal", { callId, status: "ending" });

  try {
    const mod: any = await import("../../translator-bot").catch((err) => {
      logger.debug("SmartCallRouter", `translator-bot optional module not loaded: ${String(err)}`);
      return {};
    });
    if (typeof mod.stopBotWorker === "function") {
      await mod.stopBotWorker(callId);
    }
  } catch (error) {
    logger.warn("SmartCallRouter", `bot worker stop failed: ${String(error)}`);
  }

  const callerId = await redisClient().get(`call_metadata:${callId}:caller`);
  if (callerId) {
    await redisClient().del(`user:active_call:${callerId}`);
  }
  await redisClient().del(`call_metadata:${callId}:caller`);

  // Mirrors the caller-lock release above — set by pstn/inbound.ts's
  // callee-side double-booking guard for inbound PSTN calls. A no-op for
  // outbound/app-to-app calls, which never set this key.
  const calleeId = await redisClient().get(`call_metadata:${callId}:callee`);
  if (calleeId) {
    await redisClient().del(`user:active_call:${calleeId}`);
  }
  await redisClient().del(`call_metadata:${callId}:callee`);

  // A LiveKit API blip must not stop the call from ending: billing and the
  // call record below still have to be finalised. An undeleted room empties
  // on its own once the apps leave.
  await endCallRoom(callId).catch((error) => {
    logger.warn("SmartCallRouter", `room cleanup failed while ending ${callId}: ${String(error)}`);
  });
  const terminationReasons = new Set([
    "insufficient_balance",
    "INSUFFICIENT_BALANCE",
    "CREDIT_LIMIT_EXCEEDED",
    "DAILY_USAGE_LIMIT_REACHED",
    "MAX_DURATION_REACHED",
    "BILLING_RUNTIME_FAILURE",
  ]);
  const finalBillingStatus = reason === "failed"
    || String(reason || "").toUpperCase() === "PROVIDER_TIMEOUT"
    ? "failed"
    : terminationReasons.has(reason)
      ? "ended"
      : "completed";
  const strictBilling = await BillingEngine.finalizeCallSession(callId, finalBillingStatus).catch((error) => {
    logger.warn("SmartCallRouter", `strict billing finalize failed for ${callId}: ${String(error)}`);
    return null;
  });
  const billing = await finalizeCallBilling(callId);
  const totalCostInr = strictBilling ? strictBilling.totalCostPaise / 100 : billing.totalCostInr;
  let finalCallState: SmartCallState = SMART_CALL_STATE.ENDED;
  const normalizedReason = String(reason || "").trim().toLowerCase();
  if (finalBillingStatus === "failed") {
    finalCallState = SMART_CALL_STATE.FAILED;
  } else if (normalizedReason.includes("provider_timeout")) {
    finalCallState = SMART_CALL_STATE.FAILED;
  } else if (normalizedReason.includes("busy")) {
    finalCallState = SMART_CALL_STATE.BUSY;
  } else if (normalizedReason.includes("missed") || normalizedReason.includes("no-answer")) {
    finalCallState = SMART_CALL_STATE.MISSED;
  } else if (normalizedReason.includes("cancel") || normalizedReason.includes("reject")) {
    finalCallState = SMART_CALL_STATE.CANCELLED;
  }

  const updatedCall = await updateSmartCallStatus(callId, finalCallState, {
    totalCostInr,
    endReason: reason,
    translationMinutes: billing.translationMinutes,
    relayOnlyMinutes: billing.relayOnlyMinutes,
    prepaidDebitPaise: strictBilling?.prepaidDebitPaise ?? null,
    postpaidAccrualPaise: strictBilling?.postpaidAccrualPaise ?? null,
    billingDurationSeconds: strictBilling?.durationSeconds ?? null,
  });

  // A business-initiated call: connected or not counts for call permission (WhatsApp rules).
  void import("../messaging/call-permissions").then((m) => m.settleBusinessCall(callId,
    existing?.status === SMART_CALL_STATE.ANSWERED || existing?.status === SMART_CALL_STATE.ACTIVE || Number(strictBilling?.durationSeconds ?? 0) > 0,
  )).catch((error) => logger.warn("SmartCallRouter", `call permission settle failed for ${callId}: ${String(error)}`));

  // ── PERSIST TO POSTGRESQL (non-blocking, never fails call teardown) ──
  if (updatedCall) {
    logger.info("SmartCallBilling", "billing_stopped", {
      callId,
      reason,
      joinMethod: updatedCall.joinMethod,
      callerIdentityMode: updatedCall.metadata?.callerIdentityMode ?? null,
      durationSeconds: strictBilling?.durationSeconds ?? null,
      totalCostInr,
      prepaidDebitPaise: strictBilling?.prepaidDebitPaise ?? null,
      postpaidAccrualPaise: strictBilling?.postpaidAccrualPaise ?? null,
    });
    smartCallEvents.emit("billing_stopped", {
      callId,
      reason,
      totalCostInr,
    });
    emitStructuredCallEvent("call_ended", updatedCall, {
      reason,
      totalCostInr,
      translationMinutes: billing.translationMinutes,
      relayOnlyMinutes: billing.relayOnlyMinutes,
      durationSeconds: strictBilling?.durationSeconds ?? null,
      previousStatus: existing?.status ?? null,
    });
    persistCompletedCall({
      callId: updatedCall.callId,
      joinMethod: updatedCall.joinMethod as "app_to_app" | "app_to_pstn" | "conference",
      callerId: updatedCall.callerId,
      callerUserId: Number.isInteger(Number(updatedCall.callerId)) ? Number(updatedCall.callerId) : null,
      callerOrganizationId: updatedCall.callerOrganizationId ?? null,
      callerNumber: updatedCall.callerNumber ?? null,
      calleeIdentifier: updatedCall.calleeIdentifier,
      calleeUserId: updatedCall.calleeUserId ?? null,
      calleeOrganizationId: updatedCall.calleeOrganizationId ?? null,
      callType: (updatedCall.callType as "voice" | "video") || "voice",
      callerLanguage: updatedCall.callerLanguage || "auto",
      calleeLanguage: updatedCall.calleeLanguage ?? null,
      translationEnabled: updatedCall.languageDetectionActive,
      livekitUrl: updatedCall.livekitUrl ?? null,
      status: updatedCall.status,
      createdAt: updatedCall.createdAt,
      connectedAt: updatedCall.connectedAt ?? null,
      endedAt: updatedCall.endedAt ?? null,
      totalCostInr,
      translationMinutes: billing.translationMinutes,
      relayOnlyMinutes: billing.relayOnlyMinutes,
      metadata: updatedCall.metadata as Record<string, unknown> | undefined,
    }).catch((err) => {
      logger.warn("SmartCallRouter", `DB persistence failed for ${callId}: ${String(err)}`);
    });
  }

  return {
    totalCostInr,
    translationMinutes: billing.translationMinutes,
    relayOnlyMinutes: billing.relayOnlyMinutes,
  };
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Public alias for resolveCallee used by the transfer endpoint */
export async function resolveCalleeForTransfer(identifier: string): Promise<{
  hasApp: boolean;
  userId?: string;
  phoneNumber?: string;
}> {
  return resolveCallee(identifier);
}

/**
 * Lets one more person into a group call that is still going (used by call
 * links). Adds them to the call's people list, so they can hang up / see the
 * call, and gives them their own room pass. Null when the call has ended.
 */
export async function addConferenceParticipant(callId: string, userId: string): Promise<{
  callId: string;
  livekitUrl?: string;
  livekitToken: string;
  callType: "voice" | "video";
  title: string | null;
} | null> {
  const record = await getSmartCall(callId);
  if (!record || record.joinMethod !== "conference") return null;
  const state = normalizeSmartCallState(record.status);
  if (!state || !isActiveSmartCallState(state)) return null;
  const user = Number.isFinite(Number(userId)) ? await storage.getUser(Number(userId)) : undefined;
  const language = languageForOtherParty(user as any);
  const joined = await mutateSmartCall(callId, (current) => {
    const ids = Array.isArray(current.metadata?.participantIds) ? (current.metadata!.participantIds as string[]) : [];
    if (ids.includes(userId) || current.callerId === userId) return current;
    // Re-checked on the latest record: no new person on a call that just ended.
    const latest = normalizeSmartCallState(current.status);
    if (!latest || !isActiveSmartCallState(latest)) return current;
    return { ...current, metadata: { ...(current.metadata || {}), participantIds: [...ids, userId] } };
  });
  const joinedState = normalizeSmartCallState(joined?.status);
  if (!joined || !joinedState || !isActiveSmartCallState(joinedState)) return null; // ended meanwhile: no room pass
  await setParticipantLanguagePreference(callId, userId, language);
  const token = await issueAccessToken(callId, {
    userId,
    displayName: (user as any)?.displayName?.trim() || (user as any)?.username || userId,
    language,
    translationMode: record.metadata?.translationActive ? "voice" : "off",
    role: "caller",
  });
  return {
    callId,
    livekitUrl: process.env.LIVEKIT_URL,
    livekitToken: token,
    callType: record.callType === "video" ? "video" : "voice",
    title: (record.metadata?.title as string | null) ?? null,
  };
}

/** Returns true when callId is a smart-call and its state is currently active/ringing/answered */
export async function isActiveSmartCall(callId: string): Promise<boolean> {
  if (!isSmartCallId(callId)) return false;
  const record = await getSmartCall(callId);
  if (!record) return false;
  const state = normalizeSmartCallState(record.status);
  return !!state && isActiveSmartCallState(state);
}
