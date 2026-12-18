/**
 * Short-lived, single-use tickets for opening a live-update stream
 * (incoming calls, personal chats, business inbox / business chat).
 *
 * EventSource can't send an Authorization header, so pages used to put
 * the 14-day login token in the stream URL. Instead a page now asks for a
 * ticket (with its normal Authorization header) and opens the stream with it:
 *   - random 256-bit value, bound to the user, the login session and the
 *     one stream path it was issued for
 *   - valid for SSE_TICKET_TTL_SECONDS (default 30), and only once
 *   - stored only as a SHA-256 hash; the ticket itself is never logged
 * When it is used, the login session is checked again (still exists, not
 * expired), so a ticket can't outlive a logout by more than its few seconds.
 */
import { createHash, randomBytes } from "node:crypto";
import { getRedisClient } from "../../redis";
import { logger } from "../../observability";

const PREFIX = "sse:ticket:";

export const INCOMING_CALLS_STREAM = "/api/calls/incoming/stream";

// The only streams a ticket can be issued for (the same ones EventSource uses).
const STREAM_PATTERNS: RegExp[] = [
  /^\/api\/calls\/incoming\/stream$/,
  /^\/api\/personal-chats\/stream$/,
  /^\/api\/messaging\/business\/[1-9]\d{0,9}\/stream$/,
  /^\/api\/business\/[1-9]\d{0,9}\/conversations\/stream$/,
];

/** The stream path a ticket may be issued for, or null if it isn't a ticketed stream. */
export function ticketStreamPath(path: unknown): string | null {
  if (typeof path !== "string" || path.length > 120) return null;
  return STREAM_PATTERNS.some((p) => p.test(path)) ? path : null;
}

export function ticketTtlSeconds(): number {
  const n = Number.parseInt(String(process.env.SSE_TICKET_TTL_SECONDS ?? ""), 10);
  return Number.isFinite(n) && n >= 5 && n <= 120 ? n : 30;
}

type TicketRecord = { userId: number; sessionId: number; purpose: string; expiresAt: number };

// Only used if Redis can't be reached (then a ticket works on this instance only).
const memoryTickets = new Map<string, TicketRecord>();

const hashOf = (ticket: string) => createHash("sha256").update(ticket).digest("hex");
const TICKET_SHAPE = /^[A-Za-z0-9_-]{43}$/;

// GET and DEL in one step: two requests racing with the same ticket can't both win.
const TAKE_LUA = `
local v = redis.call('GET', KEYS[1])
if v then redis.call('DEL', KEYS[1]) end
return v
`;

export async function issueSseTicket(
  userId: number,
  sessionId: number,
  stream: string = INCOMING_CALLS_STREAM,
): Promise<{ ticket: string; expiresInSeconds: number }> {
  const purpose = ticketStreamPath(stream);
  if (!purpose) throw new Error("Not a ticketed stream");
  const ttl = ticketTtlSeconds();
  const ticket = randomBytes(32).toString("base64url");
  const record: TicketRecord = { userId, sessionId, purpose, expiresAt: Date.now() + ttl * 1000 };
  const key = PREFIX + hashOf(ticket);
  try {
    await getRedisClient().set(key, JSON.stringify(record), "EX", ttl);
  } catch (error) {
    logger.warn("SseTicket", `Redis unavailable, ticket kept on this instance only: ${String(error)}`);
    memoryTickets.set(key, record);
    setTimeout(() => memoryTickets.delete(key), ttl * 1000).unref?.();
  }
  return { ticket, expiresInSeconds: ttl };
}

/**
 * The ticket's user and session, or null (unknown, expired, already used,
 * malformed, or issued for a different stream). Uses it up either way.
 */
export async function consumeSseTicket(
  ticket: unknown,
  stream: string = INCOMING_CALLS_STREAM,
): Promise<{ userId: number; sessionId: number } | null> {
  if (typeof ticket !== "string" || !TICKET_SHAPE.test(ticket)) return null;
  const key = PREFIX + hashOf(ticket);
  let record: TicketRecord | null = null;
  const local = memoryTickets.get(key);
  if (local) {
    memoryTickets.delete(key);
    record = local;
  } else {
    try {
      const raw = await getRedisClient().eval(TAKE_LUA, 1, key);
      record = typeof raw === "string" ? (JSON.parse(raw) as TicketRecord) : null;
    } catch {
      record = null;
    }
  }
  if (!record || record.purpose !== stream || record.expiresAt <= Date.now()) return null;
  if (!Number.isSafeInteger(record.userId) || !Number.isSafeInteger(record.sessionId)) return null;
  return { userId: record.userId, sessionId: record.sessionId };
}
