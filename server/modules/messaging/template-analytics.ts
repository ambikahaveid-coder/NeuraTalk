/**
 * Template analytics, like WhatsApp's template_analytics (sent, delivered,
 * read, clicked per template, daily, up to 90 days back).
 *
 * Clicks:
 *  - quick-reply taps are already customer messages that carry
 *    metadata.buttonReply.messageId (the template message they answered);
 *  - website (URL) button taps: when a template message is sent, its URL
 *    buttons point at a short NeuraTalk link /r/<message>.<button>.<signature>
 *    that records the tap and forwards to the business's own address. Works
 *    in every app version (old APKs too). The original address is kept as
 *    `targetUrl`; only that stored address is ever redirected to (never one
 *    from the request), so the link can't be used as an open redirect.
 */
import type { Express, Request, Response } from "express";
import { createHmac, timingSafeEqual } from "crypto";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { PERMISSIONS } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requirePermission } from "../../role-middleware";
import { logger } from "../../observability";
import { pgIntArray } from "./pg-array";

const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];
export const MAX_ANALYTICS_DAYS = 90;

export async function ensureTemplateAnalyticsTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "template_button_clicks" (
      "id" bigserial PRIMARY KEY,
      "message_id" integer NOT NULL,
      "template_id" integer,
      "business_id" integer,
      "button_index" integer NOT NULL,
      "clicked_at" timestamp NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "template_button_clicks_template_idx" ON "template_button_clicks" ("template_id", "clicked_at")`);
}

function baseUrl(): string {
  const configured = String(process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^\s]+$/.test(configured) && !/placeholder|example/i.test(configured) ? configured : "https://neuratalk.in";
}
function signingKey(): string {
  return process.env.LINK_SIGNING_SECRET || process.env.SESSION_SECRET || "neuratalk-template-links";
}
function sign(messageId: number, index: number): string {
  return createHmac("sha256", signingKey()).update(`tpl-link:${messageId}:${index}`).digest("base64url").slice(0, 16);
}

type Button = { type?: string; url?: string; targetUrl?: string; [k: string]: unknown };

/**
 * Points a sent template message's URL buttons at the tracked link (in the
 * caller's transaction, right after the message row is inserted).
 */
export async function trackTemplateButtons(tx: unknown, messageId: number, metadata: Record<string, unknown> | null | undefined): Promise<void> {
  const isUrl = (b: Button | undefined) => b?.type === "url" && typeof b.url === "string";
  const track = (b: Button, i: number) => ({ ...b, targetUrl: b.targetUrl ?? b.url, url: `${baseUrl()}/r/${messageId}.${i}.${sign(messageId, i)}` });
  const buttons = Array.isArray(metadata?.buttons) ? (metadata!.buttons as Button[]) : [];
  // Carousel cards: one website button each, tracked as link 10 + card number.
  const cards = Array.isArray((metadata?.carousel as { cards?: unknown } | undefined)?.cards)
    ? ((metadata!.carousel as { cards: Array<{ buttons?: Button[] }> }).cards) : [];
  const cardLinks = cards.some((c) => isUrl(c.buttons?.[0]));
  if (!buttons.some(isUrl) && !cardLinks) return;
  const execute = (tx as { execute?: typeof db.execute })?.execute;
  if (typeof execute !== "function") return;
  if (buttons.some(isUrl)) {
    const tracked = buttons.map((b, i) => (isUrl(b) ? track(b, i) : b));
    await execute.call(tx, sql`
      UPDATE messaging_messages SET metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{buttons}', ${JSON.stringify(tracked)}::jsonb)
      WHERE id = ${messageId}`);
  }
  if (cardLinks) {
    const trackedCards = cards.map((c, i) => (isUrl(c.buttons?.[0]) ? { ...c, buttons: [track(c.buttons![0], 10 + i)] } : c));
    await execute.call(tx, sql`
      UPDATE messaging_messages SET metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{carousel,cards}', ${JSON.stringify(trackedCards)}::jsonb)
      WHERE id = ${messageId}`);
  }
}

/** The stored address behind tracked link `index` (0–9 message buttons, 10–19 carousel cards). */
function linkTarget(metadata: { buttons?: Button[]; carousel?: { cards?: Array<{ buttons?: Button[] }> } } | null | undefined, index: number): unknown {
  return index < 10 ? metadata?.buttons?.[index]?.targetUrl : metadata?.carousel?.cards?.[index - 10]?.buttons?.[0]?.targetUrl;
}

/** Daily per-template numbers for one business. */
export async function templateAnalytics(businessId: number, days: number, templateIds?: number[]) {
  const d = Math.min(MAX_ANALYTICS_DAYS, Math.max(1, Math.floor(days) || 30));
  const filter = templateIds?.length ? sql`AND m.template_id = ANY(${pgIntArray(templateIds)}::int[])` : sql``;
  const sent = rows<{ template_id: number; name: string | null; category: string | null; day: string; sent: number; delivered: number; read: number; failed: number }>(await db.execute(sql`
    SELECT m.template_id, t.name, t.category, to_char((m.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day,
      count(*)::int AS sent,
      count(*) FILTER (WHERE d.status IN ('delivered', 'read'))::int AS delivered,
      count(*) FILTER (WHERE d.status = 'read')::int AS read,
      count(*) FILTER (WHERE d.status = 'failed')::int AS failed
    FROM messaging_messages m
    JOIN business_conversations bc ON bc.conversation_id = m.conversation_id AND bc.business_id = ${businessId}
    LEFT JOIN templates t ON t.id = m.template_id
    LEFT JOIN LATERAL (
      SELECT dd.status FROM messaging_deliveries dd JOIN messaging_participants p ON p.id = dd.participant_id
      WHERE dd.message_id = m.id AND p.participant_type = 'customer' LIMIT 1) d ON true
    WHERE m.template_id IS NOT NULL AND m.created_at > now() - make_interval(days => ${d}) ${filter}
    GROUP BY 1, 2, 3, 4 ORDER BY 4 DESC`));
  const replies = rows<{ template_id: number; day: string; n: number }>(await db.execute(sql`
    SELECT t.template_id, to_char((r.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, count(*)::int AS n
    FROM messaging_messages r
    JOIN messaging_messages t ON t.id = (r.metadata->'buttonReply'->>'messageId')::int AND t.template_id IS NOT NULL
    JOIN business_conversations bc ON bc.conversation_id = t.conversation_id AND bc.business_id = ${businessId}
    WHERE r.metadata ? 'buttonReply' AND r.created_at > now() - make_interval(days => ${d})
      ${templateIds?.length ? sql`AND t.template_id = ANY(${pgIntArray(templateIds)}::int[])` : sql``}
    GROUP BY 1, 2`));
  const clicks = rows<{ template_id: number; day: string; n: number }>(await db.execute(sql`
    SELECT template_id, to_char((clicked_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, count(*)::int AS n
    FROM template_button_clicks WHERE business_id = ${businessId} AND clicked_at > now() - make_interval(days => ${d})
      ${templateIds?.length ? sql`AND template_id = ANY(${pgIntArray(templateIds)}::int[])` : sql``}
    GROUP BY 1, 2`));
  const key = (t: number, day: string) => `${t}|${day}`;
  const replyBy = new Map(replies.map((r) => [key(r.template_id, r.day), Number(r.n)]));
  const clickBy = new Map(clicks.map((c) => [key(c.template_id, c.day), Number(c.n)]));
  const byTemplate = new Map<number, { templateId: number; name: string | null; category: string | null; sent: number; delivered: number; read: number; failed: number; quickReplyTaps: number; linkClicks: number; days: Array<Record<string, unknown>> }>();
  for (const r of sent) {
    const t = byTemplate.get(r.template_id) ?? { templateId: r.template_id, name: r.name, category: r.category, sent: 0, delivered: 0, read: 0, failed: 0, quickReplyTaps: 0, linkClicks: 0, days: [] };
    const taps = replyBy.get(key(r.template_id, r.day)) ?? 0, linkClicks = clickBy.get(key(r.template_id, r.day)) ?? 0;
    t.sent += r.sent; t.delivered += r.delivered; t.read += r.read; t.failed += r.failed; t.quickReplyTaps += taps; t.linkClicks += linkClicks;
    t.days.push({ day: r.day, sent: r.sent, delivered: r.delivered, read: r.read, failed: r.failed, quickReplyTaps: taps, linkClicks });
    byTemplate.set(r.template_id, t);
  }
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
  return {
    days: d,
    templates: Array.from(byTemplate.values()).map((t) => ({
      ...t,
      deliveredRate: pct(t.delivered, t.sent), readRate: pct(t.read, t.delivered), clickRate: pct(t.quickReplyTaps + t.linkClicks, t.delivered),
    })).sort((a, b) => b.sent - a.sent),
  };
}

export function registerTemplateAnalyticsRoutes(app: Express): void {
  // Tracked website-button link (public: the customer's browser opens it).
  app.get("/r/:token", async (req: Request, res: Response) => {
    const m = /^(\d{1,10})\.(\d{1,2})\.([A-Za-z0-9_-]{16})$/.exec(String(req.params.token));
    if (!m) return res.status(404).send("This link isn't valid.");
    const messageId = Number(m[1]), index = Number(m[2]);
    const expected = Buffer.from(sign(messageId, index)), given = Buffer.from(m[3]);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return res.status(404).send("This link isn't valid.");
    try {
      const [row] = rows<{ metadata: Parameters<typeof linkTarget>[0]; template_id: number | null; business_id: number | null }>(await db.execute(sql`
        SELECT m.metadata, m.template_id, bc.business_id FROM messaging_messages m
        LEFT JOIN business_conversations bc ON bc.conversation_id = m.conversation_id WHERE m.id = ${messageId}`));
      const target = linkTarget(row?.metadata, index);
      if (!row || typeof target !== "string" || !/^https:\/\/\S+$/.test(target)) return res.status(404).send("This link isn't valid.");
      await db.execute(sql`
        INSERT INTO template_button_clicks (message_id, template_id, business_id, button_index) VALUES (${messageId}, ${row.template_id}, ${row.business_id}, ${index})`)
        .catch((e) => logger.warn("TemplateAnalytics", `click not recorded: ${String(e)}`));
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      return res.redirect(302, target);
    } catch (error) {
      logger.error("TemplateAnalytics", "redirect failed", error instanceof Error ? error : new Error(String(error)));
      return res.status(500).send("Something went wrong.");
    }
  });

  app.get("/api/business/:businessId/template-analytics", requireAuth, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_SEND), async (req: Request, res: Response) => {
    const businessId = Number(req.params.businessId);
    if (!Number.isSafeInteger(businessId) || businessId <= 0) return res.status(400).json({ success: false, error: "Invalid id" });
    const ids = String(req.query.templateIds ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 10);
    try {
      return res.json({ success: true, ...(await templateAnalytics(businessId, Number(req.query.days ?? 30), ids)) });
    } catch (error) {
      logger.error("TemplateAnalytics", "analytics failed", error instanceof Error ? error : new Error(String(error)));
      return res.status(500).json({ success: false, error: "Couldn't load template analytics." });
    }
  });
}
