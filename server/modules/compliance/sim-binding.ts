/**
 * SIM binding + risk-based logout of linked devices (DoT directions to
 * app-based communication services; see sim-rules.ts for what is checked).
 *
 *   phone app  → POST /api/me/sim-check at start and at least every 24 h
 *              ← { status, action: none | prompt | block, message, checkAgainInHours }
 *   enforce    → sending messages / starting calls is refused with SIM_NOT_LINKED
 *                (accounts created by 31 Dec 2026 get prompts, not blocks, until
 *                the super admin sets an end date for that grace)
 *   risk       → when the phone's SIM check fails, every browser / linked-device
 *                login of that account is signed out; at most N linked devices;
 *                optional maximum age for linked logins.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { AUDIT_ACTION, platformSettings } from "@shared/schema";
import { requireAuth, requireRole } from "../../role-middleware";
import { isBrowserAgent } from "../../device-label";
import { createAuditLog } from "../../audit";
import { logger } from "../../observability";
import { decide, evaluateSim, normalizePolicy, SIM_MESSAGE, type SimPolicy, type SimStatus } from "./sim-rules";

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const POLICY_KEY = "sim_binding_policy";

export async function ensureSimBindingTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "sim_bindings" (
      "user_id" integer PRIMARY KEY NOT NULL,
      "status" text NOT NULL DEFAULT 'not_checked',
      "platform" text,
      "operators" jsonb NOT NULL DEFAULT '[]'::jsonb,
      "permission" boolean NOT NULL DEFAULT false,
      "bound_at" timestamp,
      "last_check_at" timestamp,
      "last_ok_at" timestamp,
      "last_problem_at" timestamp,
      "checks" integer NOT NULL DEFAULT 0,
      "updated_at" timestamp DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "sim_bindings_status_idx" ON "sim_bindings" ("status")`);
}

let cache: { at: number; policy: SimPolicy } | null = null;
export async function getSimPolicy(): Promise<SimPolicy> {
  if (cache && Date.now() - cache.at < 60_000) return cache.policy;
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, POLICY_KEY)).catch(() => []);
  let v: unknown = row?.value;
  if (typeof v === "string") try { v = JSON.parse(v); } catch { v = null; }
  const policy = normalizePolicy(v as Partial<SimPolicy> | null);
  cache = { at: Date.now(), policy };
  return policy;
}

type BindingRow = { user_id: number; status: SimStatus; platform: string | null; operators: string[]; bound_at: Date | null; last_check_at: Date | null; last_ok_at: Date | null };

async function accountOf(userId: number) {
  const [u] = rows<{ phone: string | null; created_at: Date | null; role: string | null }>(await db.execute(sql`SELECT phone, created_at, role FROM users WHERE id = ${userId}`));
  return u ?? { phone: null, created_at: null, role: null };
}

/** Sign out every browser / linked-device login of this user. Returns how many. */
export async function signOutLinkedDevices(userId: number, reason: string): Promise<number> {
  const sessions = rows<{ id: number; user_agent: string | null }>(await db.execute(sql`SELECT id, user_agent FROM user_sessions WHERE user_id = ${userId} AND expires_at > now()`));
  const linked = sessions.filter((s) => isBrowserAgent(s.user_agent)).map((s) => s.id);
  if (!linked.length) return 0;
  await db.execute(sql`DELETE FROM user_sessions WHERE id = ANY(${`{${linked.join(",")}}`}::int[])`);
  logger.warn("SimBinding", `signed out ${linked.length} linked device(s) of user ${userId}: ${reason}`);
  return linked.length;
}

/** Called after a session is created: keep at most N linked devices (oldest signed out). */
export async function enforceLinkedDeviceLimit(userId: number): Promise<void> {
  try {
    const policy = await getSimPolicy();
    const sessions = rows<{ id: number; user_agent: string | null }>(await db.execute(sql`
      SELECT id, user_agent FROM user_sessions WHERE user_id = ${userId} AND expires_at > now() ORDER BY coalesce(last_activity_at, created_at) DESC, id DESC`));
    const linked = sessions.filter((s) => isBrowserAgent(s.user_agent));
    const extra = linked.slice(policy.maxLinkedDevices).map((s) => s.id);
    if (extra.length) await db.execute(sql`DELETE FROM user_sessions WHERE id = ANY(${`{${extra.join(",")}}`}::int[])`);
  } catch (error) {
    logger.warn("SimBinding", `linked device limit skipped: ${String(error)}`);
  }
}

/**
 * Used by session validation: is this linked login older than the allowed age? If so it is deleted.
 * Age is compared inside the database (its own clock), so a DB time zone setting can't skew it.
 */
export async function expireOldLinkedSession(sessionId: number, userAgent: string | null | undefined): Promise<boolean> {
  if (!isBrowserAgent(userAgent)) return false;
  const policy = await getSimPolicy();
  if (!(policy.linkedMaxHours > 0)) return false;
  const gone = rows<{ id: number }>(await db.execute(sql`
    DELETE FROM user_sessions WHERE id = ${sessionId} AND created_at < now() - make_interval(hours => ${policy.linkedMaxHours}) RETURNING id`));
  return gone.length > 0;
}

