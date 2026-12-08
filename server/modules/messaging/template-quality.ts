/**
 * Template quality and pausing, the way WhatsApp does it
 * (developers.facebook.com → templates/template-quality and template-pausing):
 *
 *  - Each marketing / utility template gets a quality rating from how the
 *    customers who received it reacted: blocked the business, turned off its
 *    offers, or reported it. High (green), Medium (yellow), Low (red), or
 *    Pending until enough people got it.
 *  - A template that reaches Low is paused: 3 hours the first time, 6 hours
 *    the second time, and disabled the third time. A paused template can't be
 *    sent and nobody is charged for it. After a pause the rating starts again
 *    from the feedback that came after it.
 *  - NeuraTalk (super admin) can re-enable a disabled template after the
 *    business fixes it (WhatsApp: appeal).
 *
 * Table `template_quality` is created at startup (additive).
 */
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { CUSTOMER_CONSENT_STATUS } from "@shared/schema";

export type TemplateQuality = "unknown" | "high" | "medium" | "low";
export const PAUSE_HOURS = [3, 6] as const;
const MIN_RECIPIENTS = 20;
const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];

export async function ensureTemplateQualityTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "template_quality" (
      "template_id" integer PRIMARY KEY,
      "business_id" integer NOT NULL,
      "quality" text NOT NULL DEFAULT 'unknown',
      "recipients" integer NOT NULL DEFAULT 0,
      "negative" integer NOT NULL DEFAULT 0,
      "pause_count" integer NOT NULL DEFAULT 0,
      "paused_until" timestamp,
      "disabled_at" timestamp,
      "counting_since" timestamp,
      "updated_at" timestamp DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "template_quality_business_idx" ON "template_quality" ("business_id")`);
  // Who got a template recently (the rating query runs on template sends).
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "messaging_messages_template_created_idx" ON "messaging_messages" ("template_id", "created_at") WHERE "template_id" IS NOT NULL`);
}

export interface TemplateQualityState {
  templateId: number;
  quality: TemplateQuality;
  recipients: number;
  negative: number;
  pauseCount: number;
  pausedUntil: string | null;
  disabled: boolean;
  /** "active" | "paused" | "disabled" */
  status: "active" | "paused" | "disabled";
}

export function ratingFor(recipients: number, negative: number): TemplateQuality {
  if (recipients < MIN_RECIPIENTS) return "unknown";
  const rate = negative / recipients;
  if (rate < 0.02) return "high";
  if (rate < 0.05) return "medium";
  return "low";
}

type Row = { template_id: number; business_id: number; quality: string; recipients: number; negative: number; pause_count: number; paused_until: Date | null; disabled_at: Date | null; counting_since: Date | null };

function present(templateId: number, r: Row | undefined): TemplateQualityState {
  const pausedUntil = r?.paused_until ? new Date(r.paused_until) : null;
  const paused = Boolean(pausedUntil && pausedUntil.getTime() > Date.now());
  return {
    templateId,
    quality: (r?.quality as TemplateQuality) ?? "unknown",
    recipients: Number(r?.recipients ?? 0),
    negative: Number(r?.negative ?? 0),
    pauseCount: Number(r?.pause_count ?? 0),
    pausedUntil: paused ? pausedUntil!.toISOString() : null,
    disabled: Boolean(r?.disabled_at),
    status: r?.disabled_at ? "disabled" : paused ? "paused" : "active",
  };
}

/** Customers who got this template (since `since`) and how many of them reacted badly afterwards. */
async function signals(templateId: number, businessId: number, since: Date) {
  const [r] = rows<{ recipients: number; negative: number }>(await db.execute(sql`
    WITH got AS (
      SELECT bc.customer_id, min(m.created_at) AS first_at
      FROM messaging_messages m JOIN business_conversations bc ON bc.conversation_id = m.conversation_id
      WHERE m.template_id = ${templateId} AND bc.business_id = ${businessId} AND m.created_at > ${since} AND bc.customer_id IS NOT NULL
      GROUP BY bc.customer_id
    )
    SELECT (SELECT count(*)::int FROM got) AS recipients,
      (SELECT count(*)::int FROM got g JOIN customers c ON c.id = g.customer_id
        WHERE (c.blocked_by_customer_at IS NOT NULL AND c.blocked_by_customer_at >= g.first_at)
           OR EXISTS (SELECT 1 FROM customer_consents cc WHERE cc.customer_id = c.id AND cc.status = ${CUSTOMER_CONSENT_STATUS.REVOKED}
                        AND cc.source = 'customer_app' AND cc.updated_at >= g.first_at)
           OR (c.linked_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM abuse_reports a WHERE a.reporter_user_id = c.linked_user_id
                        AND a.reported_entity_type IN ('business', 'organization') AND a.reported_entity_id = ${businessId} AND a.created_at >= g.first_at))
      ) AS negative`));
  return { recipients: Number(r?.recipients ?? 0), negative: Number(r?.negative ?? 0) };
}

async function load(templateId: number): Promise<Row | undefined> {
  return rows<Row>(await db.execute(sql`SELECT * FROM template_quality WHERE template_id = ${templateId}`))[0];
}

