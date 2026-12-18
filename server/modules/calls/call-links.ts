/**
 * Call links (like WhatsApp "Create call link").
 *
 * Someone makes a link: neuratalk.in/call/<token>. Anyone with a NeuraTalk
 * account who opens it joins the same group call. The first person to open
 * it starts the call (nobody is rung); later people join that call while it
 * is going. When everyone has left, the next person starts a fresh call on
 * the same link. A link works for 30 days, and its maker can turn it off.
 * It's an ordinary NeuraTalk group call: free, translation only on the
 * starter's AI minutes, same as any group call.
 */
import { languageForInitiator, isCallLanguageRequired, callLanguageRequiredBody } from "../../call-language";
import type { Express, Request, Response } from "express";
import crypto from "crypto";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth } from "../../role-middleware";
import * as svc from "./service";
import { logger } from "../../observability";

const PUBLIC_BASE = "https://neuratalk.in";
export const CALL_LINK_DAYS = 30;
export const MAX_ACTIVE_LINKS = 20;
/** Room size for a link call: voice rooms hold more people than video. */
export const CALL_LINK_ROOM = { voice: 32, video: 8 } as const;

export async function ensureCallLinksTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "call_links" (
      "id" serial PRIMARY KEY,
      "token" text NOT NULL,
      "creator_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "call_type" text NOT NULL DEFAULT 'voice',
      "title" text,
      "active_call_id" text,
      "join_count" integer NOT NULL DEFAULT 0,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "expires_at" timestamp NOT NULL,
      "last_used_at" timestamp,
      "revoked_at" timestamp
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "call_links_token" ON "call_links" ("token")`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "call_links_creator" ON "call_links" ("creator_id", "created_at" DESC)`);
}

export const callLinkUrl = (token: string) => `${PUBLIC_BASE}/call/${token}`;

