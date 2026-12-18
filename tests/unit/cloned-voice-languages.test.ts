import { describe, expect, it } from "vitest";
import { canSpeakInClonedVoice } from "../../server/realtime-translation-core";

describe("canSpeakInClonedVoice", () => {
  it("speaks Indian languages in the caller's own voice, Telugu included", () => {
    for (const language of ["te", "te-IN", "hi", "ta", "kn", "ml", "bn", "mr", "gu", "pa", "en-IN"]) {
      expect(canSpeakInClonedVoice(language)).toBe(true);
    }
  });

  // Changed with call_language (server/call-language.ts): the voice provider
  // lists Odia, Italian and Dutch, but NeuraTalk keeps them chat-only until
  // their voice output is tested, so a call never speaks them.
  it("never speaks the text-only languages (Odia, Italian, Dutch)", () => {
    for (const language of ["or", "it", "nl", "or-IN", "it-IT", "nl-NL"]) {
      expect(canSpeakInClonedVoice(language)).toBe(false);
    }
  });

  it("falls back to the standard voice for a language the model cannot speak", () => {
    expect(canSpeakInClonedVoice("xx")).toBe(false);
  });
});
