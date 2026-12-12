/** Pure rules for the chat list (online dot, last-message ticks). Unit-tested. */

/** "Online" = seen by the server in the last minute (same as the chat header). */
export const ONLINE_WINDOW_MS = 60_000;

export type LastMessageTick = "sent" | "delivered" | "read" | null;

/**
 * Tick for the last message in the list row. Only for the viewer's own
 * message; "read" only when both people share read receipts (otherwise it
 * stays at "delivered", like WhatsApp).
 */
export function lastMessageTick(
  latest: { senderUserId: number | null; deliveredAt?: Date | null; seenAt?: Date | null; isDeleted?: boolean | null } | undefined,
  viewerId: number,
  receiptsShared: boolean,
): LastMessageTick {
  if (!latest || latest.senderUserId !== viewerId || latest.isDeleted) return null;
  if (latest.seenAt && receiptsShared) return "read";
  if (latest.deliveredAt || latest.seenAt) return "delivered";
  return "sent";
}