/** Was this login created in the last 15 minutes (DB clock)? */
async function sessionIsFresh(sessionId: number | undefined): Promise<boolean> {
  if (!sessionId) return false;
  const [r] = rows<{ fresh: boolean }>(await db.execute(sql`SELECT created_at > now() - interval '15 minutes' AS fresh FROM user_sessions WHERE id = ${sessionId}`));
  return !!r?.fresh;
}

export async function simStateFor(userId: number) {
  const policy = await getSimPolicy();
  const [b] = rows<BindingRow>(await db.execute(sql`SELECT * FROM sim_bindings WHERE user_id = ${userId}`));
  const acct = await accountOf(userId);
  const d = decide(policy, b?.status ?? "not_checked", b?.last_ok_at ?? null, acct.created_at, new Date());
  return { policy, binding: b ?? null, ...d, message: SIM_MESSAGE[d.effective] };
}

export class SimNotLinkedError extends Error {
  status = 403; code = "SIM_NOT_LINKED";
  constructor(message: string) { super(message); this.name = "SimNotLinkedError"; }
}

/** Gate for sending messages and starting calls (no-op unless the mode is "enforce"). */
export async function assertSimLinked(userId: number): Promise<void> {
  const policy = await getSimPolicy();
  if (policy.mode !== "enforce") return;
  // People using the app with their own number; business team logins on the dashboard have no SIM to bind.
  if ((await accountOf(userId)).role !== "consumer") return;
  const s = await simStateFor(userId);
  if (s.action === "block") throw new SimNotLinkedError(s.message);
}

/** Express guard version (for routes that only need the signed-in user). */
export function requireSimLinked(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return next();
  assertSimLinked(req.user.id).then(() => next(), (e) => {
    if (e instanceof SimNotLinkedError) return res.status(403).json({ success: false, code: e.code, error: e.message });
    next();
  });
}

const reportSchema = z.object({
  platform: z.string().trim().max(20),
  simReady: z.boolean(),
  operators: z.array(z.string().regex(/^\d{5,6}$/)).max(4).default([]),
  numbers: z.array(z.string().max(20)).max(4).default([]),
  permission: z.boolean().default(false),
});

