/**
 * Voice message "played" (WhatsApp's blue microphone): when the customer
 * plays a voice/audio message the business sent, the business sees "Played"
 * and its server gets a message.played webhook. Only the customer of that
 * chat can mark it, only for the business's own audio messages, once.
 */
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth } from "../../role-middleware";
import { logger } from "../../observability";
import { publishMessagingEvent } from "./realtime";

const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];

export function registerVoicePlayedRoutes(app: Express): void {
  app.post("/api/messaging/business/:businessId/messages/:messageId/played", requireAuth, async (req: Request, res: Response) => {
    const businessId = Number(req.params.businessId), messageId = Number(req.params.messageId);
    if (!Number.isSafeInteger(businessId) || businessId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) {
      return res.status(400).json({ success: false, error: "Invalid id" });
    }
    try {
      // The customer's own delivery of an audio message the business sent, in their chat with this business.
      const updated = rows<{ message_id: number; customer_id: number; business_conversation_id: number }>(await db.execute(sql`
        UPDATE messaging_deliveries d SET status = 'played', status_at = now()
        FROM messaging_messages m, business_conversations bc, customers c, messaging_participants me
        WHERE d.message_id = m.id AND m.id = ${messageId}
          AND bc.conversation_id = m.conversation_id AND bc.business_id = ${businessId}
          AND c.id = bc.customer_id AND c.linked_user_id = ${req.user!.id}
          AND me.id = d.participant_id AND (me.participant_type = 'customer' OR (me.participant_type = 'user' AND me.participant_id = ${req.user!.id}))
          AND m.sender_participant_id <> me.id
          AND (m.message_type IN ('voice', 'audio') OR EXISTS (
            SELECT 1 FROM messaging_attachments a WHERE a.message_id = m.id AND (a.mime_type LIKE 'audio/%' OR a.attachment_type IN ('voice', 'audio'))))
          AND d.status IN ('queued', 'sent', 'delivered', 'read')
        RETURNING m.id AS message_id, c.id AS customer_id, bc.id AS business_conversation_id`));
      if (!updated.length) {
        return res.json({ success: true, changed: false }); // already played, not audio, or not this customer's message
      }
      const u = updated[0];
      publishMessagingEvent({ type: "delivery.updated", businessId, conversationId: u.business_conversation_id, customerUserId: req.user!.id, status: "played" });
      const { emitBusinessEvent } = await import("../webhooks/service");
      emitBusinessEvent(businessId, "message.played", { messageIds: [u.message_id], customerId: u.customer_id, at: new Date().toISOString() });
      return res.json({ success: true, changed: true });
    } catch (error) {
      logger.error("VoicePlayed", "mark played failed", error instanceof Error ? error : new Error(String(error)));
      return res.status(500).json({ success: false, error: "Couldn't update." });
    }
  });
}
