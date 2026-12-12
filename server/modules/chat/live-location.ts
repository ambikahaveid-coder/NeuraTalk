/**
 * Live location (like WhatsApp): share where you are in a 1:1 chat or a group for
 * 15 minutes, 1 hour or 8 hours. The app sends a new position every ~30 seconds;
 * the chat shows one message that moves. Stops at the time limit or when the
 * sender taps "Stop sharing". Older apps see a normal location pin (the message is
 * a "location" with the starting point), so nothing breaks for them.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth } from "../../role-middleware";
import { logger } from "../../observability";

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? []) as T[];
export const LIVE_DURATIONS = [15, 60, 480] as const;
const MIN_UPDATE_MS = 5_000; // ignore floods; the app sends about every 30 s

type LiveRow = {
  id: number; user_id: number; chat_kind: "personal" | "group"; chat_id: number; message_id: number | null;
  lat: number; lng: number; accuracy: number | null; started_at: Date; expires_at: Date; stopped_at: Date | null; updated_at: Date;
};

export async function ensureLiveLocationTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "live_locations" (
      "id" serial PRIMARY KEY,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "chat_kind" text NOT NULL,
      "chat_id" integer NOT NULL,
      "message_id" integer,
      "lat" double precision NOT NULL,
      "lng" double precision NOT NULL,
      "accuracy" real,
      "started_at" timestamp NOT NULL DEFAULT now(),
      "expires_at" timestamp NOT NULL,
      "stopped_at" timestamp,
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "live_locations_chat_idx" ON "live_locations" ("chat_kind", "chat_id")`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "live_locations_user_active_idx" ON "live_locations" ("user_id") WHERE "stopped_at" IS NULL`);
}

const coord = { lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000).optional() };
const startSchema = z.object({
  threadId: z.number().int().positive().optional(),
  groupId: z.number().int().positive().optional(),
  minutes: z.number().int().refine((m) => (LIVE_DURATIONS as readonly number[]).includes(m), "Pick 15 minutes, 1 hour or 8 hours"),
  ...coord,
}).refine((b) => !!b.threadId !== !!b.groupId, "Pick one chat");
const updateSchema = z.object(coord);

async function canSee(userId: number, kind: string, chatId: number): Promise<boolean> {
  if (kind === "personal") {
    const [t] = rows<{ ok: boolean }>(await db.execute(sql`SELECT true AS ok FROM personal_chat_threads WHERE id = ${chatId} AND (participant_a_user_id = ${userId} OR participant_b_user_id = ${userId})`));
    return !!t;
  }
  const [m] = rows<{ ok: boolean }>(await db.execute(sql`SELECT true AS ok FROM group_chat_members WHERE group_chat_id = ${chatId} AND user_id = ${userId}`));
  return !!m;
}

/** Active = not stopped and not past its end time (DB clock). */
function view(r: LiveRow & { active: boolean; ends_in_s: number; since_update_s?: number }, viewerId: number) {
  return {
    id: r.id, userId: r.user_id, mine: r.user_id === viewerId, chat: { kind: r.chat_kind, id: r.chat_id }, messageId: r.message_id,
    lat: r.lat, lng: r.lng, accuracy: r.accuracy, active: r.active,
    startedAt: r.started_at, updatedAt: r.updated_at, until: r.expires_at, stoppedAt: r.stopped_at,
    secondsLeft: r.active ? Math.max(0, Math.round(r.ends_in_s)) : 0,
    // Worked out on the DB clock, so phones in any time zone show the right "updated 2 min ago".
    secondsSinceUpdate: Math.max(0, Math.round(r.since_update_s ?? 0)),
  };
}
async function load(id: number) {
  const [r] = rows<LiveRow & { active: boolean; ends_in_s: number; since_update_s: number }>(await db.execute(sql`
    SELECT *, (stopped_at IS NULL AND expires_at > now()) AS active, extract(epoch from expires_at - now())::float AS ends_in_s,
      extract(epoch from now() - updated_at)::float AS since_update_s
    FROM live_locations WHERE id = ${id}`));
  return r ?? null;
}

