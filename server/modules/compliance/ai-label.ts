/**
 * Labels for AI-generated (synthetic) audio: IT Rules 2021 as amended 2026
 * require synthetic audio to be clearly labelled and, where feasible, to carry
 * a machine-readable identifier. Every NeuraTalk participant that speaks with
 * a generated voice (call translator, AI assistant) sets these LiveKit
 * attributes, and every synthesized utterance event says `synthetic: true`.
 * Apps show "AI voice" whenever a participant carries them.
 */
export const SYNTHETIC_AUDIO_ATTRIBUTES: Record<string, string> = {
  synthetic_audio: "true",
  ai_label: "AI-generated voice",
  generator: "NeuraTalk",
};

export const AI_VOICE_LABEL = "AI voice";

/** Never let a label failure break a call. */
export async function labelSyntheticParticipant(lp: { setAttributes(a: Record<string, string>): Promise<void> } | undefined, extra: Record<string, string> = {}): Promise<void> {
  try { await lp?.setAttributes({ ...SYNTHETIC_AUDIO_ATTRIBUTES, ...extra }); } catch { /* best effort */ }
}
