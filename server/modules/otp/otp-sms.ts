/**
 * One-time codes by SMS, for customers who don't have NeuraTalk.
 *
 * India's TRAI DLT rules: every SMS text must be a registered template. NeuraTalk
 * registers ONE OTP template on its own DLT account (MSG91), for example:
 *
 *   "{#var#} is your {#var#} verification code. It is valid for {#var#} minutes. Do not share it. - NeuraTalk"
 *
 * The code itself goes in the SMS (phones can autofill it). The business's
 * own words never do (DLT); that's why only codes go this way and other
 * messages go as a link SMS (sms-fallback.ts).
 *
 * - The business must have turned on SMS with "codes" (authentication).
 * - Price: the OTP price plus one SMS (SMS_PRICE_PAISE); an SMS that can't be
 *   sent is refunded at once, the OTP part by the automatic refund.
 * - Live needs MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID and SMS_FALLBACK_ENABLED=true.
 *   SMS_FALLBACK_TEST_MODE=true on a local database records instead of sending.
 */
import crypto from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { billingAccounts, businessOtpChallenges, businessOtpDeliveries, messagingDeliveries, organizations, MESSAGE_DELIVERY_STATUS, OTP_CHALLENGE_STATUS } from "@shared/schema";
import { logger } from "../../observability";
import { smsCovers, smsMode, smsNumber, smsPricePaise } from "../messaging/sms-fallback";

export type OtpSmsMode = "live" | "test" | "off";

export function otpSmsMode(): OtpSmsMode {
  const base = smsMode();
  if (base === "live") return process.env.MSG91_OTP_TEMPLATE_ID ? "live" : "off";
  return base;
}

/** May this business send this customer a code by SMS right now? */
export async function otpSmsAvailable(businessId: number, phone: string | null | undefined, exec: unknown = db): Promise<boolean> {
  if (otpSmsMode() === "off" || !smsNumber(phone)) return false;
  return smsCovers(businessId, "authentication", phone, exec as { execute: typeof db.execute });
}

/** Test mode only (local database): what would have been sent, so tests can read the code. */
export async function ensureOtpSmsTestOutbox(): Promise<void> {
  if (otpSmsMode() !== "test") return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "otp_sms_test_outbox" (
      "id" serial PRIMARY KEY,
      "challenge_id" integer NOT NULL,
      "mobile" text NOT NULL,
      "text" text NOT NULL,
      "created_at" timestamp NOT NULL DEFAULT now()
    )`);
}

async function sendViaMsg91(mobile: string, vars: { otp: string; business: string; minutes: string }): Promise<{ ok: boolean; ref?: string; error?: string }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const res = await fetch("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { "content-type": "application/json", authkey: String(process.env.MSG91_AUTH_KEY) },
      body: JSON.stringify({ template_id: process.env.MSG91_OTP_TEMPLATE_ID, short_url: "0", recipients: [{ mobiles: mobile, ...vars }] }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    const body = await res.json().catch(() => ({})) as { type?: string; message?: string };
    if (!res.ok || body.type === "error") return { ok: false, error: String(body.message ?? `HTTP ${res.status}`).slice(0, 200) };
    return { ok: true, ref: String(body.message ?? "").slice(0, 100) };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) };
  }
}

export class OtpSmsNotSentError extends Error {
  constructor(reason: string) {
    super(`The code couldn't be sent by SMS (${reason}). You were not charged for it; try again.`);
    this.name = "OtpSmsNotSentError";
  }
}

/**
 * After COMMIT: send the code. On failure the challenge is closed (so a new
 * one can be made), the SMS price comes back, and OtpSmsNotSentError is thrown.
 */
export async function deliverOtpSms(businessId: number, challenge: { id: number; destination: string; messageId: number | null; expiresAt: Date }, rawCode: string): Promise<void> {
  const mode = otpSmsMode();
  const mobile = smsNumber(challenge.destination);
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, businessId));
  const business = (org?.name ?? "NeuraTalk").replace(/[\u0000-\u001f<>{}"\\]/g, "").slice(0, 30) || "NeuraTalk";
  const minutes = String(Math.max(1, Math.round((new Date(challenge.expiresAt).getTime() - Date.now()) / 60_000)));
  const vars = { otp: rawCode, business, minutes };

  let sent: { ok: boolean; ref?: string; error?: string };
  if (!mobile || mode === "off") sent = { ok: false, error: "SMS is not available" };
  else if (mode === "live") sent = await sendViaMsg91(mobile, vars);
  else {
    await db.execute(sql`INSERT INTO otp_sms_test_outbox (challenge_id, mobile, text) VALUES (${challenge.id}, ${mobile},
      ${`${vars.otp} is your ${vars.business} verification code. It is valid for ${vars.minutes} minutes. Do not share it. - NeuraTalk`})`);
    sent = { ok: true, ref: `test-${crypto.randomBytes(4).toString("hex")}` };
  }

  if (sent.ok) {
    await db.update(businessOtpDeliveries).set({ status: MESSAGE_DELIVERY_STATUS.SENT, providerRef: sent.ref ?? null } as never).where(eq(businessOtpDeliveries.challengeId, challenge.id));
    if (challenge.messageId) {
      await db.update(messagingDeliveries).set({ status: MESSAGE_DELIVERY_STATUS.SENT, providerRef: "sms", statusAt: new Date() } as never)
        .where(eq(messagingDeliveries.messageId, challenge.messageId));
    }
    return;
  }

  // Not sent: close the challenge, give the SMS money back. The OTP part is refunded
  // by the automatic refund (an undelivered code), so the business pays nothing.
  const price = smsPricePaise();
  await db.update(billingAccounts).set({ walletBalancePaise: sql`${billingAccounts.walletBalancePaise} + ${price}` }).where(eq(billingAccounts.organizationId, businessId));
  await db.execute(sql`
    UPDATE business_message_usage_daily SET messages = greatest(messages - 1, 0), amount_paise = greatest(amount_paise - ${price}, 0)
    WHERE business_id = ${businessId} AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date AND category = 'sms'`);
  await db.update(businessOtpDeliveries).set({ status: MESSAGE_DELIVERY_STATUS.FAILED, failureReason: sent.error ?? "not sent" } as never).where(eq(businessOtpDeliveries.challengeId, challenge.id));
  await db.update(businessOtpChallenges).set({ status: OTP_CHALLENGE_STATUS.FAILED } as never)
    .where(and(eq(businessOtpChallenges.id, challenge.id), eq(businessOtpChallenges.status, OTP_CHALLENGE_STATUS.PENDING)));
  if (challenge.messageId) {
    await db.update(messagingDeliveries).set({ status: MESSAGE_DELIVERY_STATUS.FAILED, failureReason: "sms_not_sent", statusAt: new Date() } as never)
      .where(eq(messagingDeliveries.messageId, challenge.messageId));
  }
  logger.warn("OtpSms", `code for challenge ${challenge.id} not sent: ${sent.error}`);
  throw new OtpSmsNotSentError(sent.error ?? "unknown");
}
