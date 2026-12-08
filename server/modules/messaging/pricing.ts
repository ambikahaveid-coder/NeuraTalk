/**
 * Business message prices, set by the NeuraTalk super admin (one row,
 * `business_message_prices`, created at startup), modelled on how the
 * WhatsApp Business Platform charges (developers.facebook.com, pricing page,
 * read 27 Nov 2026):
 *
 *  - Per delivered message, by category: marketing, utility, authentication
 *    (OTP) and service (a reply inside the 24-hour window a customer opened).
 *  - Service: the first `freeServicePerMonth` replies each calendar month are
 *    free (WhatsApp: 1,000 per number), then `servicePaise` each. NeuraTalk's
 *    default service price is 0, so replies stay free unless the admin sets it.
 *  - Free entry point: a customer who started the chat from a NeuraTalk ad
 *    gets every message free for `freeEntryHours` (WhatsApp: 72 h / 7 days
 *    after a click-to-WhatsApp ad). The ad chat itself is paid in business-ads.
 *  - Volume tiers: utility and authentication get cheaper as a business sends
 *    more in a calendar month (WhatsApp does the same per market).
 *  - Undelivered messages are refunded (message-refunds.ts): WhatsApp only
 *    charges for delivered messages.
 *
 * Partners (resellers): NeuraTalk sells to a partner at its wholesale rate;
 * the partner may sell to its businesses at its own selling rate. The business
 * pays the selling rate and the difference is the partner's earning
 * (partner_earnings_daily, settled into the partner wallet daily).
 */
import { db } from "../../db";
import { sql } from "drizzle-orm";

export type VolumeTier = { fromMessages: number; discountPercent: number };

export interface MessagePrices {
  marketingPaise: number;
  utilityPaise: number;
  otpPaise: number;
  /** A business reply inside the 24-hour window, after the free ones this month. */
  servicePaise: number;
  freeServicePerMonth: number;
  /** Hours every message is free after a customer starts a chat from a NeuraTalk ad. 0 = off. */
  freeEntryHours: number;
  /** Monthly discounts for utility and authentication (OTP) messages. */
  volumeTiers: VolumeTier[];
  updatedAt: string | null;
}

export const DEFAULT_PRICES: MessagePrices = {
  marketingPaise: 10, utilityPaise: 10, otpPaise: 15,
  servicePaise: 0, freeServicePerMonth: 1000, freeEntryHours: 72, volumeTiers: [],
  updatedAt: null,
};

/** What WhatsApp charges in India (list rates per delivered message, Meta rate card from 1 Jan 2026). Shown to admins for comparison only. */
export const WHATSAPP_INDIA_REFERENCE = {
  marketingPaise: 86.31, utilityPaise: 11.5, authenticationPaise: 11.5,
  freeServicePerMonth: 1000, source: "Meta India rate card from 1 Jan 2026, as published by Indian WhatsApp partners (excl. 18% GST)", checkedOn: "2026-11-27",
};

const CACHE_MS = 60_000;
let cache: { at: number; value: MessagePrices } | null = null;

export async function ensurePricesTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_message_prices" (
      "id" integer PRIMARY KEY DEFAULT 1,
      "marketing_paise" integer NOT NULL DEFAULT 10,
      "utility_paise" integer NOT NULL DEFAULT 10,
      "otp_paise" integer NOT NULL DEFAULT 15,
      "updated_by" integer,
      "updated_at" timestamp DEFAULT now(),
      CONSTRAINT "business_message_prices_single_row" CHECK ("id" = 1)
    )`);
  await db.execute(sql`ALTER TABLE "business_message_prices" ADD COLUMN IF NOT EXISTS "service_paise" integer NOT NULL DEFAULT 0`);
  await db.execute(sql`ALTER TABLE "business_message_prices" ADD COLUMN IF NOT EXISTS "free_service_per_month" integer NOT NULL DEFAULT 1000`);
  await db.execute(sql`ALTER TABLE "business_message_prices" ADD COLUMN IF NOT EXISTS "free_entry_hours" integer NOT NULL DEFAULT 72`);
  await db.execute(sql`ALTER TABLE "business_message_prices" ADD COLUMN IF NOT EXISTS "volume_tiers" jsonb NOT NULL DEFAULT '[]'::jsonb`);
  // What each charged message cost, so an undelivered one can be refunded (message-refunds.ts).
  await db.execute(sql`ALTER TABLE "messaging_messages" ADD COLUMN IF NOT EXISTS "charged_paise" integer`);
  await db.execute(sql`ALTER TABLE "messaging_messages" ADD COLUMN IF NOT EXISTS "charge_category" text`);
  await db.execute(sql`ALTER TABLE "messaging_messages" ADD COLUMN IF NOT EXISTS "charge_partner_id" integer`);
  await db.execute(sql`ALTER TABLE "messaging_messages" ADD COLUMN IF NOT EXISTS "charge_partner_share_paise" integer`);
  await db.execute(sql`ALTER TABLE "messaging_messages" ADD COLUMN IF NOT EXISTS "refunded_at" timestamp`);
  // Time-to-live: not delivered by then = dropped (never shown later) and refunded, like WhatsApp.
  await db.execute(sql`ALTER TABLE "messaging_messages" ADD COLUMN IF NOT EXISTS "expires_at" timestamp`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "messaging_messages_unrefunded_idx" ON "messaging_messages" ("created_at")
    WHERE "charged_paise" > 0 AND "refunded_at" IS NULL`);
}

