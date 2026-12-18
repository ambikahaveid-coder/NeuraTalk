/**
 * The incoming-call event stream (GET /api/calls/incoming/stream).
 *
 * - One stream = one listener set; nothing is subscribed twice.
 * - A ring is written only while the call record says it is still ringing,
 *   checked right before writing (a call can end while a ring is on its way).
 * - When a call ends, open streams get `event: call-ended` (here directly,
 *   on other instances through Redis).
 * - Each user may hold a limited number of open streams across all server
 *   instances (SSE_MAX_CONNECTIONS_PER_USER, default 5). Slots are leases in
 *   Redis renewed by the heartbeat, so a crashed instance's slots expire.
 */
import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import * as svc from "./service";
import { getRedisClient } from "../../redis";
import { logger } from "../../observability";
import { subscribeToRemoteIncomingCalls, subscribeToRemoteIncomingCallCancels } from "../messaging/realtime";

const HEARTBEAT_MS = 25_000;
// A slot outlives two missed heartbeats, then frees itself.
const LEASE_MS = HEARTBEAT_MS * 3;
const SLOT_KEY_PREFIX = "sse:incoming:conns:";

export function maxStreamsPerUser(): number {
  const n = Number.parseInt(String(process.env.SSE_MAX_CONNECTIONS_PER_USER ?? ""), 10);
  return Number.isFinite(n) && n >= 1 && n <= 50 ? n : 5;
}

const instanceId = randomUUID();

type OpenStream = { userId: string; slot: string; res: Response; close: () => void };
const openStreams = new Map<string, OpenStream>();
// Used only when Redis can't be reached: the limit then holds per instance.
const localSlots = new Map<string, Set<string>>();

// Atomically: drop expired slots, refuse when full, else take one.
const ACQUIRE_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

async function acquireSlot(userId: string, slot: string): Promise<boolean> {
  const now = Date.now();
  try {
    const ok = await getRedisClient().eval(ACQUIRE_LUA, 1, `${SLOT_KEY_PREFIX}${userId}`, now, maxStreamsPerUser(), now + LEASE_MS, slot, LEASE_MS);
    return Number(ok) === 1;
  } catch (error) {
    logger.warn("IncomingStream", `slot check fell back to this instance: ${String(error)}`);
    const mine = localSlots.get(userId) ?? new Set<string>();
    if (mine.size >= maxStreamsPerUser()) return false;
    mine.add(slot);
    localSlots.set(userId, mine);
    return true;
  }
}

async function renewSlot(userId: string, slot: string): Promise<void> {
  try {
    await getRedisClient().multi()
      .zadd(`${SLOT_KEY_PREFIX}${userId}`, Date.now() + LEASE_MS, slot)
      .pexpire(`${SLOT_KEY_PREFIX}${userId}`, LEASE_MS)
      .exec();
  } catch {
    // The lease runs out on its own if Redis stays away.
  }
}

async function releaseSlot(userId: string, slot: string): Promise<void> {
  const mine = localSlots.get(userId);
  if (mine) {
    mine.delete(slot);
    if (mine.size === 0) localSlots.delete(userId);
  }
  try {
    await getRedisClient().zrem(`${SLOT_KEY_PREFIX}${userId}`, slot);
  } catch {
    // Expires with the lease.
  }
}

export async function openIncomingStream(req: Request, res: Response): Promise<void> {
  const userId = String(req.user!.id);
  const slot = `${instanceId}:${randomUUID()}`;

  if (!(await acquireSlot(userId, slot))) {
    res.setHeader("Retry-After", "30");
    res.status(429).json({
      code: "SSE_CONNECTION_LIMIT",
      message: "Too many open call-alert connections for this account. Close another tab and try again.",
      limit: maxStreamsPerUser(),
    });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-store");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // disable nginx buffering
  res.flushHeaders();

  let closed = false;
  const sent = new Set<string>();   // rings already written on this stream
  const ended = new Set<string>();  // calls known to be over

  const write = (chunk: string) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(chunk);
    } catch {
      cleanup();
    }
  };

  const deliverRing = async (entry: unknown) => {
    const callId = (entry as { callId?: unknown })?.callId;
    if (typeof callId !== "string" || closed || sent.has(callId) || ended.has(callId)) return;
    const state = await svc.getRingState(callId).catch(() => "unavailable" as const);
    if (state === "over") {
      ended.add(callId);
      return;
    }
    // Can't confirm the call is still ringing (Redis down): don't ring (fail closed).
    if (state === "unavailable") return;
    // The call may have ended while the state was being read.
    if (closed || sent.has(callId) || ended.has(callId)) return;
    sent.add(callId);
    write(`data: ${JSON.stringify({ incoming: entry })}\n\n`);
  };

  const onRing = (entry: unknown) => { void deliverRing(entry); };
  const onCancel = (callId: unknown) => {
    if (typeof callId !== "string" || closed) return;
    ended.add(callId);
    // A named event: older pages (onmessage only) simply ignore it.
    write(`event: call-ended\ndata: ${JSON.stringify({ callId })}\n\n`);
  };

  // Listen first, then read the queue: a ring arriving in between is not
  // lost, and `sent` keeps it from being written twice.
  svc.incomingCallBus.on(`incoming:${userId}`, onRing);
  svc.incomingCallBus.on(`cancel:${userId}`, onCancel);
  const unsubscribeRemoteRings = subscribeToRemoteIncomingCalls(userId, onRing);
  const unsubscribeRemoteCancels = subscribeToRemoteIncomingCallCancels(userId, onCancel);

  const heartbeat = setInterval(() => {
    write(`: heartbeat\n\n`);
    void renewSlot(userId, slot);
  }, HEARTBEAT_MS);

  function cleanup() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    svc.incomingCallBus.off(`incoming:${userId}`, onRing);
    svc.incomingCallBus.off(`cancel:${userId}`, onCancel);
    unsubscribeRemoteRings();
    unsubscribeRemoteCancels();
    openStreams.delete(slot);
    void releaseSlot(userId, slot);
  }

  openStreams.set(slot, {
    userId,
    slot,
    res,
    close: () => {
      write(`event: reconnect\ndata: {}\n\n`);
      cleanup();
      try { res.end(); } catch { /* already gone */ }
    },
  });
  req.on("close", cleanup);
  req.on("error", cleanup);
  res.on("error", cleanup);

  const pending = await svc.popIncomingCall(userId).catch(() => null);
  if (pending) await deliverRing(pending);
  else write(`: connected\n\n`);
}

/** Server shutdown: end every open stream here and free its slot. */
export async function closeAllIncomingStreams(): Promise<number> {
  const streams = Array.from(openStreams.values());
  for (const s of streams) s.close();
  await Promise.allSettled(streams.map((s) => releaseSlot(s.userId, s.slot)));
  return streams.length;
}

/** For tests and diagnostics. */
export function openIncomingStreamCount(): number {
  return openStreams.size;
}