export function registerSimBindingRoutes(app: Express): void {
  const admin = [requireAuth, requireRole("super_admin")];

  app.post("/api/me/sim-check", requireAuth, async (req: Request, res: Response) => {
    const p = reportSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ success: false, error: "Bad SIM report" });
    const userId = req.user!.id;
    const policy = await getSimPolicy();
    const acct = await accountOf(userId);
    const [b] = rows<BindingRow>(await db.execute(sql`SELECT * FROM sim_bindings WHERE user_id = ${userId}`));
    // This phone's own login is under 15 minutes old (number just verified by OTP): it may (re)link the SIM in it.
    const sessionId = (req as Request & { authSession?: { id: number } }).authSession?.id;
    const fresh = !isBrowserAgent(req.headers["user-agent"]) && await sessionIsFresh(sessionId);
    const relink = fresh && p.data.simReady && p.data.platform === "android";
    const binding = b && !relink ? { operators: b.operators ?? [], boundAt: String(b.bound_at) } : null;
    const status = evaluateSim(p.data, acct.phone, binding);
    const ok = status === "ok";
    await db.execute(sql`
      INSERT INTO sim_bindings (user_id, status, platform, operators, permission, bound_at, last_check_at, last_ok_at, last_problem_at, checks, updated_at)
      VALUES (${userId}, ${status}, ${p.data.platform}, ${JSON.stringify(ok ? p.data.operators : [])}::jsonb, ${p.data.permission},
        ${ok ? new Date() : null}, now(), ${ok ? new Date() : null}, ${ok ? null : new Date()}, 1, now())
      ON CONFLICT (user_id) DO UPDATE SET
        status = EXCLUDED.status, platform = EXCLUDED.platform, permission = EXCLUDED.permission, last_check_at = now(), checks = sim_bindings.checks + 1, updated_at = now(),
        operators = CASE WHEN ${ok} AND (${relink} OR jsonb_array_length(sim_bindings.operators) = 0) THEN EXCLUDED.operators ELSE sim_bindings.operators END,
        bound_at = CASE WHEN ${ok} AND (${relink} OR sim_bindings.bound_at IS NULL) THEN now() ELSE sim_bindings.bound_at END,
        last_ok_at = CASE WHEN ${ok} THEN now() ELSE sim_bindings.last_ok_at END,
        last_problem_at = CASE WHEN ${ok} THEN sim_bindings.last_problem_at ELSE now() END`);
    let signedOut = 0;
    const realProblem = status === "no_sim" || status === "number_mismatch" || status === "sim_changed";
    if (realProblem && (policy.mode === "notify" || policy.mode === "enforce")) signedOut = await signOutLinkedDevices(userId, `SIM check: ${status}`);
    const d = decide(policy, status, ok ? new Date() : b?.last_ok_at ?? null, acct.created_at);
    res.json({ success: true, status: d.effective, action: d.action, grandfathered: d.grandfathered, message: SIM_MESSAGE[d.effective],
      checkAgainInHours: policy.checkHours, linkedDevicesSignedOut: signedOut, mode: policy.mode });
  });

  app.get("/api/me/sim-status", requireAuth, async (req: Request, res: Response) => {
    const s = await simStateFor(req.user!.id);
    res.json({ success: true, status: s.effective, action: s.action, grandfathered: s.grandfathered, message: s.message, mode: s.policy.mode,
      lastCheckAt: s.binding?.last_check_at ?? null, lastOkAt: s.binding?.last_ok_at ?? null, checkAgainInHours: s.policy.checkHours });
  });

  // ---------------------------------------------------------------- super admin
  app.get("/api/admin/sim-binding", ...admin, async (req: Request, res: Response) => {
    const policy = await getSimPolicy();
    const okWindow = `${policy.checkHours + policy.graceHours} hours`;
    const [c] = rows<Record<string, number>>(await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM users WHERE role NOT IN ('super_admin') AND coalesce(is_active, true)) AS users,
        count(*) FILTER (WHERE b.status = 'ok' AND b.last_ok_at > now() - ${okWindow}::interval)::int AS linked,
        count(*) FILTER (WHERE b.status IN ('no_sim', 'number_mismatch', 'sim_changed'))::int AS problem,
        count(*) FILTER (WHERE b.status = 'unsupported')::int AS ios,
        count(*) FILTER (WHERE b.status = 'ok' AND b.last_ok_at <= now() - ${okWindow}::interval)::int AS stale,
        (SELECT count(*)::int FROM users u WHERE u.created_at <= ${policy.grandfatherCutoff}::timestamptz AND coalesce(u.is_active, true) AND u.role <> 'super_admin') AS existing
      FROM sim_bindings b`));
    const problems = rows<{ user_id: number; username: string | null; phone: string | null; status: string; platform: string | null; last_check_at: Date | null; last_ok_at: Date | null; created_at: Date | null }>(await db.execute(sql`
      SELECT b.user_id, u.username, u.phone, b.status, b.platform, b.last_check_at, b.last_ok_at, u.created_at
      FROM sim_bindings b JOIN users u ON u.id = b.user_id
      WHERE b.status IN ('no_sim', 'number_mismatch', 'sim_changed') OR (b.status = 'ok' AND b.last_ok_at <= now() - ${okWindow}::interval)
      ORDER BY b.last_check_at DESC NULLS LAST LIMIT 100`));
    const notChecked = Math.max(0, (c?.users ?? 0) - (c?.linked ?? 0) - (c?.problem ?? 0) - (c?.ios ?? 0) - (c?.stale ?? 0));
    res.json({ success: true, policy, counts: { ...c, notChecked },
      problems: problems.map((p) => ({ userId: p.user_id, name: p.username, phone: p.phone ? `••••${String(p.phone).slice(-4)}` : null, status: p.status, platform: p.platform,
        lastCheckAt: p.last_check_at, lastOkAt: p.last_ok_at, existing: !!p.created_at && new Date(p.created_at).getTime() <= Date.parse(policy.grandfatherCutoff) })) });
  });

  app.put("/api/admin/sim-binding", ...admin, async (req: Request, res: Response) => {
    const body = req.body ?? {};
    if (body.mode && !["off", "monitor", "notify", "enforce"].includes(body.mode)) return res.status(400).json({ success: false, error: "Mode must be off, monitor, notify or enforce." });
    if (body.grandfatherUntil && Number.isNaN(Date.parse(body.grandfatherUntil))) return res.status(400).json({ success: false, error: "Pick a valid end date." });
    const next = normalizePolicy({ ...(await getSimPolicy()), ...body });
    await db.execute(sql`INSERT INTO platform_settings (key, value) VALUES (${POLICY_KEY}, ${JSON.stringify(next)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    cache = null;
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.UPDATE as never, entityType: "sim_binding_policy", entityId: 0, newValue: next });
    res.json({ success: true, policy: await getSimPolicy() });
  });

  // Sign out every linked device of one account (e.g. a complaint about a stolen phone).
  app.post("/api/admin/users/:userId/sign-out-linked", ...admin, async (req: Request, res: Response) => {
    const userId = Number(req.params.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ success: false, error: "Invalid user" });
    const n = await signOutLinkedDevices(userId, `super admin ${req.user!.id}`);
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.UPDATE as never, entityType: "user_sessions", entityId: userId, newValue: { linkedSignedOut: n } });
    res.json({ success: true, signedOut: n });
  });
}