function rows(result: unknown): Record<string, unknown>[] {
  return ((result as { rows?: Record<string, unknown>[] }).rows ?? (result as Record<string, unknown>[])) || [];
}

export function cleanVolumeTiers(raw: unknown): VolumeTier[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((t) => ({ fromMessages: Math.floor(Number((t as VolumeTier)?.fromMessages)), discountPercent: Math.floor(Number((t as VolumeTier)?.discountPercent)) }))
    .filter((t) => Number.isFinite(t.fromMessages) && t.fromMessages > 0 && Number.isFinite(t.discountPercent) && t.discountPercent > 0 && t.discountPercent < 100)
    .sort((a, b) => a.fromMessages - b.fromMessages)
    .slice(0, 6);
}

export async function getMessagePrices(): Promise<MessagePrices> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    const [row] = rows(await db.execute(sql`SELECT * FROM business_message_prices WHERE id = 1`));
    const num = (v: unknown, d: number) => (v === null || v === undefined ? d : Number(v));
    const value: MessagePrices = row
      ? {
          marketingPaise: Number(row.marketing_paise),
          utilityPaise: Number(row.utility_paise),
          otpPaise: Number(row.otp_paise),
          servicePaise: num(row.service_paise, DEFAULT_PRICES.servicePaise),
          freeServicePerMonth: num(row.free_service_per_month, DEFAULT_PRICES.freeServicePerMonth),
          freeEntryHours: num(row.free_entry_hours, DEFAULT_PRICES.freeEntryHours),
          volumeTiers: cleanVolumeTiers(row.volume_tiers),
          updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : null,
        }
      : DEFAULT_PRICES;
    cache = { at: Date.now(), value };
    return value;
  } catch {
    // Table missing (startup not run yet) or a database blip: last known or defaults.
    return cache?.value ?? DEFAULT_PRICES;
  }
}

export interface PriceInput {
  marketingPaise: number; utilityPaise: number; otpPaise: number;
  servicePaise?: number; freeServicePerMonth?: number; freeEntryHours?: number; volumeTiers?: VolumeTier[];
}

export async function setMessagePrices(input: PriceInput, adminUserId: number): Promise<MessagePrices> {
  await ensurePricesTable();
  const cur = await getMessagePrices();
  const service = input.servicePaise ?? cur.servicePaise;
  const freeService = input.freeServicePerMonth ?? cur.freeServicePerMonth;
  const freeEntry = input.freeEntryHours ?? cur.freeEntryHours;
  const tiers = JSON.stringify(input.volumeTiers ? cleanVolumeTiers(input.volumeTiers) : cur.volumeTiers);
  await db.execute(sql`
    INSERT INTO business_message_prices (id, marketing_paise, utility_paise, otp_paise, service_paise, free_service_per_month, free_entry_hours, volume_tiers, updated_by, updated_at)
    VALUES (1, ${input.marketingPaise}, ${input.utilityPaise}, ${input.otpPaise}, ${service}, ${freeService}, ${freeEntry}, ${tiers}::jsonb, ${adminUserId}, now())
    ON CONFLICT (id) DO UPDATE SET
      marketing_paise = EXCLUDED.marketing_paise,
      utility_paise = EXCLUDED.utility_paise,
      otp_paise = EXCLUDED.otp_paise,
      service_paise = EXCLUDED.service_paise,
      free_service_per_month = EXCLUDED.free_service_per_month,
      free_entry_hours = EXCLUDED.free_entry_hours,
      volume_tiers = EXCLUDED.volume_tiers,
      updated_by = EXCLUDED.updated_by,
      updated_at = now()`);
  cache = null;
  return getMessagePrices();
}

