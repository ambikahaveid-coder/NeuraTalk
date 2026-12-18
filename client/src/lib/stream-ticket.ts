import { getAuthToken } from "@/hooks/use-auth";

/**
 * Live-update streams (EventSource) can't send the Authorization header, and
 * the login token must not go in a URL. Instead each (re)connect asks for a
 * short, single-use ticket for that one stream and opens the stream with it.
 *
 * Returns the URL to open, or null when no ticket could be had:
 *   - "auth": not signed in / login no longer valid (don't retry fast)
 *   - "unavailable": network or server trouble (retry later)
 */
export type StreamTicketResult =
  | { url: string; error?: undefined }
  | { url: null; error: "auth" | "unavailable" };

export async function ticketedStreamUrl(streamPath: string): Promise<StreamTicketResult> {
  const token = getAuthToken();
  if (!token) return { url: null, error: "auth" };
  try {
    const res = await fetch("/api/realtime/stream-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ stream: streamPath }),
    });
    if (res.status === 401 || res.status === 403) return { url: null, error: "auth" };
    if (!res.ok) return { url: null, error: "unavailable" };
    const ticket = (await res.json())?.ticket;
    if (typeof ticket !== "string" || !ticket) return { url: null, error: "unavailable" };
    return { url: `${streamPath}?ticket=${encodeURIComponent(ticket)}` };
  } catch {
    return { url: null, error: "unavailable" };
  }
}

/** Bounded, jittered exponential backoff: 1s, 2s, 4s ... capped at maxMs. */
export function backoffDelayMs(attempt: number, baseMs = 1_000, maxMs = 30_000): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.max(0, Math.min(attempt, 10)));
  return ceiling / 2 + Math.random() * (ceiling / 2);
}
