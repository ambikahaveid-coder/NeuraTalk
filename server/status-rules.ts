/**
 * Who sees a status. Like WhatsApp: everyone I chat with, everyone except
 * some people, or only some people. The choice is saved on each update when
 * it is posted, so changing it later affects new updates only.
 */
export const STATUS_AUDIENCE_MODES = ["all", "except", "only"] as const;
export type StatusAudienceMode = (typeof STATUS_AUDIENCE_MODES)[number];

export const MAX_VOICE_STATUS_SECONDS = 60;

export function audienceModeOf(value: unknown): StatusAudienceMode {
  return value === "except" || value === "only" ? value : "all";
}

/** User ids from a jsonb list, ignoring anything malformed. */
export function audienceIdsOf(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)));
}

/** May this person see the update? (Chat partner and block checks are separate.) */
export function allowedByAudience(post: { audienceMode?: unknown; audienceIds?: unknown }, viewerId: number): boolean {
  const mode = audienceModeOf(post.audienceMode);
  if (mode === "all") return true;
  const listed = audienceIdsOf(post.audienceIds).includes(viewerId);
  return mode === "only" ? listed : !listed;
}

/** The chat partners a new update goes to. */
export function pickAudience(chatPartners: number[], mode: StatusAudienceMode, ids: number[]): number[] {
  return chatPartners.filter((id) => allowedByAudience({ audienceMode: mode, audienceIds: ids }, id));
}

/** What a reply in the chat quotes from the status. */
export function statusReplyQuote(post: { id: number; kind: string; textContent: string | null; background: string | null }, ownerId: number) {
  const text = (post.textContent ?? "").trim();
  return {
    statusId: post.id,
    ownerId,
    kind: post.kind,
    text: text.length > 160 ? `${text.slice(0, 159)}…` : text,
    background: post.background,
  };
}
