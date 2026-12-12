/**
 * Events in chats (like WhatsApp group events): anyone in a group (or a 1:1
 * chat) posts an event with a name, start time, optional end time, place and
 * details, and optionally a NeuraTalk call link for it. Everyone in the chat
 * answers Going / Maybe / Can't go and sees who's coming. The maker can
 * change or cancel it; group admins can cancel it too. The chat message is a
 * normal text message ("Event: … / when / where") with the event id in its
 * details, so older apps still show it as text.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth } from "../../role-middleware";
import { logger } from "../../observability";
import {
  EVENT_DESCRIPTION_MAX, EVENT_LOCATION_MAX, EVENT_TITLE_MAX, RSVP_CHOICES,
  eventMessageText, eventTimeProblem, rsvpCounts,
} from "./events-rules";

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? []) as T[];

type EventRow = {
  id: number; chat_kind: "personal" | "group"; chat_id: number; creator_id: number; message_id: number | null;
  title: string; description: string | null; location: string | null; starts_at: Date; ends_at: Date | null;
  call_link_token: string | null; call_type: string | null; canceled_at: Date | null; created_at: Date; updated_at: Date;
  creator_name: string | null; is_past: boolean;
};

export async function ensureChatEventTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "chat_events" (
      "id" serial PRIMARY KEY,
      "chat_kind" text NOT NULL,
      "chat_id" integer NOT NULL,
      "creator_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "message_id" integer,
      "title" text NOT NULL,
      "description" text,
      "location" text,
      "starts_at" timestamptz NOT NULL,
      "ends_at" timestamptz,
      "call_link_token" text,
      "call_type" text,
      "canceled_at" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "chat_events_chat_idx" ON "chat_events" ("chat_kind", "chat_id", "starts_at")`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "chat_event_rsvps" (
      "event_id" integer NOT NULL REFERENCES "chat_events"("id") ON DELETE CASCADE,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "response" text NOT NULL,
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY ("event_id", "user_id")
    )`);
}

const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const createSchema = z.object({
  threadId: z.number().int().positive().optional(),
  groupId: z.number().int().positive().optional(),
  title: z.string().trim().min(1, "Give the event a name").max(EVENT_TITLE_MAX),
  description: optText(EVENT_DESCRIPTION_MAX),
  location: optText(EVENT_LOCATION_MAX),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }).optional().nullable(),
  callType: z.enum(["voice", "video"]).optional().nullable(),
}).refine((b) => !!b.threadId !== !!b.groupId, "Pick one chat");
// In a change, a field left out stays as it was; "" or null clears it.
const editText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
const editSchema = z.object({
  title: z.string().trim().min(1).max(EVENT_TITLE_MAX).optional(),
  description: editText(EVENT_DESCRIPTION_MAX),
  location: editText(EVENT_LOCATION_MAX),
  startsAt: z.string().datetime({ offset: true }).optional(),
  endsAt: z.string().datetime({ offset: true }).optional().nullable(),
});

async function memberRole(userId: number, kind: string, chatId: number): Promise<string | null> {
  if (kind === "personal") {
    const [t] = rows<{ ok: boolean }>(await db.execute(sql`SELECT true AS ok FROM personal_chat_threads WHERE id = ${chatId} AND (participant_a_user_id = ${userId} OR participant_b_user_id = ${userId})`));
    return t ? "member" : null;
  }
  const [m] = rows<{ role: string }>(await db.execute(sql`SELECT role FROM group_chat_members WHERE group_chat_id = ${chatId} AND user_id = ${userId}`));
  return m?.role ?? null;
}

async function load(id: number): Promise<EventRow | null> {
  const [r] = rows<EventRow>(await db.execute(sql`
    SELECT e.*, coalesce(nullif(trim(u.display_name), ''), u.username) AS creator_name,
      (coalesce(e.ends_at, e.starts_at + interval '2 hours') < now()) AS is_past
    FROM chat_events e JOIN users u ON u.id = e.creator_id WHERE e.id = ${id}`));
  return r ?? null;
}

async function view(e: EventRow, viewerId: number, role: string | null) {
  const answers = rows<{ user_id: number; response: string; name: string }>(await db.execute(sql`
    SELECT r.user_id, r.response, coalesce(nullif(trim(u.display_name), ''), u.username) AS name
    FROM chat_event_rsvps r JOIN users u ON u.id = r.user_id
    WHERE r.event_id = ${e.id} ORDER BY r.updated_at`));
  const mine = answers.find((a) => a.user_id === viewerId)?.response ?? null;
  const { callLinkUrl } = await import("../calls/call-links");
  return {
    id: e.id,
    chat: { kind: e.chat_kind, id: e.chat_id },
    messageId: e.message_id,
    title: e.title,
    description: e.description,
    location: e.location,
    startsAt: new Date(e.starts_at).toISOString(),
    endsAt: e.ends_at ? new Date(e.ends_at).toISOString() : null,
    callLink: e.call_link_token ? { url: callLinkUrl(e.call_link_token), token: e.call_link_token, callType: e.call_type ?? "voice" } : null,
    createdBy: { id: e.creator_id, name: e.creator_name },
    mine: e.creator_id === viewerId,
    canEdit: e.creator_id === viewerId && !e.canceled_at,
    canCancel: !e.canceled_at && (e.creator_id === viewerId || role === "admin"),
    canceled: !!e.canceled_at,
    past: !!e.is_past,
    myResponse: mine,
    counts: rsvpCounts(answers),
    going: answers.filter((a) => a.response === "going").map((a) => ({ userId: a.user_id, name: a.name })),
    maybe: answers.filter((a) => a.response === "maybe").map((a) => ({ userId: a.user_id, name: a.name })),
  };
}

/** Puts the new event text on the chat message, so older apps see the change too. */
async function refreshMessageText(e: EventRow): Promise<void> {
  if (!e.message_id) return;
  const text = eventMessageText({ title: e.title, startsAt: new Date(e.starts_at), location: e.location, canceled: !!e.canceled_at });
  if (e.chat_kind === "group") {
    await db.execute(sql`UPDATE group_chat_messages SET original_content = ${text} WHERE id = ${e.message_id}`);
  } else {
    await db.execute(sql`UPDATE personal_chat_messages SET original_content = ${text} WHERE id = ${e.message_id}`);
  }
}