const untilLabel = (minutes: number) => (minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`);

export function registerLiveLocationRoutes(app: Express): void {
  // Start sharing: posts one "live location" message in the chat.
  app.post("/api/live-locations", requireAuth, async (req: Request, res: Response) => {
    const p = startSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ error: p.error.issues[0]?.message ?? "Check the details" });
    const user = req.user!;
    const kind = p.data.threadId ? "personal" : "group";
    const chatId = (p.data.threadId ?? p.data.groupId)!;
    if (!(await canSee(user.id, kind, chatId))) return res.status(403).json({ error: "You're not in this chat." });
    try {
      const { assertSimLinked } = await import("../compliance/sim-binding");
      await assertSimLinked(user.id);
    } catch (e) {
      const err = e as { status?: number; code?: string; message?: string };
      if (err.code === "SIM_NOT_LINKED") return res.status(403).json({ code: err.code, error: err.message });
    }
    // One live share per person per chat: a new one replaces the old.
    await db.execute(sql`UPDATE live_locations SET stopped_at = now() WHERE user_id = ${user.id} AND chat_kind = ${kind} AND chat_id = ${chatId} AND stopped_at IS NULL`);
    const [created] = rows<{ id: number }>(await db.execute(sql`
      INSERT INTO live_locations (user_id, chat_kind, chat_id, lat, lng, accuracy, expires_at)
      VALUES (${user.id}, ${kind}, ${chatId}, ${p.data.lat}, ${p.data.lng}, ${p.data.accuracy ?? null}, now() + make_interval(mins => ${p.data.minutes}))
      RETURNING id`));
    const body = {
      messageType: "location", content: `Live location · ${untilLabel(p.data.minutes)}`,
      attachmentUrl: `geo:${p.data.lat.toFixed(6)},${p.data.lng.toFixed(6)}`, attachmentTitle: "Live location",
    };
    const extra = { liveLocationId: created.id, liveMinutes: p.data.minutes };
    let sent: { status: number; body: unknown };
    try {
      if (kind === "personal") {
        const { sendPersonalMessage } = await import("../../personal-chat-routes");
        sent = await sendPersonalMessage(user as never, chatId, body, extra);
      } else {
        const { sendGroupMessage } = await import("../../group-chats");
        sent = await sendGroupMessage(user as never, chatId, body, { extraMetadata: extra });
      }
    } catch (error) {
      logger.error("LiveLocation", "couldn't post live location message", error instanceof Error ? error : new Error(String(error)));
      sent = { status: 500, body: { error: "Couldn't send" } };
    }
    if (sent.status >= 300) {
      await db.execute(sql`DELETE FROM live_locations WHERE id = ${created.id}`);
      return res.status(sent.status).json(sent.body);
    }
    const msg = (sent.body as { message?: { id?: number }; id?: number }) ?? {};
    const messageId = msg.message?.id ?? msg.id ?? null;
    if (messageId) await db.execute(sql`UPDATE live_locations SET message_id = ${messageId} WHERE id = ${created.id}`);
    res.status(201).json({ live: view((await load(created.id))!, user.id), message: (sent.body as { message?: unknown }).message ?? sent.body });
  });

  // New position from the sharer's phone.
  app.put("/api/live-locations/:id", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const p = updateSchema.safeParse(req.body ?? {});
    if (!Number.isSafeInteger(id) || !p.success) return res.status(400).json({ error: "Bad position" });
    const r = await load(id);
    if (!r || r.user_id !== req.user!.id) return res.status(404).json({ error: "Not found" });
    if (!r.active) return res.status(410).json({ error: "Sharing has ended.", live: view(r, req.user!.id) });
    await db.execute(sql`
      UPDATE live_locations SET lat = ${p.data.lat}, lng = ${p.data.lng}, accuracy = ${p.data.accuracy ?? null}, updated_at = now()
      WHERE id = ${id} AND updated_at < now() - make_interval(secs => ${MIN_UPDATE_MS / 1000})`);
    res.json({ live: view((await load(id))!, req.user!.id) });
  });

  app.post("/api/live-locations/:id/stop", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const r = Number.isSafeInteger(id) ? await load(id) : null;
    if (!r || r.user_id !== req.user!.id) return res.status(404).json({ error: "Not found" });
    await db.execute(sql`UPDATE live_locations SET stopped_at = coalesce(stopped_at, now()) WHERE id = ${id}`);
    res.json({ live: view((await load(id))!, req.user!.id) });
  });

  // Anyone in the chat: where is it now?
  app.get("/api/live-locations/:id", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const r = Number.isSafeInteger(id) ? await load(id) : null;
    if (!r || !(await canSee(req.user!.id, r.chat_kind, r.chat_id))) return res.status(404).json({ error: "Not found" });
    res.json({ live: view(r, req.user!.id) });
  });

  // My shares that are still running (the app resumes sending after a restart).
  app.get("/api/me/live-locations", requireAuth, async (req: Request, res: Response) => {
    const list = rows<LiveRow & { active: boolean; ends_in_s: number }>(await db.execute(sql`
      SELECT *, true AS active, extract(epoch from expires_at - now())::float AS ends_in_s, extract(epoch from now() - updated_at)::float AS since_update_s FROM live_locations
      WHERE user_id = ${req.user!.id} AND stopped_at IS NULL AND expires_at > now() ORDER BY id DESC LIMIT 20`));
    res.json({ live: list.map((r) => view(r, req.user!.id)) });
  });
}
