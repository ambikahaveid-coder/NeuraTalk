/** Pure rules for chat events (kept apart so unit tests need no database). */

export const RSVP_CHOICES = ["going", "maybe", "not_going"] as const;
export type RsvpChoice = (typeof RSVP_CHOICES)[number];

export const EVENT_TITLE_MAX = 80;
export const EVENT_DESCRIPTION_MAX = 1000;
export const EVENT_LOCATION_MAX = 200;
/** How far ahead an event can be (a year), and how far back it may start (an hour, for "starting now"). */
export const EVENT_MAX_AHEAD_MS = 366 * 24 * 3600 * 1000;
export const EVENT_PAST_GRACE_MS = 3600 * 1000;
export const EVENT_MAX_LENGTH_MS = 14 * 24 * 3600 * 1000;

/** Problem with an event's times, or null when they're fine. */
export function eventTimeProblem(startsAt: Date, endsAt: Date | null, nowMs: number): string | null {
  const s = startsAt.getTime();
  if (!Number.isFinite(s)) return "Pick a start time.";
  if (s < nowMs - EVENT_PAST_GRACE_MS) return "The start time has already passed.";
  if (s > nowMs + EVENT_MAX_AHEAD_MS) return "Events can be up to a year ahead.";
  if (endsAt) {
    const e = endsAt.getTime();
    if (!Number.isFinite(e)) return "Pick an end time.";
    if (e <= s) return "The end time must be after the start.";
    if (e - s > EVENT_MAX_LENGTH_MS) return "Events can be up to 14 days long.";
  }
  return null;
}

/** "Sat, 20 Dec, 7:30 pm" in India time: what older apps see in the chat. */
export function eventWhenLabel(startsAt: Date, timeZone = "Asia/Kolkata"): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
  }).format(startsAt);
}

/** The chat text for an event message (older apps show only this). */
export function eventMessageText(e: { title: string; startsAt: Date; location?: string | null; canceled?: boolean }): string {
  const lines = [`${e.canceled ? "Canceled event" : "Event"}: ${e.title}`, eventWhenLabel(e.startsAt)];
  if (e.location) lines.push(e.location);
  return lines.join("\n");
}

export function rsvpCounts(rows: { response: string }[]): Record<RsvpChoice, number> {
  const out: Record<RsvpChoice, number> = { going: 0, maybe: 0, not_going: 0 };
  for (const r of rows) if ((RSVP_CHOICES as readonly string[]).includes(r.response)) out[r.response as RsvpChoice]++;
  return out;
}
