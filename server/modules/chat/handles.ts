/**
 * @usernames: set / remove your own, check if one is free, and find someone by
 * their exact username (no partial search, so the list of people can't be scraped).
 */
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth } from "../../role-middleware";
import { handleProblem, normalizeHandle } from "./handle-rules";

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? []) as T[];
const CHANGE_COOLDOWN_HOURS = 24;
const LOOKUPS_PER_MINUTE = 30;

export async function ensureHandleColumns(): Promise<void> {
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "handle" text`);
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "handle_changed_at" timestamp`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "users_handle_lower_uq" ON "users" (lower("handle")) WHERE "handle" IS NOT NULL`);
}

/** Exact username → user (null if none, inactive, or a business/admin login). */
export async function userByHandle(raw: string): Promise<{ id: number; name: string; avatar: string | null; handle: string } | null> {
  const h = normalizeHandle(raw);
  if (h.length < 3 || h.length > 30) return null;
  const [u] = rows<{ id: number; name: string; avatar: string | null; handle: string }>(await db.execute(sql`
    SELECT id, coalesce(nullif(display_name, ''), 'NeuraTalk user') AS name, avatar_url AS avatar, handle
    FROM users WHERE lower(handle) = ${h} AND coalesce(is_active, true) AND role = 'consumer' LIMIT 1`));
  return u ?? null;
}

// Small per-user limiter for lookups (stops scripted guessing).
const hits = new Map<number, number[]>();
function tooMany(userId: number): boolean {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(userId, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > LOOKUPS_PER_MINUTE;
}

async function isFree(h: string, myId: number): Promise<boolean> {
  const [taken] = rows<{ id: number }>(await db.execute(sql`SELECT id FROM users WHERE lower(handle) = ${h} AND id <> ${myId} LIMIT 1`));
  return !taken;
}

export function registerHandleRoutes(app: Express): void {
  app.get("/api/me/handle", requireAuth, async (req: Request, res: Response) => {
    const [u] = rows<{ handle: string | null; handle_changed_at: Date | null }>(await db.execute(sql`SELECT handle, handle_changed_at FROM users WHERE id = ${req.user!.id}`));
    res.json({ handle: u?.handle ?? null, changedAt: u?.handle_changed_at ?? null });
  });

  app.get("/api/handles/check", requireAuth, async (req: Request, res: Response) => {
    const h = normalizeHandle(String(req.query.h ?? ""));
    const problem = handleProblem(h);
    if (problem) return res.json({ handle: h, available: false, reason: problem });
    const free = await isFree(h, req.user!.id);
    res.json({ handle: h, available: free, reason: free ? null : "Someone already has that username." });
  });

  app.put("/api/me/handle", requireAuth, async (req: Request, res: Response) => {
    const me = req.user!.id;
    const raw = req.body?.handle;
    if (raw === null || raw === "") {
      await db.execute(sql`UPDATE users SET handle = NULL, handle_changed_at = now() WHERE id = ${me}`);
      return res.json({ handle: null });
    }
    if (typeof raw !== "string") return res.status(400).json({ error: "Type a username." });
    const h = normalizeHandle(raw);
    const problem = handleProblem(h);
    if (problem) return res.status(400).json({ error: problem });
    const [cur] = rows<{ handle: string | null; recent: boolean; role: string }>(await db.execute(sql`
      SELECT handle, role, (handle_changed_at IS NOT NULL AND handle IS NOT NULL AND handle_changed_at > now() - make_interval(hours => ${CHANGE_COOLDOWN_HOURS})) AS recent
      FROM users WHERE id = ${me}`));
    if (cur?.role !== "consumer") return res.status(403).json({ error: "Usernames are for personal accounts." });
    if (cur?.handle?.toLowerCase() === h) return res.json({ handle: cur.handle });
    if (cur?.recent) return res.status(429).json({ error: `You changed your username recently. Try again in ${CHANGE_COOLDOWN_HOURS} hours.` });
    if (!(await isFree(h, me))) return res.status(409).json({ error: "Someone already has that username." });
    try {
      await db.execute(sql`UPDATE users SET handle = ${h}, handle_changed_at = now() WHERE id = ${me}`);
    } catch {
      return res.status(409).json({ error: "Someone already has that username." }); // lost a race on the unique index
    }
    res.json({ handle: h });
  });

  // Find by exact username (to start a chat). Blocked either way → not found.
  app.get("/api/handles/:handle", requireAuth, async (req: Request, res: Response) => {
    if (tooMany(req.user!.id)) return res.status(429).json({ error: "Too many searches. Wait a minute." });
    const u = await userByHandle(String(req.params.handle));
    if (!u || u.id === req.user!.id) return res.status(404).json({ error: "No one has that username." });
    const [blocked] = rows<{ x: number }>(await db.execute(sql`
      SELECT 1 AS x FROM blocked_users WHERE (blocker_user_id = ${req.user!.id} AND blocked_user_id = ${u.id}) OR (blocker_user_id = ${u.id} AND blocked_user_id = ${req.user!.id}) LIMIT 1`).catch(() => ({ rows: [] })));
    if (blocked) return res.status(404).json({ error: "No one has that username." });
    res.json({ user: u });
  });
}