type Rates = { marketingPaise: number; utilityPaise: number; otpPaise: number };

export interface BusinessPrices extends MessagePrices {
  special: boolean;
  /** Set when a partner manages this business: what NeuraTalk charges the partner (wholesale). */
  partner: { id: number; wholesale: Rates } | null;
}

/**
 * Prices for one business. Order: NeuraTalk's special rate for this business
 * → its partner's selling rate for this business → the partner's own selling
 * rate → the partner's wholesale rate → standard. No cache: a rate change
 * must apply on every server at once.
 */
export async function getMessagePricesFor(businessId?: number | null): Promise<BusinessPrices> {
  const base = await getMessagePrices();
  if (!businessId) return { ...base, special: false, partner: null };
  try {
    const [r] = rows(await db.execute(sql`
      SELECT b.marketing_paise AS bm, b.utility_paise AS bu, b.otp_paise AS bo,
             pb.sell_marketing_paise AS xm, pb.sell_utility_paise AS xu, pb.sell_otp_paise AS xo,
             p.sell_marketing_paise AS sm, p.sell_utility_paise AS su, p.sell_otp_paise AS so,
             p.marketing_paise AS pm, p.utility_paise AS pu, p.otp_paise AS po, p.id AS partner_id
      FROM (SELECT ${businessId}::int AS id) x
      LEFT JOIN business_message_rates b ON b.business_id = x.id
      LEFT JOIN partner_businesses pb ON pb.business_id = x.id
      LEFT JOIN partners p ON p.id = pb.partner_id`));
    if (!r) return { ...base, special: false, partner: null };
    const pick = (...vals: unknown[]) => Number(vals.find((v) => v !== null && v !== undefined));
    const wholesale: Rates = {
      marketingPaise: pick(r.pm, base.marketingPaise),
      utilityPaise: pick(r.pu, base.utilityPaise),
      otpPaise: pick(r.po, base.otpPaise),
    };
    const special = [r.bm, r.bu, r.bo, r.xm, r.xu, r.xo, r.sm, r.su, r.so, r.pm, r.pu, r.po].some((v) => v !== null && v !== undefined);
    // A partner's selling rate never goes below its wholesale rate (e.g. after NeuraTalk raises wholesale).
    const sell = (neuratalk: unknown, perBusiness: unknown, partnerDefault: unknown, w: number) =>
      neuratalk !== null && neuratalk !== undefined ? Number(neuratalk) : Math.max(w, pick(perBusiness, partnerDefault, w));
    return {
      ...base,
      marketingPaise: sell(r.bm, r.xm, r.sm, wholesale.marketingPaise),
      utilityPaise: sell(r.bu, r.xu, r.su, wholesale.utilityPaise),
      otpPaise: sell(r.bo, r.xo, r.so, wholesale.otpPaise),
      special,
      partner: r.partner_id ? { id: Number(r.partner_id), wholesale } : null,
    };
  } catch {
    // Partner/rates tables not created yet (fresh database before startup).
    try {
      const [r] = rows(await db.execute(sql`SELECT marketing_paise AS bm, utility_paise AS bu, otp_paise AS bo FROM business_message_rates WHERE business_id = ${businessId}`));
      if (!r) return { ...base, special: false, partner: null };
      const pick = (v: unknown, d: number) => (v === null || v === undefined ? d : Number(v));
      return { ...base, marketingPaise: pick(r.bm, base.marketingPaise), utilityPaise: pick(r.bu, base.utilityPaise), otpPaise: pick(r.bo, base.otpPaise), special: true, partner: null };
    } catch {
      return { ...base, special: false, partner: null };
    }
  }
}

/** Price of one campaign message in its category, for this business (list price, before free windows or discounts). */
export async function campaignPricePaise(category: string, businessId?: number | null): Promise<number> {
  const p = await getMessagePricesFor(businessId);
  return category === "marketing" ? p.marketingPaise : p.utilityPaise;
}

