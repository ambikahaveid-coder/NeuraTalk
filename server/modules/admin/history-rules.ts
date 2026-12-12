/** Pure helpers for the admin history timeline (unit-tested). */
export type HistoryEvent = { at: string; kind: string; title: string; byId: number | null; by?: string | null; detail?: string | null };

const ACTION_WORDS: Record<string, string> = {
  create: "Created", update: "Changed", delete: "Deleted", approve: "Approved", reject: "Rejected",
  suspend: "Suspended", activate: "Activated", login: "Signed in", logout: "Signed out",
};
export function auditTitle(action: string, entityType: string): string {
  const a = ACTION_WORDS[action.toLowerCase()] ?? action.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return `${a}${entityType ? ` · ${entityType.replace(/_/g, " ")}` : ""}`;
}

const newestFirst = (x: HistoryEvent, y: HistoryEvent) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0);

/**
 * Newest first, at most `limit`. Decisions (approvals, suspensions, reviews…) are kept first;
 * plain audit-log rows fill whatever room is left, so a busy log never hides who approved a company.
 */
export function sortAndTrim(events: HistoryEvent[], limit = 200): HistoryEvent[] {
  const key = events.filter((e) => e.kind !== "log").sort(newestFirst).slice(0, limit);
  const logs = events.filter((e) => e.kind === "log").sort(newestFirst).slice(0, Math.max(0, limit - key.length));
  return [...key, ...logs].sort(newestFirst);
}

