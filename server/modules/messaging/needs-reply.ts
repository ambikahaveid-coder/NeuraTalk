import { sql } from "drizzle-orm";
import { db } from "../../db";
import { pgIntArray } from "./pg-array";

/**
 * How many of the customer's latest messages are still unanswered, per
 * conversation. Only conversations with something waiting are in the map.
 *
 * An answer is a conversational message from the business: a person, the AI
 * receptionist or a keyword bot. The automatic greeting and away notice
 * (message_type 'system' without an autoResponderId), offers, order updates
 * and codes don't answer anyone, so they don't count.
 */
export async function waitingRepliesByConversation(conversationIds: number[]): Promise<Map<number, number>> {
  if (!conversationIds.length) return new Map();
  const result = await db.execute(sql`
    WITH msgs AS (
      SELECT m.id, m.conversation_id, m.created_at,
             (p.role = 'customer' OR p.participant_type = 'customer') AS from_customer,
             m.category = 'conversational'
               AND (m.message_type <> 'system' OR COALESCE(m.metadata, '{}'::jsonb) ? 'autoResponderId') AS is_answer
      FROM messaging_messages m JOIN messaging_participants p ON p.id = m.sender_participant_id
      WHERE m.conversation_id = ANY(${pgIntArray(conversationIds)}::int[]) AND m.deleted_at IS NULL
    ), answered AS (
      SELECT conversation_id, max(id) AS last_id FROM msgs WHERE NOT COALESCE(from_customer, false) AND is_answer GROUP BY conversation_id
    )
    SELECT msgs.conversation_id, count(*)::int AS waiting
    FROM msgs LEFT JOIN answered a ON a.conversation_id = msgs.conversation_id
    WHERE msgs.from_customer AND msgs.id > COALESCE(a.last_id, 0)
    GROUP BY msgs.conversation_id`);
  const rows = (result as unknown as { rows?: Array<{ conversation_id: number; waiting: number }> }).rows ?? [];
  return new Map(rows.map((r) => [Number(r.conversation_id), Number(r.waiting)]));
}
