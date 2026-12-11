/**
 * Business messaging account health: a quality rating and a daily messaging
 * limit for each business, so a business can only reach as many customers
 * as its track record earns -- the main protection against spam.
 *
 * - Quality (last 7 days): customers who blocked the business, turned off
 *   its offers, or reported it, out of the customers it messaged.
 * - Limit: unique customers per rolling 24 h that the business may START
 *   messaging (templates and campaigns). Same steps as WhatsApp since
 *   7 Oct 2025 (developers.facebook.com → messaging-limits):
 *     250 → 2,000: when NeuraTalk verified the business (blue tick), or it
 *       reached 2,000 different customers in 30 days without Low quality;
 *     2,000 → 10,000 → 100,000 → Unlimited: High quality and at least half
 *       the limit used on some day in the last 7 days.
 *   Like WhatsApp, low quality no longer lowers the limit: it stops it going
 *   up, and the templates customers dislike get paused (template-quality.ts).
 *   A NeuraTalk super admin can set and lock it.
 *
 * Replies inside a conversation the customer started are never limited.
 */
import { db } from "../../db";
import { organizations, customers, customerConsents, campaigns, campaignRecipients, abuseReports, CAMPAIGN_RECIPIENT_STATUS, CUSTOMER_CONSENT_STATUS } from "@shared/schema";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { listPolicyActions, enforcementOf, strikesOf, type PolicyAction, type EnforcementLevel } from "./policy";
import { getMessagePricesFor } from "./pricing";

/** "Unlimited" is stored as this number so every comparison keeps working. */
export const UNLIMITED_TIER = 1_000_000_000;
export const MESSAGING_TIERS = [250, 2000, 10_000, 100_000, UNLIMITED_TIER] as const;
export const DEFAULT_MESSAGING_TIER = MESSAGING_TIERS[0];
/** Tier names before Nov 2026 (1,000 was the old second step). */
const LEGACY_TIERS: Record<number, number> = { 1000: 2000 };
export const tierLabel = (tier: number) => (tier >= UNLIMITED_TIER ? "Unlimited" : tier.toLocaleString("en-IN"));
const LIMIT_SETTINGS_KEY = "messagingLimit";
const DAY_MS = 24 * 60 * 60 * 1000;
// Below this many customers reached in a week there is not enough signal.
const MIN_REACHED_FOR_RATING = 20;

export type MessagingQuality = "new" | "high" | "medium" | "low";

export interface StoredLimit {
  tier: number;
  // true: set by a NeuraTalk admin and not changed automatically.
  pinned: boolean;
  updatedAt: string | null;
}

export interface AccountHealth {
  quality: MessagingQuality;
  /** Limit the business set/earned (before a low-quality step down). */
  tier: number;
  /** What actually applies now. */
  effectiveLimit: number;
  pinned: boolean;
  usedLast24h: number;
  reachedLast7d: number;
  negative: { blocks: number; optOuts: number; reports: number };
  negativeRatePercent: number;
  nextTier: number | null;
  /** Plain-language next step for the business. */
  advice: string;
  /** NeuraTalk restricted / locked / disabled the account (null when nothing is in force). */
  restriction: { reason: string; since: string; level: Exclude<EnforcementLevel, "none">; until: string | null; actionId: number } | null;
  /** Active strikes in the last year (overturned ones don't count). */
  strikes: number;
  /** Warnings / restrictions / lifts from NeuraTalk, newest first. */
  notices: PolicyAction[];
  /** What each message costs now (paise). */
  prices: { marketingPaise: number; utilityPaise: number; otpPaise: number };
}

export function readStoredLimit(settings: unknown): StoredLimit {
  const raw = (settings as Record<string, unknown> | null)?.[LIMIT_SETTINGS_KEY] as Record<string, unknown> | undefined;
  const tier = LEGACY_TIERS[Number(raw?.tier)] ?? Number(raw?.tier);
  return {
    tier: (MESSAGING_TIERS as readonly number[]).includes(tier) ? tier : DEFAULT_MESSAGING_TIER,
    pinned: raw?.pinned === true,
    updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null,
  };
}

export function qualityFor(reached: number, negativeTotal: number): MessagingQuality {
  if (reached < MIN_REACHED_FOR_RATING) return "new";
  const rate = negativeTotal / reached;
  if (rate < 0.02) return "high";
  if (rate < 0.05) return "medium";
  return "low";
}

export function stepDown(tier: number): number {
  const i = (MESSAGING_TIERS as readonly number[]).indexOf(tier);
  return i > 0 ? MESSAGING_TIERS[i - 1] : MESSAGING_TIERS[0];
}

export function nextTierFor(tier: number): number | null {
  const i = (MESSAGING_TIERS as readonly number[]).indexOf(tier);
  return i >= 0 && i < MESSAGING_TIERS.length - 1 ? MESSAGING_TIERS[i + 1] : null;
}

/**
 * Unique customers this business started messaging since `since`: every
 * template it sent (campaigns, single template sends, order updates, OTP),
 * like WhatsApp counts business-initiated messages.
 */