export type ChargeCategory = "marketing" | "utility" | "authentication" | "service";

export interface SendQuote {
  /** What the business pays for this message. */
  pricePaise: number;
  /** Category written on the statement (free messages are counted too, at ₹0). */
  statementCategory: string;
  category: ChargeCategory;
  free: null | "free_entry_point" | "free_service";
  discountPercent: number;
  partnerId: number | null;
  /** Partner's earning on this message: selling price − wholesale (never below 0). */
  partnerSharePaise: number;
}

const todayIst = sql`(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const monthStartIst = sql`date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata'))::date`;

/** Messages of a statement category this business sent this calendar month (India time). */
export async function monthCount(businessId: number, category: string): Promise<number> {
  try {
    const [r] = rows(await db.execute(sql`
      SELECT coalesce(sum(messages), 0)::int AS n FROM business_message_usage_daily
      WHERE business_id = ${businessId} AND category = ${category} AND day >= ${monthStartIst} AND day <= ${todayIst}`));
    return Number(r?.n ?? 0);
  } catch {
    return 0;
  }
}

/** True when this customer (NeuraTalk user) started a chat from one of the business's ads in the last `hours`. */
export async function inFreeEntryWindow(businessId: number, customerUserId: number | null | undefined, hours: number): Promise<boolean> {
  if (!customerUserId || !(hours > 0)) return false;
  try {
    const [r] = rows(await db.execute(sql`
      SELECT 1 AS ok FROM business_ad_events e JOIN business_ads a ON a.id = e.ad_id
      WHERE a.business_id = ${businessId} AND e.user_id = ${customerUserId} AND e.kind = 'chat'
        AND e.created_at > now() - make_interval(hours => ${hours}) LIMIT 1`));
    return Boolean(r);
  } catch {
    return false; // ads tables not created
  }
}

export function discountFor(tiers: VolumeTier[], sentThisMonth: number): number {
  let d = 0;
  for (const t of tiers) if (sentThisMonth >= t.fromMessages) d = t.discountPercent;
  return d;
}

/**
 * The price of the next message a business sends in this category to this
 * customer: free windows, monthly volume discounts and the partner's share.
 */
export async function quoteSend(businessId: number, category: ChargeCategory, customerUserId?: number | null): Promise<SendQuote> {
  const p = await getMessagePricesFor(businessId);
  const partnerId = p.partner?.id ?? null;
  if (category === "service") {
    const used = await monthCount(businessId, "service");
    if (used < p.freeServicePerMonth || p.servicePaise <= 0) {
      return { pricePaise: 0, statementCategory: "service", category, free: "free_service", discountPercent: 0, partnerId, partnerSharePaise: 0 };
    }
    return { pricePaise: p.servicePaise, statementCategory: "service", category, free: null, discountPercent: 0, partnerId, partnerSharePaise: 0 };
  }
  if (await inFreeEntryWindow(businessId, customerUserId, p.freeEntryHours)) {
    return { pricePaise: 0, statementCategory: "free_entry_point", category, free: "free_entry_point", discountPercent: 0, partnerId, partnerSharePaise: 0 };
  }
  const key = category === "marketing" ? "marketingPaise" : category === "utility" ? "utilityPaise" : "otpPaise";
  let sell = p[key];
  let wholesale = p.partner ? p.partner.wholesale[key] : sell;
  let discountPercent = 0;
  if (category !== "marketing" && p.volumeTiers.length) {
    discountPercent = discountFor(p.volumeTiers, await monthCount(businessId, category));
    if (discountPercent > 0) {
      sell = Math.round((sell * (100 - discountPercent)) / 100);
      wholesale = Math.round((wholesale * (100 - discountPercent)) / 100);
    }
  }
  return {
    pricePaise: sell, statementCategory: category, category, free: null, discountPercent,
    partnerId, partnerSharePaise: partnerId ? Math.max(0, sell - wholesale) : 0,
  };
}

/**
 * Counts (and, past the free monthly replies, charges) one business reply.
 * Free replies are written to the statement at ₹0 without touching the
 * wallet, so a reply is never blocked while it is free.
 */
