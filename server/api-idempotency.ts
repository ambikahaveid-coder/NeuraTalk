/**
 * Safe retries for the API key endpoints (Idempotency-Key header), the way
 * Stripe and payment gateways do it.
 *
 * A bank's or hospital's system that times out and sends the same request
 * again must not send the customer two messages (and pay twice). The caller
 * puts a unique Idempotency-Key header on a POST/PUT/PATCH/DELETE; NeuraTalk
 * keeps the first answer for 24 hours:
 *
 *   - same key, same request, finished  → the first answer again (header Idempotent-Replayed: true)
 *   - same key, still running            → 409 IDEMPOTENCY_IN_PROGRESS (retry shortly)
 *   - same key, a DIFFERENT request      → 422 IDEMPOTENCY_KEY_REUSED
 *   - the first try failed on our side (5xx) → nothing kept, a retry runs again
 *
 * Keys are per API key, so two companies can use the same value.
 */
import type { NextFunction, Request, Response } from "express";
import crypto from "crypto";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { logger } from "./observability";

const KEEP_HOURS = 24;
const HEADER_OK = /^[\x21-\x7e]{1,255}$/;
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];

export async function ensureApiIdempotencyTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "api_idempotency" (
      "api_key_id" integer NOT NULL,
      "idem_key" text NOT NULL,
      "request_hash" text NOT NULL,
      "status_code" integer,
      "response" json, -- json (not jsonb) keeps the answer exactly as sent
      "created_at" timestamp NOT NULL DEFAULT now(),
      PRIMARY KEY ("api_key_id", "idem_key")
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "api_idempotency_created" ON "api_idempotency" ("created_at")`);
  // Old answers are let go after 24 hours.
  setInterval(() => {
    db.execute(sql`DELETE FROM api_idempotency WHERE created_at < now() - make_interval(hours => ${KEEP_HOURS})`)
      .catch((e) => logger.warn("Idempotency", "cleanup failed", { error: String(e) }));
  }, 60 * 60_000).unref?.();
}

function requestHash(req: Request): string {
  const path = req.originalUrl.split("?")[0];
  return crypto.createHash("sha256").update(`${req.method} ${path}\n${JSON.stringify(req.body ?? null)}`).digest("hex");
}

/** Runs after the API key is accepted (req.apiKey is set). */
export function apiIdempotency(req: Request, res: Response, next: NextFunction): void {
  const raw = req.headers["idempotency-key"];
  if (!WRITES.has(req.method) || raw === undefined || !req.apiKey) return next();
  const idemKey = Array.isArray(raw) ? raw[0] : raw;
  if (!HEADER_OK.test(idemKey)) {
    res.status(400).json({ success: false, code: "BAD_IDEMPOTENCY_KEY", error: "Idempotency-Key must be 1-255 visible characters, for example a UUID." });
    return;
  }
  const keyId = req.apiKey.id;
  const hash = requestHash(req);

  void (async () => {
    // Claim the key. Only one request with it runs; an old (expired) claim is replaced.
    const claimed = rows(await db.execute(sql`
      INSERT INTO api_idempotency (api_key_id, idem_key, request_hash) VALUES (${keyId}, ${idemKey}, ${hash})
      ON CONFLICT (api_key_id, idem_key) DO UPDATE SET request_hash = EXCLUDED.request_hash, status_code = NULL, response = NULL, created_at = now()
        WHERE api_idempotency.created_at < now() - make_interval(hours => ${KEEP_HOURS})
      RETURNING api_key_id`));

    if (!claimed.length) {
      const [prev] = rows<{ request_hash: string; status_code: number | null; response: unknown }>(await db.execute(sql`
        SELECT request_hash, status_code, response FROM api_idempotency WHERE api_key_id = ${keyId} AND idem_key = ${idemKey}`));
      if (!prev) {
        // Released between our insert and select (the first try failed): run this one.
        return apiIdempotency(req, res, next);
      }
      if (prev.request_hash !== hash) {
        res.status(422).json({ success: false, code: "IDEMPOTENCY_KEY_REUSED", error: "This Idempotency-Key was already used for a different request. Use a new key for a new request." });
        return;
      }
      if (prev.status_code === null) {
        res.setHeader("Retry-After", "2");
        res.status(409).json({ success: false, code: "IDEMPOTENCY_IN_PROGRESS", error: "The first request with this Idempotency-Key is still running. Try again in a moment." });
        return;
      }
      res.setHeader("Idempotent-Replayed", "true");
      res.status(prev.status_code).json(prev.response);
      return;
    }

    // Keep the answer this request gives.
    let body: unknown;
    let captured = false;
    const json = res.json.bind(res);
    res.json = (b: unknown) => { body = b; captured = true; return json(b); };
    let settled = false;
    const settle = (finished: boolean) => {
      if (settled) return;
      settled = true;
      const keep = finished && captured && res.statusCode < 500;
      const work = keep
        ? db.execute(sql`UPDATE api_idempotency SET status_code = ${res.statusCode}, response = ${JSON.stringify(body ?? null)}::json
            WHERE api_key_id = ${keyId} AND idem_key = ${idemKey}`)
        : db.execute(sql`DELETE FROM api_idempotency WHERE api_key_id = ${keyId} AND idem_key = ${idemKey} AND status_code IS NULL`);
      work.catch((e) => logger.warn("Idempotency", "could not save the answer", { error: String(e) }));
    };
    res.on("finish", () => settle(true));
    res.on("close", () => settle(res.writableFinished));
    next();
  })().catch((e) => {
    logger.error("Idempotency", "check failed", e instanceof Error ? e : new Error(String(e)));
    if (!res.headersSent) res.status(500).json({ success: false, error: "Couldn't check the Idempotency-Key. Try again." });
  });
}