async function customersMessagedSince(businessId: number, since: Date): Promise<Set<number>> {
  try {
    const r = await db.execute(sql`
      SELECT DISTINCT bc.customer_id FROM messaging_messages m
      JOIN business_conversations bc ON bc.conversation_id = m.conversation_id
      WHERE bc.business_id = ${businessId} AND m.message_type = 'template' AND m.created_at > ${since} AND bc.customer_id IS NOT NULL`);
    return new Set(((r as unknown as { rows?: Array<{ customer_id: number }> }).rows ?? []).map((x) => Number(x.customer_id)));
  } catch {
    // Older path (campaign sends only) if the query above can't run.
    const rows = await db.selectDistinct({ customerId: campaignRecipients.customerId })
      .from(campaignRecipients)
      .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
      .where(and(
        eq(campaigns.businessId, businessId),
        eq(campaignRecipients.status, CAMPAIGN_RECIPIENT_STATUS.SENT),
        gt(campaignRecipients.processedAt, since),
      ));
    return new Set(rows.map((r) => r.customerId));
  }
}

/** Most different customers reached on one India day in the last 7 days. */
async function busiestDayLast7(businessId: number): Promise<number> {
  try {
    const r = await db.execute(sql`
      SELECT coalesce(max(n), 0)::int AS n FROM (
        SELECT (m.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date AS d, count(DISTINCT bc.customer_id) AS n
        FROM messaging_messages m JOIN business_conversations bc ON bc.conversation_id = m.conversation_id
        WHERE bc.business_id = ${businessId} AND m.message_type = 'template' AND m.created_at > now() - interval '7 days'
        GROUP BY 1) x`);
    return Number(((r as unknown as { rows?: Array<{ n: number }> }).rows ?? [])[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

async function isVerified(businessId: number): Promise<boolean> {
  try {
    const [o] = await db.select({ verifiedAt: organizations.verifiedAt, status: organizations.status }).from(organizations).where(eq(organizations.id, businessId));
    return Boolean(o?.verifiedAt) && o?.status === "approved";
  } catch {
    return false;
  }
}

async function negativeSignals(businessId: number, since: Date) {
  const [blocks] = await db.select({ n: sql<number>`count(*)::int` }).from(customers)
    .where(and(eq(customers.businessId, businessId), gt(customers.blockedByCustomerAt, since)));
  // Turned off offers from their own app (a business changing it doesn't count).
  const [optOuts] = await db.select({ n: sql<number>`count(*)::int` }).from(customerConsents)
    .where(and(
      eq(customerConsents.businessId, businessId),
      eq(customerConsents.status, CUSTOMER_CONSENT_STATUS.REVOKED),
      eq(customerConsents.source, "customer_app"),
      gt(customerConsents.updatedAt, since),
    ));
  const [reports] = await db.select({ n: sql<number>`count(*)::int` }).from(abuseReports)
    .where(and(
      inArray(abuseReports.reportedEntityType, ["business", "organization"]),
      eq(abuseReports.reportedEntityId, businessId),
      gt(abuseReports.createdAt, since),
    ));
  return { blocks: blocks?.n ?? 0, optOuts: optOuts?.n ?? 0, reports: reports?.n ?? 0 };
}

async function saveLimit(businessId: number, limit: StoredLimit): Promise<void> {
  await db.update(organizations)
    .set({
      settings: sql`jsonb_set(coalesce(${organizations.settings}, '{}'::jsonb), ${`{${LIMIT_SETTINGS_KEY}}`}::text[], ${JSON.stringify(limit)}::jsonb)`,
    })
    .where(eq(organizations.id, businessId));
}

function adviceFor(h: Omit<AccountHealth, "advice">): string {
  if (h.restriction?.level === "locked" || h.restriction?.level === "disabled") {
    return `NeuraTalk ${h.restriction.level} your account: ${h.restriction.reason} No messages can be sent. If you think this is wrong, ask for a review below.`;
  }
  if (h.restriction) {
    const until = h.restriction.until ? ` until ${new Date(h.restriction.until).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "";
    return `NeuraTalk paused your campaigns${until}: ${h.restriction.reason} Replies to customers still work. If you think this is wrong, ask for a review below.`;
  }
  if (h.quality === "low") {
    return "Many customers blocked you, turned off your offers or reported you this week. Send fewer promotions, only to people who asked for them. Your limit can't go up until this improves, and templates customers dislike get paused.";
  }
  if (h.quality === "medium") {
    return "Some customers are blocking you or turning off offers. Keep messages useful and relevant to stay at High quality.";
  }
  if (h.nextTier && !h.pinned && h.tier === MESSAGING_TIERS[0]) {
    return `Get your business verified by NeuraTalk (blue tick), or reach 2,000 different customers in 30 days, to move up to 2,000 customers a day.`;
  }
  if (h.nextTier && !h.pinned) {
    return `Keep quality High and reach at least ${Math.ceil(h.tier / 2).toLocaleString("en-IN")} customers in one day to move up to ${tierLabel(h.nextTier)} customers a day.`;
  }
  if (h.pinned) return "Your limit is set by NeuraTalk. Contact support to change it.";
  return "You have the highest limit.";
}

/**
 * Current health; also applies an earned automatic step up (not when pinned
 * by an admin): High quality and at least half the limit used in some
 * recent day -- approximated by unique customers in the last 24 h.
 */
export async function getAccountHealth(businessId: number): Promise<AccountHealth | null> {
  const [org] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, businessId));
  if (!org) return null;
  const stored = readStoredLimit(org.settings);
  const now = Date.now();
  const [day, week, negative] = await Promise.all([
    customersMessagedSince(businessId, new Date(now - DAY_MS)),
    customersMessagedSince(businessId, new Date(now - 7 * DAY_MS)),
    negativeSignals(businessId, new Date(now - 7 * DAY_MS)),
  ]);
  const negativeTotal = negative.blocks + negative.optOuts + negative.reports;
  const quality = qualityFor(week.size, negativeTotal);

  let tier = stored.tier;
  const next = nextTierFor(tier);
  if (!stored.pinned && next) {
    let earned = false;
    if (tier === MESSAGING_TIERS[0]) {
      // 250 → 2,000: verified business, or 2,000 different customers in 30 days without Low quality.
      earned = quality !== "low" && ((await isVerified(businessId))
        || (await customersMessagedSince(businessId, new Date(now - 30 * DAY_MS))).size >= 2000);
    } else {
      earned = quality === "high" && (await busiestDayLast7(businessId)) >= tier / 2;
    }
    if (earned) {
      const previous = tier;
      tier = next;
      await saveLimit(businessId, { tier, pinned: false, updatedAt: new Date(now).toISOString() });
      // Like WhatsApp's account_update webhook (messaging limit upgraded).
      void import("../webhooks/service").then((m) => m.emitBusinessEvent(businessId, "account.update", {
        event: "MESSAGING_LIMIT_UPGRADED", previousLimit: previous, limit: tier, unlimited: tier >= UNLIMITED_TIER,
      })).catch(() => undefined);
    }
  }
  const rawTier = Number(((org.settings as Record<string, unknown> | null)?.[LIMIT_SETTINGS_KEY] as { tier?: unknown } | undefined)?.tier);
  if (tier === stored.tier && LEGACY_TIERS[rawTier]) {
    // A legacy tier (1,000) is read as 2,000: save it so every screen agrees.
    await saveLimit(businessId, stored);
  }

  const [history, prices] = await Promise.all([listPolicyActions(businessId, 50), getMessagePricesFor(businessId)]);
  const notices = history.slice(0, 10);
  const enforcement = enforcementOf(history);
  const restricted = enforcement.action;

  const base: Omit<AccountHealth, "advice"> = {
    quality,
    tier,
    restriction: restricted && enforcement.level !== "none"
      ? { reason: restricted.reason, since: restricted.createdAt, level: enforcement.level, until: enforcement.until, actionId: restricted.id }
      : null,
    strikes: strikesOf(history),
    notices,
    prices: { marketingPaise: prices.marketingPaise, utilityPaise: prices.utilityPaise, otpPaise: prices.otpPaise },
    // Like WhatsApp since Oct 2025: low quality doesn't lower the limit (templates get paused instead).
    effectiveLimit: restricted ? 0 : tier,
    pinned: stored.pinned,
    usedLast24h: day.size,
    reachedLast7d: week.size,
    negative,
    negativeRatePercent: week.size > 0 ? Math.round((negativeTotal / week.size) * 1000) / 10 : 0,
    nextTier: nextTierFor(tier),
  };
  return { ...base, advice: adviceFor(base) };
}

/** Super admin: set (and optionally lock) a business's daily limit. */
export async function setMessagingLimit(businessId: number, tier: number, pinned: boolean): Promise<StoredLimit> {
  if (!(MESSAGING_TIERS as readonly number[]).includes(tier)) throw new Error("Unknown messaging limit");
  const limit: StoredLimit = { tier, pinned, updatedAt: new Date().toISOString() };
  await saveLimit(businessId, limit);
  return limit;
}

/**
 * Per-campaign-run gate: allows a send if the customer was already messaged
 * in the last 24 h (no new conversation) or the business is under its
 * limit. Counts in memory during one run, starting from the database.
 */
export async function createDailyMessagingGate(businessId: number) {
  const health = await getAccountHealth(businessId);
  const limit = health?.effectiveLimit ?? DEFAULT_MESSAGING_TIER;
  const restricted = Boolean(health?.restriction);
  const reached = await customersMessagedSince(businessId, new Date(Date.now() - DAY_MS));
  return {
    limit,
    restricted,
    allow(customerId: number): boolean {
      // A restriction by NeuraTalk stops every campaign send.
      if (restricted) return false;
      if (reached.has(customerId)) return true;
      if (reached.size >= limit) return false;
      reached.add(customerId);
      return true;
    },
  };
}
