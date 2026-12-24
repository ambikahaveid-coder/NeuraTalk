/**
 * Real service checks for the super-admin Overview and System Health pages.
 *
 * Before, those pages showed "Working"/"Online" whenever an API key was SET
 * (GET /api/health/keys), so SMS showed "Working" while the readiness probe
 * said MSG91 was failing, the database was labelled "Neon" on AWS RDS, and
 * Firebase showed "Offline" while phone login worked. Here every service is
 * actually called (read-only, no cost: list/ping/token endpoints only) with a
 * short timeout, and the answer says what was checked:
 *   working     — the service answered just now
 *   failing     — it is set up but the check failed (detail says how)
 *   key_set     — a key is set but there is no free way to test it here
 *   off         — not set up on this server
 * Results are cached for 60 s so the admin pages cannot hammer providers.
 */
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { getRedisClient } from "./redis";
import { requireAuth, requireRole } from "./role-middleware";
import { isLiveKitConfigured, isLiveKitHealthy } from "./livekit-service";
import { isFirebaseAdminConfigured } from "./firebase-admin";
import { isMSG91Healthy } from "./msg91-service";
import { logger } from "./observability";

export type ServiceState = "working" | "failing" | "key_set" | "off";
export interface ServiceCheck {
  id: string;
  label: string;
  state: ServiceState;
  detail: string;
  latencyMs?: number;
}

const has = (k: string) => Boolean(process.env[k]?.trim());
const TIMEOUT_MS = 4_000;

async function timed(fn: () => Promise<void>): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now();
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS)),
    ]);
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}

async function httpOk(url: string, init: RequestInit = {}): Promise<void> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`answered ${r.status}`);
}

/** Where the database really runs, from its host name (never prints the URL). */
export function describeDatabaseHost(url = process.env.DATABASE_URL || ""): string {
  let host = "";
  try { host = new URL(url).hostname; } catch { return "PostgreSQL"; }
  if (host.endsWith(".rds.amazonaws.com")) {
    const region = host.split(".").at(-4) || "";
    return `PostgreSQL on AWS RDS${region ? ` (${region})` : ""}`;
  }
  if (host.includes("neon.tech")) return "PostgreSQL on Neon";
  if (host === "localhost" || host === "127.0.0.1") return "PostgreSQL on this machine";
  return "PostgreSQL";
}