export async function chargeServiceReply(tx: unknown, businessId: number, messageId: number): Promise<void> {
  const execute = (tx as { execute?: typeof db.execute })?.execute;
  if (typeof execute !== "function") return;
  let quote: SendQuote;
  try {
    quote = await quoteSend(businessId, "service");
  } catch {
    return; // a pricing problem never blocks a reply
  }
  if (quote.pricePaise <= 0) {
    await execute.call(tx, sql`
      INSERT INTO business_message_usage_daily (business_id, day, category, messages, amount_paise)
      VALUES (${businessId}, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'service', 1, 0)
      ON CONFLICT (business_id, day, category) DO UPDATE SET messages = business_message_usage_daily.messages + 1`);
    return;
  }
  const { chargeMessage } = await import("../billing/message-billing");
  const charge = await chargeMessage(tx as never, businessId, quote.pricePaise, "service");
  if (!charge.charged) {
    const { TemplateSendError } = await import("./template-send");
    throw new TemplateSendError(
      "This month's free replies are used up and your wallet is empty. Add credit to keep replying.",
      charge.reason === "billing_not_configured" ? "BILLING_NOT_CONFIGURED" : "INSUFFICIENT_CREDIT",
      402,
    );
  }
  await recordMessageCharge(tx, messageId, quote);
}

/**
 * WhatsApp's time-to-live ranges per category (seconds), and the defaults.
 * Codes: 30 s–15 min (default 10 min). Updates: 30 s–12 h (default 30 days).
 * Offers: 12 h–30 days (default 30 days).
 */
export const TTL_RULES: Record<"authentication" | "utility" | "marketing", { min: number; max: number; defaultSeconds: number }> = {
  authentication: { min: 30, max: 900, defaultSeconds: 600 },
  utility: { min: 30, max: 43_200, defaultSeconds: 30 * 86_400 },
  marketing: { min: 43_200, max: 2_592_000, defaultSeconds: 30 * 86_400 },
};

/** Checks a requested TTL for a category; returns an error sentence or null. */
export function ttlError(category: string, ttlSeconds: number | undefined | null): string | null {
  if (ttlSeconds === undefined || ttlSeconds === null) return null;
  const rule = TTL_RULES[category as keyof typeof TTL_RULES];
  if (!rule) return "This kind of message has no time-to-live.";
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < rule.min || ttlSeconds > rule.max) {
    return `ttlSeconds for ${category} must be ${rule.min}–${rule.max} seconds.`;
  }
  return null;
}

/** Sets a message's expiry (in the send transaction). */
export async function setMessageExpiry(tx: unknown, messageId: number, ttlSeconds: number): Promise<void> {
  const execute = (tx as { execute?: typeof db.execute })?.execute;
  if (typeof execute !== "function") return;
  await execute.call(tx, sql`UPDATE messaging_messages SET expires_at = now() + make_interval(secs => ${ttlSeconds}) WHERE id = ${messageId}`);
}

/** A quote at a fixed price, when the price lookup itself failed (never blocks a send). */
export function fixedQuote(category: ChargeCategory, pricePaise: number): SendQuote {
  return { pricePaise, statementCategory: category, category, free: null, discountPercent: 0, partnerId: null, partnerSharePaise: 0 };
}

/** quoteSend that never throws: falls back to a fixed price. */
export async function safeQuote(businessId: number, category: ChargeCategory, customerUserId: number | null | undefined, fallbackPaise: number): Promise<SendQuote> {
  try {
    return await quoteSend(businessId, category, customerUserId);
  } catch {
    return fixedQuote(category, fallbackPaise);
  }
}

/** The partner part of chargeMessage's arguments. */
export const partnerShareOf = (q: SendQuote) => ({ partnerId: q.partnerId, sharePaise: q.partnerSharePaise });

/** Writes what a message cost onto the message, so an undelivered one can be refunded. */
export async function recordMessageCharge(tx: unknown, messageId: number, quote: SendQuote): Promise<void> {
  if (!(quote.pricePaise > 0)) return;
  const execute = (tx as { execute?: typeof db.execute })?.execute;
  if (typeof execute !== "function") return;
  await execute.call(tx, sql`
    UPDATE messaging_messages SET charged_paise = ${quote.pricePaise}, charge_category = ${quote.statementCategory},
      charge_partner_id = ${quote.partnerId}, charge_partner_share_paise = ${quote.partnerSharePaise || null}
    WHERE id = ${messageId}`);
}
