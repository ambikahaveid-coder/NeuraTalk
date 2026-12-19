/**
 * Partner (reseller) API — what WhatsApp gives its Business Solution Providers,
 * for NeuraTalk partners' own software:
 *
 *   X-Partner-Key: ntk_ptr_…   (made in the partner panel → Settings → API keys; shown once)
 *
 *   /api/v1/partner/<path>  →  the partner panel's own endpoints, /api/partner/<its id>/<path>,
 *   run as the partner's owner, so every rule of the panel applies (wholesale floor,
 *   wallet checks, NeuraTalk pause, audit log). A key only ever reaches its own partner.
 *
 * Also here:
 *   - business API keys made by the partner for its businesses (to send messages for them,
 *     like a BSP's business token) — active at once, revocable;
 *   - partner webhooks: business.created, business.joined, payment.pending, topup.approved,
 *     earnings.settled — signed with HMAC-SHA256 (X-NeuraTalk-Signature), like business webhooks;
 *   - sign-up link /p/<slug>/join: a business signs up under the partner by itself
 *     (like WhatsApp's Embedded Signup).
 */
import type { Express, NextFunction, Request, Response } from "express";
import { createHash, createHmac, randomBytes } from "crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { AUDIT_ACTION } from "@shared/schema";
import { requireAuth } from "../../role-middleware";
import { createAuditLog } from "../../audit";
import { logger } from "../../observability";
import { createBusinessForPartner, ownsBusiness, PartnerError, requirePartner } from "./partners";

const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const validId = (v: unknown) => Number.isSafeInteger(Number(v)) && Number(v) > 0;
const PREFIX = "/api/v1/partner";