export async function runServiceChecks(): Promise<ServiceCheck[]> {
  const checks: Array<Promise<ServiceCheck>> = [];
  const add = (p: Promise<ServiceCheck>) => checks.push(p);

  add((async () => {
    const r = await timed(async () => { await db.execute(sql`SELECT 1`); });
    return { id: "database", label: "Database", state: r.ok ? "working" : "failing", latencyMs: r.ms,
      detail: r.ok ? describeDatabaseHost() : `${describeDatabaseHost()}: ${r.error}` };
  })());

  add((async () => {
    if (!has("REDIS_URL")) return { id: "redis", label: "Cache and presence (Redis)", state: "off", detail: "REDIS_URL not set" };
    const r = await timed(async () => { await getRedisClient().ping(); });
    return { id: "redis", label: "Cache and presence (Redis)", state: r.ok ? "working" : "failing", latencyMs: r.ms, detail: r.ok ? "Answered ping" : r.error! };
  })());

  add((async () => {
    if (!isLiveKitConfigured()) return { id: "livekit", label: "Calls (LiveKit)", state: "off", detail: "LiveKit keys not set" };
    const t0 = Date.now();
    const ok = await isLiveKitHealthy();
    return { id: "livekit", label: "Calls (LiveKit)", state: ok ? "working" : "failing", latencyMs: Date.now() - t0,
      detail: ok ? "Call server answered" : "Call server did not answer" };
  })());

  add((async () => {
    if (!has("FIREBASE_SERVICE_ACCOUNT_JSON")) return { id: "firebase", label: "Phone login and push (Firebase)", state: "off", detail: "Firebase service account not set" };
    return { id: "firebase", label: "Phone login and push (Firebase)", state: isFirebaseAdminConfigured() ? "working" : "failing",
      detail: isFirebaseAdminConfigured() ? "Signed in to Firebase at startup" : "Service account is set but sign-in to Firebase failed at startup" };
  })());

  add((async () => {
    const key = process.env.OPENAI_API_KEY || process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
    if (!key) return { id: "openai", label: "AI (chat translation, Neura AI)", state: "off", detail: "OpenAI key not set" };
    const base = (process.env.OPENAI_API_KEY ? "https://api.openai.com/v1" : process.env.AI_INTEGRATIONS_OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    const r = await timed(() => httpOk(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } }));
    return { id: "openai", label: "AI (chat translation, Neura AI)", state: r.ok ? "working" : "failing", latencyMs: r.ms, detail: r.ok ? "Key accepted" : `Key check ${r.error}` };
  })());

  add((async () => {
    const key = process.env.AZURE_SPEECH_KEY, region = process.env.AZURE_SPEECH_REGION;
    if (!key || !region) return { id: "azure_speech", label: "Speech (call listening and voice)", state: "off", detail: "Azure Speech key or region not set" };
    const r = await timed(() => httpOk(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, { method: "POST", headers: { "Ocp-Apim-Subscription-Key": key, "Content-Length": "0" } }));
    return { id: "azure_speech", label: "Speech (call listening and voice)", state: r.ok ? "working" : "failing", latencyMs: r.ms, detail: r.ok ? `Key accepted (${region})` : `Key check ${r.error}` };
  })());

  add((async () => {
    if (!has("AZURE_TRANSLATOR_KEY")) return { id: "azure_translator", label: "Azure Translator (backup)", state: "off", detail: "Not set; AI translation is used" };
    return { id: "azure_translator", label: "Azure Translator (backup)", state: "key_set", detail: "Key set. Testing it would cost a translation, so it is not tested here." };
  })());

  add((async () => {
    const key = process.env.ELEVEN_LABS_API_KEY || process.env.ELEVENLABS_API_KEY;
    if (!key) return { id: "elevenlabs", label: "Own voice (ElevenLabs)", state: "off", detail: "ElevenLabs key not set" };
    const r = await timed(() => httpOk("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key } }));
    return { id: "elevenlabs", label: "Own voice (ElevenLabs)", state: r.ok ? "working" : "failing", latencyMs: r.ms,
      detail: r.ok ? "Key accepted" : `Key check ${r.error}. Calls use the standard AI voice until this works.` };
  })());

  add((async () => {
    if (!has("MSG91_AUTH_KEY")) return { id: "msg91", label: "SMS (MSG91)", state: "off", detail: "MSG91 key not set; SMS is not sent" };
    const t0 = Date.now();
    const ok = await isMSG91Healthy();
    return { id: "msg91", label: "SMS (MSG91)", state: ok ? "working" : "failing", latencyMs: Date.now() - t0,
      detail: ok ? "MSG91 accepted the key" : "MSG91 refused the key or did not answer, so SMS will not be delivered. App login uses Firebase and still works." };
  })());

  add((async () => {
    const set = has("RAZORPAY_KEY_ID") && has("RAZORPAY_KEY_SECRET");
    return { id: "razorpay", label: "Online payments (Razorpay)", state: set ? "key_set" : "off",
      detail: set ? "Keys set (not tested here)" : "Off: payments are recorded by an admin (UPI or bank transfer)" };
  })());

  return Promise.all(checks);
}

let cache: { at: number; checks: ServiceCheck[] } | null = null;

export function registerAdminServiceStatusRoutes(app: Express) {
  app.get("/api/admin/service-status", requireAuth, requireRole("super_admin"), async (req: Request, res: Response) => {
    try {
      const fresh = req.query.fresh === "1";
      if (!cache || fresh || Date.now() - cache.at > 60_000) {
        cache = { at: Date.now(), checks: await runServiceChecks() };
      }
      res.json({ success: true, checkedAt: new Date(cache.at).toISOString(), checks: cache.checks });
    } catch (err) {
      logger.error("AdminServiceStatus", "service checks failed", err as Error);
      res.status(500).json({ success: false, message: "Could not run the service checks" });
    }
  });
}