/**
 * Re-rates a template and pauses / disables it when it reached Low.
 * Returns the state after the check. Never throws (a quality problem must
 * not break sending); on a database error it reports "active".
 */
export async function checkTemplate(templateId: number, businessId: number): Promise<TemplateQualityState> {
  try {
    let r = await load(templateId);
    const now = Date.now();
    if (r?.disabled_at) return present(templateId, r);
    if (r?.paused_until && new Date(r.paused_until).getTime() > now) return present(templateId, r);
    // After a pause, rate only on feedback that came after it.
    const weekAgo = new Date(now - 7 * 86_400_000);
    const since = r?.counting_since && new Date(r.counting_since) > weekAgo ? new Date(r.counting_since) : weekAgo;
    const s = await signals(templateId, businessId, since);
    const quality = ratingFor(s.recipients, s.negative);
    const previousQuality = (r?.quality as TemplateQuality | undefined) ?? "unknown";
    if (quality === "low") {
      const count = Number(r?.pause_count ?? 0) + 1;
      const disable = count > PAUSE_HOURS.length;
      const hours = disable ? 0 : PAUSE_HOURS[count - 1];
      r = rows<Row>(await db.execute(sql`
        INSERT INTO template_quality (template_id, business_id, quality, recipients, negative, pause_count, paused_until, disabled_at, counting_since, updated_at)
        VALUES (${templateId}, ${businessId}, 'low', ${s.recipients}, ${s.negative}, ${count},
          ${disable ? null : sql`now() + make_interval(hours => ${hours})`}, ${disable ? sql`now()` : null},
          ${disable ? null : sql`now() + make_interval(hours => ${hours})`}, now())
        ON CONFLICT (template_id) DO UPDATE SET quality = 'low', recipients = EXCLUDED.recipients, negative = EXCLUDED.negative,
          pause_count = EXCLUDED.pause_count, paused_until = EXCLUDED.paused_until, disabled_at = EXCLUDED.disabled_at,
          counting_since = EXCLUDED.counting_since, updated_at = now()
        RETURNING *`))[0];
      const state = present(templateId, r);
      notifyTemplate(businessId, "template.quality_update", { templateId, previousQuality, quality: "low", recipients: s.recipients, negative: s.negative });
      notifyTemplate(businessId, "template.status_update", { templateId, status: state.status, pausedUntil: state.pausedUntil, pauseCount: state.pauseCount, reason: "low_quality" });
      return state;
    }
    r = rows<Row>(await db.execute(sql`
      INSERT INTO template_quality (template_id, business_id, quality, recipients, negative, updated_at)
      VALUES (${templateId}, ${businessId}, ${quality}, ${s.recipients}, ${s.negative}, now())
      ON CONFLICT (template_id) DO UPDATE SET quality = EXCLUDED.quality, recipients = EXCLUDED.recipients, negative = EXCLUDED.negative, updated_at = now()
      RETURNING *`))[0];
    if (quality !== previousQuality) notifyTemplate(businessId, "template.quality_update", { templateId, previousQuality, quality, recipients: s.recipients, negative: s.negative });
    return present(templateId, r);
  } catch {
    return present(templateId, undefined);
  }
}

/** Plain-language reason a paused or disabled template can't be sent. */
export function blockedMessage(s: TemplateQualityState): string | null {
  if (s.status === "disabled") return "This template was turned off because many customers blocked you or turned off your offers after getting it. Change the message and ask NeuraTalk support to turn it back on.";
  if (s.status === "paused") {
    const until = s.pausedUntil ? new Date(s.pausedUntil).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "later";
    return `This template is paused until ${until} because customers reacted badly to it. Nobody was charged.`;
  }
  return null;
}

/** States of all of a business's templates (for the Templates screen). */
export async function listTemplateQuality(businessId: number): Promise<Array<TemplateQualityState & { name: string | null }>> {
  try {
    return rows<Row & { name: string | null }>(await db.execute(sql`
      SELECT q.*, t.name FROM template_quality q LEFT JOIN templates t ON t.id = q.template_id
      WHERE q.business_id = ${businessId} ORDER BY q.updated_at DESC`)).map((r) => ({ ...present(r.template_id, r), name: r.name ?? null }));
  } catch {
    return [];
  }
}

/** Super admin: turn a disabled or paused template back on (rating starts fresh). */
export async function reenableTemplate(templateId: number): Promise<boolean> {
  const done = rows<{ template_id: number; business_id: number }>(await db.execute(sql`
    UPDATE template_quality SET disabled_at = NULL, paused_until = NULL, pause_count = 0, quality = 'unknown',
      counting_since = now(), updated_at = now()
    WHERE template_id = ${templateId} RETURNING template_id, business_id`));
  if (done[0]) notifyTemplate(done[0].business_id, "template.status_update", { templateId, status: "active", reason: "reenabled_by_neuratalk" });
  return done.length > 0;
}

/** Webhook to the business's own server (like WhatsApp's template status / quality webhooks). */
function notifyTemplate(businessId: number, event: "template.status_update" | "template.quality_update", data: Record<string, unknown>): void {
  void import("../webhooks/service").then((m) => m.emitBusinessEvent(businessId, event, data)).catch(() => undefined);
}