export async function ensurePartnerApiTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "partner_api_keys" (
      "id" serial PRIMARY KEY,
      "partner_id" integer NOT NULL REFERENCES "partners"("id") ON DELETE CASCADE,
      "name" text NOT NULL,
      "key_hash" text NOT NULL UNIQUE,
      "key_prefix" text NOT NULL,
      "status" text NOT NULL DEFAULT 'active',
      "created_by" integer,
      "created_at" timestamp DEFAULT now(),
      "last_used_at" timestamp,
      "revoked_at" timestamp
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "partner_api_keys_partner_idx" ON "partner_api_keys" ("partner_id")`);
  await db.execute(sql`ALTER TABLE "partners" ADD COLUMN IF NOT EXISTS "webhook_url" text`);
  await db.execute(sql`ALTER TABLE "partners" ADD COLUMN IF NOT EXISTS "webhook_secret" text`);
}

// ------------------------------------------------------------------ webhooks

export type PartnerEvent = "business.created" | "business.joined" | "payment.pending" | "topup.approved" | "earnings.settled" | "test";

/** Sends one signed event to the partner's webhook (if set). Never throws; 5 s timeout. */
export async function sendPartnerEvent(partnerId: number, event: PartnerEvent, data: Record<string, unknown>): Promise<{ sent: boolean; status?: number; error?: string }> {
  try {
    const [p] = rows<{ webhook_url: string | null; webhook_secret: string | null }>(await db.execute(sql`SELECT webhook_url, webhook_secret FROM partners WHERE id = ${partnerId}`));
    if (!p?.webhook_url || !p.webhook_secret) return { sent: false, error: "No webhook set" };
    const body = JSON.stringify({ event, partnerId, createdAt: new Date().toISOString(), data });
    const signature = createHmac("sha256", p.webhook_secret).update(body).digest("hex");
    const headers = { "X-NeuraTalk-Signature": signature, "X-NeuraTalk-Event": event, "User-Agent": "NeuraTalk-Webhooks/1.0" };
    if (localTestReceiver(p.webhook_url)) {
      // Local E2E only (see localTestReceiver): plain http to this machine.
      const res = await fetch(p.webhook_url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body, redirect: "manual", signal: AbortSignal.timeout(5000) });
      return { sent: res.ok, status: res.status };
    }
    // Same SSRF guard as business webhooks: https, public addresses only, pinned DNS, no redirects.
    const { postSignedJsonSafely } = await import("../webhooks/service");
    const out = await postSignedJsonSafely(p.webhook_url, body, headers, 5000);
    const sent = out.status !== null && out.status >= 200 && out.status < 300;
    return { sent, status: out.status ?? undefined, error: out.error };
  } catch (error) {
    logger.warn("PartnerWebhook", `partner ${partnerId} ${event}: ${String(error)}`);
    return { sent: false, error: String((error as Error)?.message ?? error).slice(0, 200) };
  }
}

/**
 * A webhook on this machine is allowed only for local end-to-end tests:
 * PARTNER_WEBHOOK_TEST_MODE=true AND the database is on localhost (never prod).
 */
function localTestReceiver(url: string): boolean {
  if (process.env.PARTNER_WEBHOOK_TEST_MODE !== "true") return false;
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(String(process.env.DATABASE_URL ?? ""))) return false;
  return /^http:\/\/127\.0\.0\.1:\d+\//.test(url);
}

/** Fire-and-forget from request handlers. */
export function notifyPartner(partnerId: number | null | undefined, event: PartnerEvent, data: Record<string, unknown>): void {
  if (!partnerId) return;
  void sendPartnerEvent(partnerId, event, data);
}

// ------------------------------------------------------------------ key auth

/** The partner owner as the request's user (partner owners don't belong to a business, so not buildApiActorUser). */
async function partnerActor(userId: number): Promise<Request["user"] | null> {
  const [u] = rows<{ id: number; username: string; display_name: string | null; email: string | null; phone: string | null; role: string; is_active: boolean }>(await db.execute(sql`
    SELECT id, username, display_name, email, phone, role, is_active FROM users WHERE id = ${userId}`));
  if (!u || u.is_active === false) return null;
  return {
    id: u.id, username: u.username, displayName: u.display_name, email: u.email, phone: u.phone, role: u.role,
    organizationId: null, tenantSlug: null, memberRole: null, permissions: [], sessionId: null, sessionScope: "api_key", mfaVerifiedAt: null, organization: null,
  } as unknown as Request["user"];
}

declare module "express-serve-static-core" {
  interface Request { partnerApi?: { partnerId: number; keyId: number } }
}

const buckets = new Map<number, { start: number; n: number }>();
const PER_MINUTE = 120;

async function partnerKeyAuth(req: Request, res: Response): Promise<{ partnerId: number; keyId: number } | null> {
  const raw = String(req.header("x-partner-key") ?? "").trim();
  if (!raw) { res.status(401).json({ success: false, code: "MISSING_PARTNER_KEY", error: "Send your partner API key in the X-Partner-Key header." }); return null; }
  const [k] = rows<{ id: number; partner_id: number; status: string; partner_status: string; pause_reason: string | null }>(await db.execute(sql`
    SELECT k.id, k.partner_id, k.status, p.status AS partner_status, p.pause_reason
    FROM partner_api_keys k JOIN partners p ON p.id = k.partner_id WHERE k.key_hash = ${sha(raw)}`));
  if (!k || k.status !== "active") { res.status(401).json({ success: false, code: "INVALID_PARTNER_KEY", error: "This partner API key is wrong or was revoked." }); return null; }
  const now = Date.now();
  const b = buckets.get(k.id);
  if (!b || now - b.start > 60_000) buckets.set(k.id, { start: now, n: 1 });
  else if (++b.n > PER_MINUTE) {
    res.setHeader("Retry-After", String(Math.ceil((b.start + 60_000 - now) / 1000)));
    res.status(429).json({ success: false, code: "RATE_LIMITED", error: `Up to ${PER_MINUTE} requests a minute per key.` });
    return null;
  }
  await db.execute(sql`UPDATE partner_api_keys SET last_used_at = now() WHERE id = ${k.id}`).catch(() => undefined);
  return { partnerId: k.partner_id, keyId: k.id };
}

type Rule = { method: string; path: RegExp; pattern: string; doc: string };
const R = (method: string, p: string, doc: string): Rule => ({ method, path: new RegExp(`^${p.replace(/:id/g, "\\d+")}$`), pattern: p, doc });

/** Endpoints open to a partner key (everything else stays in the panel). */
export const PARTNER_ROUTES: Rule[] = [
  R("GET", "", "Your partner account: wallet, wholesale and selling prices, earnings, businesses, pending payments, ledger"),
  R("PUT", "/selling-rates", "Your selling prices for all your businesses: { marketingPaise, utilityPaise, otpPaise } (null = wholesale)"),
  R("GET", "/businesses", "Your businesses with balance, plan and last 30 days"),
  R("POST", "/businesses", "Create a business for an owner's mobile number: { name, ownerPhone, ownerName?, category?, city? }"),
  R("GET", "/businesses/:id", "One business: balance, plan, prices, daily messaging limit and quality, usage by day"),
  R("PUT", "/businesses/:id/rates", "This business's own selling prices (null = your standard selling price)"),
  R("POST", "/businesses/:id/transfer", "Give credit from your wallet or take unused credit back: { amountPaise, direction: to_business | from_business }"),
  R("POST", "/businesses/:id/plan", "Start a plan (AI call minutes) for the business, paid from your wallet: { planId }"),
  R("POST", "/businesses/:id/pause", "Pause or resume the business: { paused, reason }"),
  R("GET", "/businesses/:id/api-keys", "The business's API keys"),
  R("POST", "/businesses/:id/api-keys", "Make an API key for the business (send messages for it via /api/v1/me and /api/v1/messaging). Shown once"),
  R("DELETE", "/businesses/:id/api-keys/:id", "Revoke a business API key"),
  R("POST", "/payments/:id/approve", "Confirm a business's payment to you (credit moves from your wallet)"),
  R("POST", "/payments/:id/reject", "Mark a business's payment as not received: { reason }"),
  R("POST", "/topups", "Tell NeuraTalk you paid for wholesale credit: { amountPaise, method, paymentReference }"),
  R("PUT", "/webhook", "Set your webhook address: { url } (https). Returns the signing secret once"),
  R("POST", "/webhook/test", "Send a test event to your webhook"),
];

/** Register before the partner panel routes. */
export function registerPartnerApiBridge(app: Express): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path !== PREFIX && !req.path.startsWith(`${PREFIX}/`)) return next();
    if (req.user) req.user = undefined; // a key decides the partner, never a session
    const sub = req.path.slice(PREFIX.length).replace(/\/$/, "");
    if (sub === "/endpoints" && req.method === "GET") {
      return res.json({ success: true, docs: "https://neuratalk.in/api-docs", endpoints: PARTNER_ROUTES.map((r) => ({ method: r.method, path: PREFIX + r.pattern, description: r.doc })) });
    }
    const rule = PARTNER_ROUTES.find((r) => r.method === req.method && r.path.test(sub));
    if (!rule) return res.status(404).json({ success: false, code: "NOT_AN_API_ENDPOINT", error: `${req.method} ${PREFIX}${sub} is not part of the partner API. GET ${PREFIX}/endpoints lists them.` });
    void (async () => {
      try {
        const key = await partnerKeyAuth(req, res);
        if (!key) return;
        const [owner] = rows<{ user_id: number }>(await db.execute(sql`
          SELECT user_id FROM partner_members WHERE partner_id = ${key.partnerId} AND role = 'owner' ORDER BY created_at LIMIT 1`));
        const actor = owner ? await partnerActor(owner.user_id) : null;
        if (!actor) return res.status(403).json({ success: false, error: "This partner has no active owner account." });
        req.user = actor;
        req.partnerApi = key;
        const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
        req.url = `/api/partner/${key.partnerId}${sub}${query}`;
        next();
      } catch (error) {
        logger.error("PartnerApi", "bridge failed", error instanceof Error ? error : new Error(String(error)));
        res.status(500).json({ success: false, error: "Couldn't process the request." });
      }
    })();
  });
}

// ------------------------------------------------------------------ routes

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof PartnerError) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
  logger.error("PartnerApi", fallback, error instanceof Error ? error : new Error(String(error)));
  return res.status(500).json({ success: false, error: fallback });
}

/** Panel-only: keys can't make or revoke keys (a leaked key can't lock the partner out). */
function sessionOnly(req: Request, res: Response, next: NextFunction) {
  if (req.partnerApi) return res.status(403).json({ success: false, code: "PANEL_ONLY", error: "Manage partner API keys in the partner panel." });
  next();
}

export function registerPartnerApiRoutes(app: Express): void {
  const member = [requireAuth, requirePartner("member")];
  const owner = [requireAuth, requirePartner("owner")];
  const base = "/api/partner/:partnerId";

  // Businesses list (also inside GET base, but handy on its own for software).
  app.get(`${base}/businesses`, ...member, async (req: Request, res: Response) => {
    try {
      const list = rows<Record<string, unknown>>(await db.execute(sql`
        SELECT o.id, o.name, o.status, o.phone, o.created_at, coalesce(a.wallet_balance_paise, 0) AS balance, coalesce(a.is_blocked, false) AS blocked, a.blocked_reason,
          (SELECT coalesce(sum(u.amount_paise), 0) FROM business_message_usage_daily u WHERE u.business_id = o.id AND u.day > (now() AT TIME ZONE 'Asia/Kolkata')::date - 30) AS spent30,
          (SELECT coalesce(sum(u.messages), 0) FROM business_message_usage_daily u WHERE u.business_id = o.id AND u.day > (now() AT TIME ZONE 'Asia/Kolkata')::date - 30) AS messages30
        FROM partner_businesses pb JOIN organizations o ON o.id = pb.business_id LEFT JOIN billing_accounts a ON a.organization_id = o.id
        WHERE pb.partner_id = ${Number(req.params.partnerId)} ORDER BY o.name`));
      res.json({ success: true, businesses: list.map((b) => ({ id: b.id, name: b.name, status: b.status, phone: b.phone, createdAt: b.created_at, balancePaise: Number(b.balance), blocked: Boolean(b.blocked), blockedReason: b.blocked_reason ?? null, spent30Paise: Number(b.spent30), messages30: Number(b.messages30) })) });
    } catch (error) { return fail(res, error, "Couldn't load the businesses."); }
  });

  app.get(`${base}/businesses/:businessId`, ...member, async (req: Request, res: Response) => {
    const partnerId = Number(req.params.partnerId), businessId = Number(req.params.businessId);
    if (!validId(businessId) || !(await ownsBusiness(partnerId, businessId))) return res.status(404).json({ success: false, error: "Business not found." });
    try {
      const [o] = rows<Record<string, unknown>>(await db.execute(sql`
        SELECT o.id, o.name, o.status, o.phone, o.verified_at, o.created_at, coalesce(a.wallet_balance_paise, 0) AS balance, coalesce(a.is_blocked, false) AS blocked, a.blocked_reason
        FROM organizations o LEFT JOIN billing_accounts a ON a.organization_id = o.id WHERE o.id = ${businessId}`));
      const usage = rows<{ day: string; category: string; messages: number; amount_paise: number }>(await db.execute(sql`
        SELECT to_char(day, 'YYYY-MM-DD') AS day, category, messages, amount_paise FROM business_message_usage_daily
        WHERE business_id = ${businessId} AND day > (now() AT TIME ZONE 'Asia/Kolkata')::date - 30 ORDER BY day DESC, category`));
      const { getMessagePricesFor } = await import("../messaging/pricing");
      const { getAccountHealth } = await import("../messaging/account-health");
      const { currentPlan } = await import("../billing/message-credits");
      const [prices, health, plan] = await Promise.all([getMessagePricesFor(businessId), getAccountHealth(businessId).catch(() => null), currentPlan(businessId).catch(() => null)]);
      res.json({
        success: true,
        business: {
          id: o.id, name: o.name, status: o.status, phone: o.phone, verified: Boolean(o.verified_at), createdAt: o.created_at,
          balancePaise: Number(o.balance), blocked: Boolean(o.blocked), blockedReason: o.blocked_reason ?? null,
          prices: { marketingPaise: prices.marketingPaise, utilityPaise: prices.utilityPaise, otpPaise: prices.otpPaise, servicePaise: prices.servicePaise, freeServicePerMonth: prices.freeServicePerMonth },
          plan,
          messaging: health ? { quality: health.quality, dailyLimit: health.effectiveLimit, usedLast24h: health.usedLast24h, restricted: Boolean(health.restriction) } : null,
          usage: usage.map((u) => ({ day: u.day, category: u.category, messages: Number(u.messages), amountPaise: Number(u.amount_paise) })),
        },
      });
    } catch (error) { return fail(res, error, "Couldn't load the business."); }
  });

  // Business API keys made by the partner (active at once; the partner is NeuraTalk-approved).
  app.get(`${base}/businesses/:businessId/api-keys`, ...member, async (req: Request, res: Response) => {
    const partnerId = Number(req.params.partnerId), businessId = Number(req.params.businessId);
    if (!validId(businessId) || !(await ownsBusiness(partnerId, businessId))) return res.status(404).json({ success: false, error: "Business not found." });
    const keys = rows<Record<string, unknown>>(await db.execute(sql`
      SELECT id, name, key_prefix, status, permissions, last_used_at, created_at FROM enterprise_api_keys
      WHERE organization_id = ${businessId} ORDER BY created_at DESC LIMIT 50`));
    res.json({ success: true, keys: keys.map((k) => ({ id: k.id, name: k.name, keyPrefix: k.key_prefix, status: k.status, permissions: k.permissions, lastUsedAt: k.last_used_at, createdAt: k.created_at })) });
  });
  app.post(`${base}/businesses/:businessId/api-keys`, ...owner, async (req: Request, res: Response) => {
    const partnerId = Number(req.params.partnerId), businessId = Number(req.params.businessId);
    if (!validId(businessId) || !(await ownsBusiness(partnerId, businessId))) return res.status(404).json({ success: false, error: "Business not found." });
    const name = z.string().trim().min(2).max(80).safeParse(req.body?.name ?? "Partner API key");
    if (!name.success) return res.status(400).json({ success: false, error: "Give the key a name (2–80 characters)." });
    const rawKey = "ntk_ent_" + randomBytes(20).toString("hex");
    const [created] = rows<{ id: number }>(await db.execute(sql`
      INSERT INTO enterprise_api_keys (organization_id, key_hash, key_prefix, name, status, permissions, rate_limit_per_minute, daily_quota, usage_count, usage_today)
      VALUES (${businessId}, ${sha(rawKey)}, ${rawKey.substring(0, 16)}, ${`${name.data} (partner #${partnerId})`}, 'active', ${JSON.stringify(["messages:send", "business:api"])}::jsonb, 300, NULL, 0, 0)
      RETURNING id`));
    await createAuditLog({ userId: req.user!.id, organizationId: businessId, action: AUDIT_ACTION.CREATE as never, entityType: "api_key", entityId: created.id, newValue: { by: "partner", partnerId, viaApi: Boolean(req.partnerApi) } });
    res.status(201).json({ success: true, key: rawKey, keyId: created.id, keyPrefix: rawKey.substring(0, 16), message: "Save this key now; it is not shown again. Use it as X-API-Key for /api/v1/me and /api/v1/messaging." });
  });
  app.delete(`${base}/businesses/:businessId/api-keys/:keyId`, ...owner, async (req: Request, res: Response) => {
    const partnerId = Number(req.params.partnerId), businessId = Number(req.params.businessId);
    if (!validId(businessId) || !(await ownsBusiness(partnerId, businessId))) return res.status(404).json({ success: false, error: "Business not found." });
    const done = rows<{ id: number }>(await db.execute(sql`
      UPDATE enterprise_api_keys SET status = 'revoked' WHERE id = ${Number(req.params.keyId)} AND organization_id = ${businessId} RETURNING id`));
    if (!done.length) return res.status(404).json({ success: false, error: "Key not found." });
    await createAuditLog({ userId: req.user!.id, organizationId: businessId, action: AUDIT_ACTION.UPDATE as never, entityType: "api_key", entityId: done[0].id, newValue: { status: "revoked", by: "partner", partnerId } });
    res.json({ success: true });
  });

  // Partner API keys (panel only).
  app.get(`${base}/api-keys`, ...member, async (req: Request, res: Response) => {
    const keys = rows<Record<string, unknown>>(await db.execute(sql`
      SELECT id, name, key_prefix, status, last_used_at, created_at FROM partner_api_keys WHERE partner_id = ${Number(req.params.partnerId)} ORDER BY created_at DESC`));
    res.json({ success: true, keys: keys.map((k) => ({ id: k.id, name: k.name, keyPrefix: k.key_prefix, status: k.status, lastUsedAt: k.last_used_at, createdAt: k.created_at })) });
  });
  app.post(`${base}/api-keys`, sessionOnly, ...owner, async (req: Request, res: Response) => {
    const partnerId = Number(req.params.partnerId);
    const name = z.string().trim().min(2).max(80).safeParse(req.body?.name ?? "");
    if (!name.success) return res.status(400).json({ success: false, error: "Give the key a name, e.g. \"Our CRM\"." });
    const [{ n }] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM partner_api_keys WHERE partner_id = ${partnerId} AND status = 'active'`));
    if (n >= 10) return res.status(400).json({ success: false, error: "Up to 10 active keys. Revoke one first." });
    const raw = "ntk_ptr_" + randomBytes(24).toString("hex");
    const [k] = rows<{ id: number }>(await db.execute(sql`
      INSERT INTO partner_api_keys (partner_id, name, key_hash, key_prefix, created_by) VALUES (${partnerId}, ${name.data}, ${sha(raw)}, ${raw.slice(0, 16)}, ${req.user!.id}) RETURNING id`));
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.CREATE as never, entityType: "partner_api_key", entityId: k.id, newValue: { partnerId, name: name.data } });
    res.status(201).json({ success: true, key: raw, keyId: k.id, keyPrefix: raw.slice(0, 16), message: "Save this key now; it is not shown again. Send it as X-Partner-Key." });
  });
  app.delete(`${base}/api-keys/:keyId`, sessionOnly, ...owner, async (req: Request, res: Response) => {
    const done = rows<{ id: number }>(await db.execute(sql`
      UPDATE partner_api_keys SET status = 'revoked', revoked_at = now() WHERE id = ${Number(req.params.keyId)} AND partner_id = ${Number(req.params.partnerId)} AND status = 'active' RETURNING id`));
    if (!done.length) return res.status(404).json({ success: false, error: "Key not found." });
    res.json({ success: true });
  });

  // Webhook.
  app.get(`${base}/webhook`, ...member, async (req: Request, res: Response) => {
    const [p] = rows<{ webhook_url: string | null }>(await db.execute(sql`SELECT webhook_url FROM partners WHERE id = ${Number(req.params.partnerId)}`));
    res.json({ success: true, url: p?.webhook_url ?? null, events: ["business.created", "business.joined", "payment.pending", "topup.approved", "earnings.settled"] });
  });
  app.put(`${base}/webhook`, ...owner, async (req: Request, res: Response) => {
    const partnerId = Number(req.params.partnerId);
    const url = z.string().trim().url().max(500).refine((u) => u.startsWith("https://") || localTestReceiver(u), "Use an https:// address").nullable().safeParse(req.body?.url ?? null);
    if (!url.success) return res.status(400).json({ success: false, error: url.error.issues[0]?.message ?? "Use an https:// address." });
    if (url.data && !localTestReceiver(url.data)) {
      // Refuse internal addresses up front (localhost, private networks, cloud metadata), like business webhooks.
      const { assertWebhookUrlIsSafe } = await import("../webhooks/service");
      try { await assertWebhookUrlIsSafe(url.data); } catch {
        return res.status(400).json({ success: false, code: "WEBHOOK_URL_NOT_ALLOWED", error: "Use a public https:// address of your server (not a private or local address)." });
      }
    }
    if (url.data === null) {
      await db.execute(sql`UPDATE partners SET webhook_url = NULL, webhook_secret = NULL WHERE id = ${partnerId}`);
      return res.json({ success: true, url: null });
    }
    const secret = "whsec_" + randomBytes(24).toString("hex");
    await db.execute(sql`UPDATE partners SET webhook_url = ${url.data}, webhook_secret = ${secret}, updated_at = now() WHERE id = ${partnerId}`);
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.SETTINGS_CHANGE as never, entityType: "partner_webhook", entityId: partnerId, newValue: { url: url.data } });
    res.json({ success: true, url: url.data, secret, message: "Save the secret; it is not shown again. Check X-NeuraTalk-Signature = HMAC-SHA256(secret, raw body)." });
  });
  app.post(`${base}/webhook/test`, ...owner, async (req: Request, res: Response) => {
    const out = await sendPartnerEvent(Number(req.params.partnerId), "test", { hello: "from NeuraTalk" });
    res.status(out.sent ? 200 : 502).json({ success: out.sent, ...out });
  });

  // Sign-up link: a signed-in person starts their business under this partner (/p/<slug>/join).
  app.post("/api/partners/:slug/join", requireAuth, async (req: Request, res: Response) => {
    const parsed = z.object({
      name: z.string().trim().min(2, "Business name is too short").max(80),
      category: z.string().trim().max(60).optional(),
      city: z.string().trim().max(60).optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? "Check the details." });
    const [p] = rows<{ id: number; status: string; brand_name: string }>(await db.execute(sql`SELECT id, status, brand_name FROM partners WHERE slug = ${String(req.params.slug).toLowerCase()}`));
    if (!p || p.status !== "active") return res.status(404).json({ success: false, error: "This partner page isn't active." });
    const [u] = rows<{ phone: string | null; display_name: string | null; organization_id: number | null }>(await db.execute(sql`SELECT phone, display_name, organization_id FROM users WHERE id = ${req.user!.id}`));
    if (u?.organization_id) return res.status(409).json({ success: false, code: "ALREADY_A_BUSINESS", error: "Your number already runs a business on NeuraTalk." });
    if (!u?.phone) return res.status(400).json({ success: false, error: "Sign in with your mobile number first." });
    try {
      const created = await createBusinessForPartner(p.id, { ...parsed.data, ownerPhone: u.phone, ownerName: u.display_name ?? undefined }, req.user!.id);
      notifyPartner(p.id, "business.joined", { businessId: created.id, name: created.name, ownerPhone: u.phone });
      res.status(201).json({ success: true, business: { id: created.id, name: created.name }, managedBy: p.brand_name });
    } catch (error) { return fail(res, error, "Couldn't create the business."); }
  });
}
