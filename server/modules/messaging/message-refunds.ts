/**
 * "Pay only for delivered messages", like the WhatsApp Business Platform
 * ("Businesses are only charged when a message is delivered").
 *
 * NeuraTalk takes the money when a message is sent (so a business can never
 * send more than it paid for) and gives it back when the message never
 * reached the customer before it expired, the same lifetimes WhatsApp uses:
 *   - OTP (authentication): 10 minutes; a late code is useless.
 *   - Every other message: 30 days.
 * "Reached" = the customer's phone got it (delivered / read), or it went out
 * by SMS. The refund goes back to the wallet, shows on the statement as
 * "refund", the partner's share of it is taken back, and the message shows
 * as not delivered ("expired") in the business inbox.
 *
 * Safe on several servers at once: each message is claimed with
 * `refunded_at IS NULL` in the same transaction as the money moves.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { logger } from "../../observability";
import { addPartnerEarning } from "../billing/message-billing";

const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];
const BATCH = 200;

type Due = { id: number; business_id: number; charged_paise: number; charge_partner_id: number | null; charge_partner_share_paise: number | null };

/** Refunds expired, undelivered paid messages. Returns how many were refunded. */
export async function refundUndeliveredMessages(): Promise<number> {
  let refunded = 0;
  for (let round = 0; round < 10; round++) {
    const due = rows<Due>(await db.execute(sql`
      SELECT m.id, bc.business_id, m.charged_paise, m.charge_partner_id, m.charge_partner_share_paise
      FROM messaging_messages m
      JOIN business_conversations bc ON bc.conversation_id = m.conversation_id
      WHERE m.charged_paise > 0 AND m.refunded_at IS NULL
        AND m.created_at > now() - interval '60 days'
        AND coalesce(m.expires_at, m.created_at + CASE WHEN m.charge_category = 'authentication' THEN interval '10 minutes' ELSE interval '30 days' END) < now()
        AND NOT EXISTS (
          SELECT 1 FROM messaging_deliveries d WHERE d.message_id = m.id
            AND (d.status IN ('delivered', 'read') OR d.provider_ref = 'sms'))
      ORDER BY m.created_at LIMIT ${BATCH}`));
    if (!due.length) break;
    for (const m of due) {
      try {
        const done = await db.transaction(async (tx) => {
          const claimed = rows<{ id: number }>(await tx.execute(sql`
            UPDATE messaging_messages SET refunded_at = now() WHERE id = ${m.id} AND refunded_at IS NULL RETURNING id`));
          if (!claimed.length) return false;
          const [acct] = rows<{ id: number; wallet_balance_paise: number }>(await tx.execute(sql`
            UPDATE billing_accounts SET wallet_balance_paise = wallet_balance_paise + ${m.charged_paise}, updated_at = now()
            WHERE organization_id = ${m.business_id} RETURNING id, wallet_balance_paise`));
          if (acct) {
            await tx.execute(sql`
              INSERT INTO billing_ledger_entries (billing_account_id, organization_id, entry_type, direction, amount_paise, balance_after_paise, metadata)
              VALUES (${acct.id}, ${m.business_id}, 'wallet_credit', 'credit', ${m.charged_paise}, ${acct.wallet_balance_paise},
                ${JSON.stringify({ description: `Refund: message ${m.id} was not delivered` })}::jsonb)`);
          }
          await tx.execute(sql`
            INSERT INTO business_message_usage_daily (business_id, day, category, messages, amount_paise)
            VALUES (${m.business_id}, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'refund', 1, ${-m.charged_paise})
            ON CONFLICT (business_id, day, category) DO UPDATE SET
              messages = business_message_usage_daily.messages + 1,
              amount_paise = business_message_usage_daily.amount_paise + EXCLUDED.amount_paise`);
          if (m.charge_partner_id && (m.charge_partner_share_paise ?? 0) > 0) {
            await addPartnerEarning(tx.execute.bind(tx) as typeof db.execute, m.charge_partner_id, m.business_id, -Number(m.charge_partner_share_paise), 0);
          }
          await tx.execute(sql`
            UPDATE messaging_deliveries SET status = 'failed', failure_reason = 'expired', status_at = now()
            WHERE message_id = ${m.id} AND status IN ('queued', 'sent')`);
          return true;
        });
        if (done) {
          refunded++;
          const { emitBusinessEvent } = await import("../webhooks/service");
          emitBusinessEvent(m.business_id, "message.failed", { messageIds: [m.id], reason: "expired", refundedPaise: m.charged_paise, at: new Date().toISOString() });
        }
      } catch (error) {
        logger.warn("MessageRefunds", `refund of message ${m.id} failed: ${String(error)}`);
      }
    }
    if (due.length < BATCH) break;
  }
  // Free messages with a time-to-live (nothing to refund) are dropped too, and the business's server is told.
  try {
    const expired = rows<{ message_id: number; business_id: number }>(await db.execute(sql`
      UPDATE messaging_deliveries d SET status = 'failed', failure_reason = 'expired', status_at = now()
      FROM messaging_messages m, business_conversations bc
      WHERE d.message_id = m.id AND bc.conversation_id = m.conversation_id
        AND m.expires_at IS NOT NULL AND m.expires_at <= now() AND m.expires_at > now() - interval '60 days'
        AND d.status IN ('queued', 'sent') AND d.provider_ref IS DISTINCT FROM 'sms'
      RETURNING d.message_id, bc.business_id`));
    const { emitBusinessEvent } = await import("../webhooks/service");
    for (const e of expired) emitBusinessEvent(e.business_id, "message.failed", { messageIds: [e.message_id], reason: "expired", at: new Date().toISOString() });
  } catch (error) {
    logger.warn("MessageRefunds", `expiry pass skipped: ${String(error)}`);
  }
  return refunded;
}

let started = false;
/** Every 5 minutes: refunds, then settles finished days of partner earnings. */
export function startMessageRefundScheduler(): void {
  if (started) return;
  started = true;
  const tick = async () => {
    try {
      const n = await refundUndeliveredMessages();
      if (n > 0) logger.info("MessageRefunds", `refunded ${n} undelivered message(s)`);
    } catch (error) {
      logger.warn("MessageRefunds", `tick skipped: ${String(error)}`);
    }
    try {
      const { settlePartnerEarnings } = await import("../partners/partners");
      await settlePartnerEarnings();
    } catch (error) {
      logger.warn("MessageRefunds", `partner earnings settle skipped: ${String(error)}`);
    }
  };
  setTimeout(() => void tick(), 60_000).unref?.();
  setInterval(() => void tick(), 5 * 60_000).unref?.();
}