/** Accepts a bare token or any link that ends in /call/<token>. */
export function callTokenFrom(input: string): string | null {
  const s = String(input ?? "").trim();
  const m = s.match(/\/call\/([A-Za-z0-9_-]{12,64})(?:[/?#].*)?$/) ?? s.match(/^([A-Za-z0-9_-]{12,64})$/);
  return m ? m[1] : null;
}

type LinkRow = {
  id: number; token: string; creator_id: number; call_type: string; title: string | null;
  active_call_id: string | null; join_count: number; created_at: string; expires_at: string;
  last_used_at: string | null; revoked_at: string | null; usable: boolean; creator_name?: string | null;
};

async function linkByToken(token: string): Promise<LinkRow | null> {
  const r = await db.execute(sql`
    SELECT l.*, (l.revoked_at IS NULL AND l.expires_at > now()) AS usable,
      coalesce(nullif(trim(u.display_name), ''), u.username) AS creator_name
    FROM call_links l JOIN users u ON u.id = l.creator_id
    WHERE l.token = ${token}`);
  return (r.rows[0] as LinkRow) ?? null;
}

/**
 * The link's call, if it is really still going. A call that is over a minute
 * old with nobody left in the room (say the app was closed without hanging
 * up) counts as over, so the next person starts a fresh one.
 */
async function liveCallOf(link: LinkRow): Promise<string | null> {
  const callId = link.active_call_id;
  if (!callId) return null;
  if (!(await svc.isActiveSmartCall(callId).catch(() => false))) return null;
  const record = await svc.getSmartCall(callId).catch(() => null);
  const ageMs = record?.createdAt ? Date.now() - Date.parse(record.createdAt) : 0;
  if (ageMs > 60_000) {
    const people = await svc.countOthersInRoom(callId, "").catch(() => null);
    if (people === 0) {
      await svc.endCallById(callId, "call_link_empty").catch(() => undefined);
      return null;
    }
  }
  return callId;
}

function linkJson(l: LinkRow, inCall: boolean, me: number) {
  return {
    id: l.id,
    token: l.token,
    url: callLinkUrl(l.token),
    callType: l.call_type === "video" ? "video" : "voice",
    title: l.title,
    createdBy: l.creator_name ?? null,
    mine: Number(l.creator_id) === me,
    joins: Number(l.join_count),
    createdAt: l.created_at,
    expiresAt: l.expires_at,
    turnedOff: !!l.revoked_at,
    usable: !!l.usable,
    inCall,
  };
}

function goneMessage(l: LinkRow): string {
  return l.revoked_at ? "This call link was turned off." : "This call link has expired. Ask for a new one.";
}

const joinJson = (r: { callId: string; livekitUrl?: string; livekitToken?: string }, callType: string, title: string | null, started: boolean) => ({
  success: true,
  callId: r.callId,
  joinMethod: "conference",
  livekitUrl: r.livekitUrl,
  livekitToken: r.livekitToken,
  callType: callType === "video" ? "video" : "voice",
  title,
  started,
});

/** Make a link (also used by group events that come with a call). */
export async function createCallLink(userId: number, callType: "voice" | "video", title: string | null): Promise<string> {
  const token = crypto.randomBytes(12).toString("base64url");
  await db.execute(sql`
    INSERT INTO call_links (token, creator_id, call_type, title, expires_at)
    VALUES (${token}, ${userId}, ${callType}, ${title}, now() + make_interval(days => ${CALL_LINK_DAYS}))`);
  return token;
}

export function registerCallLinkRoutes(app: Express): void {
  /** Make a link. */
  app.post("/api/call-links", requireAuth, async (req: Request, res: Response) => {
    const me = Number(req.user!.id);
    const callType = req.body?.callType === "video" ? "video" : "voice";
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 60) || null : null;
    const r = await db.execute(sql`
      SELECT count(*)::int AS n FROM call_links
      WHERE creator_id = ${me} AND revoked_at IS NULL AND expires_at > now()`);
    if (Number((r.rows[0] as any)?.n ?? 0) >= MAX_ACTIVE_LINKS) {
      return res.status(400).json({ error: `You can have up to ${MAX_ACTIVE_LINKS} call links. Turn an old one off first.` });
    }
    const token = await createCallLink(me, callType, title);
    const link = await linkByToken(token);
    res.status(201).json({ success: true, link: linkJson(link!, false, me) });
  });

  /** My links (newest first, last 50). */
  app.get("/api/me/call-links", requireAuth, async (req: Request, res: Response) => {
    const me = Number(req.user!.id);
    const r = await db.execute(sql`
      SELECT l.*, (l.revoked_at IS NULL AND l.expires_at > now()) AS usable,
        coalesce(nullif(trim(u.display_name), ''), u.username) AS creator_name
      FROM call_links l JOIN users u ON u.id = l.creator_id
      WHERE l.creator_id = ${me} ORDER BY l.created_at DESC LIMIT 50`);
    const rows = r.rows as LinkRow[];
    const links = await Promise.all(rows.map(async (l) => linkJson(l, l.usable ? !!(await liveCallOf(l)) : false, me)));
    res.json({ success: true, links });
  });

  /** What the person sees before joining. */
  app.get("/api/call-links/:token", requireAuth, async (req: Request, res: Response) => {
    const token = callTokenFrom(req.params.token);
    const link = token ? await linkByToken(token) : null;
    if (!link) return res.status(404).json({ error: "This call link isn't valid." });
    const inCall = link.usable ? !!(await liveCallOf(link)) : false;
    res.json({ success: true, link: { ...linkJson(link, inCall, Number(req.user!.id)), ...(link.usable ? {} : { message: goneMessage(link) }) } });
  });

  /** Join the link's call, or start it if nobody is on it. */
  app.post("/api/call-links/:token/join", requireAuth, async (req: Request, res: Response) => {
    const token = callTokenFrom(req.params.token);
    const link = token ? await linkByToken(token) : null;
    if (!link) return res.status(404).json({ error: "This call link isn't valid." });
    if (!link.usable) return res.status(410).json({ error: goneMessage(link) });
    const user = req.user!;
    const me = String(user.id);
    const callType = link.call_type === "video" ? "video" : "voice";
    try {
      // Up to two tries: if someone else started the call at the same moment, join theirs.
      for (let attempt = 0; attempt < 2; attempt++) {
        const fresh = attempt === 0 ? link : await linkByToken(link.token);
        const live = fresh ? await liveCallOf(fresh) : null;
        if (live) {
          const joined = await svc.addConferenceParticipant(live, me);
          if (joined) {
            await db.execute(sql`UPDATE call_links SET join_count = join_count + 1, last_used_at = now() WHERE id = ${link.id}`);
            return res.json(joinJson(joined, callType, link.title, false));
          }
        }
        const started = await svc.initiateConference({
          hostId: me,
          hostUsername: user.displayName?.trim() || user.username,
          hostLanguage: languageForInitiator(user, null, req.body?.callLanguageAware === true),
          participantIds: [],
          title: link.title || `${link.creator_name || "NeuraTalk"}'s call`,
          callType,
          roomSize: CALL_LINK_ROOM[callType],
          extraMetadata: { callLinkId: link.id },
        });
        // Claim the link for this call only if nobody else claimed it meanwhile.
        const claimed = await db.execute(sql`
          UPDATE call_links SET active_call_id = ${started.callId}, join_count = join_count + 1, last_used_at = now()
          WHERE id = ${link.id} AND active_call_id IS NOT DISTINCT FROM ${fresh?.active_call_id ?? null}
          RETURNING id`);
        if (claimed.rows.length) {
          return res.status(201).json(joinJson(started, callType, link.title, true));
        }
        await svc.endCallById(started.callId, "call_link_race").catch(() => undefined);
      }
      return res.status(409).json({ error: "Couldn't join just now. Try again." });
    } catch (e: any) {
      if (isCallLanguageRequired(e)) return res.status(409).json(callLanguageRequiredBody(e.offending));
      const busy = e?.message === "CONCURRENT_CALL_RESTRICTED";
      if (!busy) logger.error("CallLinks", `join failed: ${e?.message}`, e);
      return res.status(busy ? 409 : e?.message === "PAYMENT_REQUIRED" || e?.message === "INSUFFICIENT_BALANCE" ? 402 : 500)
        .json({ error: busy ? "You're already on a call." : "Couldn't join the call." });
    }
  });

  /** Turn a link off (only its maker). */
  app.post("/api/call-links/:token/turn-off", requireAuth, async (req: Request, res: Response) => {
    const token = callTokenFrom(req.params.token);
    const link = token ? await linkByToken(token) : null;
    if (!link) return res.status(404).json({ error: "This call link isn't valid." });
    if (Number(link.creator_id) !== Number(req.user!.id)) return res.status(403).json({ error: "Only the person who made this link can turn it off." });
    await db.execute(sql`UPDATE call_links SET revoked_at = coalesce(revoked_at, now()) WHERE id = ${link.id}`);
    res.json({ success: true });
  });
}