/** Tells everyone else in the chat (in-app notification) about a change or cancellation. */
async function notifyChat(e: EventRow, actorId: number, title: string, body: string): Promise<void> {
  const ids = e.chat_kind === "group"
    ? rows<{ user_id: number }>(await db.execute(sql`SELECT user_id FROM group_chat_members WHERE group_chat_id = ${e.chat_id}`)).map((r) => r.user_id)
    : rows<{ a: number; b: number }>(await db.execute(sql`SELECT participant_a_user_id AS a, participant_b_user_id AS b FROM personal_chat_threads WHERE id = ${e.chat_id}`))
        .flatMap((r) => [r.a, r.b]);
  const { createNotification } = await import("../../notification-routes");
  await Promise.all(ids.filter((id) => id !== actorId).map((userId) => createNotification({
    userId, type: "chat_event", title, body, data: { eventId: e.id, chatKind: e.chat_kind, chatId: e.chat_id },
  }).catch(() => undefined)));
}

export function registerChatEventRoutes(app: Express): void {
  app.post("/api/chat-events", requireAuth, async (req: Request, res: Response) => {
    const p = createSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ error: p.error.issues[0]?.message ?? "Check the details" });
    const user = req.user!;
    const kind = p.data.threadId ? "personal" : "group";
    const chatId = (p.data.threadId ?? p.data.groupId)!;
    if (!(await memberRole(user.id, kind, chatId))) return res.status(403).json({ error: "You're not in this chat." });
    const startsAt = new Date(p.data.startsAt);
    const endsAt = p.data.endsAt ? new Date(p.data.endsAt) : null;
    const problem = eventTimeProblem(startsAt, endsAt, Date.now());
    if (problem) return res.status(400).json({ error: problem });

    let callToken: string | null = null;
    if (p.data.callType) {
      const { createCallLink } = await import("../calls/call-links");
      callToken = await createCallLink(user.id, p.data.callType, p.data.title);
    }
    const [created] = rows<{ id: number }>(await db.execute(sql`
      INSERT INTO chat_events (chat_kind, chat_id, creator_id, title, description, location, starts_at, ends_at, call_link_token, call_type)
      VALUES (${kind}, ${chatId}, ${user.id}, ${p.data.title}, ${p.data.description}, ${p.data.location},
        ${startsAt.toISOString()}::timestamptz, ${endsAt ? endsAt.toISOString() : null}::timestamptz, ${callToken}, ${p.data.callType ?? null})
      RETURNING id`));
    const body = { messageType: "text", content: eventMessageText({ title: p.data.title, startsAt, location: p.data.location }) };
    const extra = { eventId: created.id };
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
      logger.error("ChatEvents", "couldn't post event message", error instanceof Error ? error : new Error(String(error)));
      sent = { status: 500, body: { error: "Couldn't send" } };
    }
    if (sent.status >= 300) {
      await db.execute(sql`DELETE FROM chat_events WHERE id = ${created.id}`);
      return res.status(sent.status).json(sent.body);
    }
    const msg = (sent.body as { message?: { id?: number }; id?: number }) ?? {};
    const messageId = msg.message?.id ?? msg.id ?? null;
    if (messageId) await db.execute(sql`UPDATE chat_events SET message_id = ${messageId} WHERE id = ${created.id}`);
    // The maker is going, like WhatsApp.
    await db.execute(sql`INSERT INTO chat_event_rsvps (event_id, user_id, response) VALUES (${created.id}, ${user.id}, 'going') ON CONFLICT DO NOTHING`);
    const e = (await load(created.id))!;
    res.status(201).json({ event: await view(e, user.id, await memberRole(user.id, kind, chatId)), message: (sent.body as { message?: unknown }).message ?? sent.body });
  });

  app.get("/api/chat-events/:id", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const e = Number.isSafeInteger(id) ? await load(id) : null;
    const role = e ? await memberRole(req.user!.id, e.chat_kind, e.chat_id) : null;
    if (!e || !role) return res.status(404).json({ error: "Event not found" });
    res.json({ event: await view(e, req.user!.id, role) });
  });

  /** Upcoming (and just-finished) events in one chat. */
  app.get("/api/chat-events", requireAuth, async (req: Request, res: Response) => {
    const kind = req.query.groupId ? "group" : "personal";
    const chatId = Number(req.query.groupId ?? req.query.threadId);
    if (!Number.isSafeInteger(chatId)) return res.status(400).json({ error: "Pick a chat" });
    const role = await memberRole(req.user!.id, kind, chatId);
    if (!role) return res.status(403).json({ error: "You're not in this chat." });
    const list = rows<{ id: number }>(await db.execute(sql`
      SELECT id FROM chat_events WHERE chat_kind = ${kind} AND chat_id = ${chatId}
        AND canceled_at IS NULL AND coalesce(ends_at, starts_at + interval '2 hours') > now() - interval '1 day'
      ORDER BY starts_at LIMIT 50`));
    const events = [];
    for (const r of list) events.push(await view((await load(r.id))!, req.user!.id, role));
    res.json({ events });
  });

  app.put("/api/chat-events/:id/rsvp", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const response = String(req.body?.response ?? "");
    if (!(RSVP_CHOICES as readonly string[]).includes(response) && response !== "none") {
      return res.status(400).json({ error: "Answer going, maybe or not_going" });
    }
    const e = Number.isSafeInteger(id) ? await load(id) : null;
    const role = e ? await memberRole(req.user!.id, e.chat_kind, e.chat_id) : null;
    if (!e || !role) return res.status(404).json({ error: "Event not found" });
    if (e.canceled_at) return res.status(409).json({ error: "This event was canceled." });
    if (e.is_past) return res.status(409).json({ error: "This event is over." });
    if (response === "none") {
      await db.execute(sql`DELETE FROM chat_event_rsvps WHERE event_id = ${id} AND user_id = ${req.user!.id}`);
    } else {
      await db.execute(sql`
        INSERT INTO chat_event_rsvps (event_id, user_id, response) VALUES (${id}, ${req.user!.id}, ${response})
        ON CONFLICT (event_id, user_id) DO UPDATE SET response = EXCLUDED.response, updated_at = now()`);
    }
    res.json({ event: await view(e, req.user!.id, role) });
  });

  /** The maker changes the details. */
  app.put("/api/chat-events/:id", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const p = editSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ error: p.error.issues[0]?.message ?? "Check the details" });
    const e = Number.isSafeInteger(id) ? await load(id) : null;
    const role = e ? await memberRole(req.user!.id, e.chat_kind, e.chat_id) : null;
    if (!e || !role) return res.status(404).json({ error: "Event not found" });
    if (e.creator_id !== req.user!.id) return res.status(403).json({ error: "Only the person who made the event can change it." });
    if (e.canceled_at) return res.status(409).json({ error: "This event was canceled." });
    const startsAt = p.data.startsAt ? new Date(p.data.startsAt) : new Date(e.starts_at);
    const endsAt = p.data.endsAt === undefined ? (e.ends_at ? new Date(e.ends_at) : null) : p.data.endsAt ? new Date(p.data.endsAt) : null;
    const timesChanged = p.data.startsAt !== undefined || p.data.endsAt !== undefined;
    if (timesChanged) {
      const problem = eventTimeProblem(startsAt, endsAt, Date.now());
      if (problem) return res.status(400).json({ error: problem });
    }
    await db.execute(sql`
      UPDATE chat_events SET
        title = ${p.data.title ?? e.title},
        description = ${p.data.description === undefined ? e.description : p.data.description},
        location = ${p.data.location === undefined ? e.location : p.data.location},
        starts_at = ${startsAt.toISOString()}::timestamptz,
        ends_at = ${endsAt ? endsAt.toISOString() : null}::timestamptz,
        updated_at = now()
      WHERE id = ${id}`);
    const updated = (await load(id))!;
    await refreshMessageText(updated);
    await notifyChat(updated, req.user!.id, "Event changed", `${updated.title} was updated.`);
    res.json({ event: await view(updated, req.user!.id, role) });
  });

  /** Cancel: the maker or a group admin. */
  app.post("/api/chat-events/:id/cancel", requireAuth, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const e = Number.isSafeInteger(id) ? await load(id) : null;
    const role = e ? await memberRole(req.user!.id, e.chat_kind, e.chat_id) : null;
    if (!e || !role) return res.status(404).json({ error: "Event not found" });
    if (e.creator_id !== req.user!.id && role !== "admin") return res.status(403).json({ error: "Only the person who made the event or a group admin can cancel it." });
    if (!e.canceled_at) {
      await db.execute(sql`UPDATE chat_events SET canceled_at = now(), updated_at = now() WHERE id = ${id}`);
      if (e.call_link_token) await db.execute(sql`UPDATE call_links SET revoked_at = coalesce(revoked_at, now()) WHERE token = ${e.call_link_token}`);
      const updated = (await load(id))!;
      await refreshMessageText(updated);
      await notifyChat(updated, req.user!.id, "Event canceled", `${updated.title} was canceled.`);
    }
    res.json({ event: await view((await load(id))!, req.user!.id, role) });
  });
}
