import { describe, it, expect } from "vitest";
import {
  LANGUAGES,
  VOICE_LANGUAGES,
  isVoiceReady,
  isTextOnly,
  resolveCallLanguage,
  languageForOtherParty,
  languageForInitiator,
  CallLanguageRequiredError,
  isCallLanguageRequired,
  callLanguageRequiredBody,
  firstNonVoiceLanguage,
} from "../../server/call-language";
import { canSpeakInClonedVoice } from "../../server/realtime-translation-core";

const VOICE_20 = ["en", "es", "hi", "te", "ta", "kn", "ml", "mr", "gu", "bn", "pa", "ur", "fr", "de", "ja", "ko", "zh", "ar", "pt", "ru"];

describe("call language lists", () => {
  it("23 languages: 20 voice-ready, Odia/Italian/Dutch text-only", () => {
    expect(LANGUAGES).toHaveLength(23);
    expect(VOICE_LANGUAGES.map((l) => l.code)).toEqual(VOICE_20);
    for (const c of ["or", "it", "nl"]) {
      expect(isTextOnly(c)).toBe(true);
      expect(isVoiceReady(c)).toBe(false);
    }
    expect(isVoiceReady("te-IN")).toBe(true);
    expect(isVoiceReady("OR")).toBe(false);
    expect(isVoiceReady("sv")).toBe(false);
  });
});

describe("resolveCallLanguage", () => {
  it("1. explicit voice-ready call language is used", () => {
    expect(resolveCallLanguage({ preferredLanguage: "or", callLanguage: "hi" })).toEqual({ ok: true, language: "hi", source: "call_language" });
    expect(resolveCallLanguage({ preferredLanguage: "te", callLanguage: "en" })).toEqual({ ok: true, language: "en", source: "call_language" });
  });

  it("2. NULL call language + voice-ready chat language = existing behaviour", () => {
    for (const code of VOICE_20) {
      expect(resolveCallLanguage({ preferredLanguage: code, callLanguage: null })).toEqual({ ok: true, language: code, source: "preferred_language" });
    }
    // No language on file: runtime auto-detect, as before.
    expect(resolveCallLanguage({ preferredLanguage: null, callLanguage: null })).toEqual({ ok: true, language: "auto", source: "auto_detect" });
    expect(resolveCallLanguage({ preferredLanguage: "auto" })).toEqual({ ok: true, language: "auto", source: "auto_detect" });
    expect(resolveCallLanguage(undefined)).toEqual({ ok: true, language: "auto", source: "auto_detect" });
  });

  it("3/4. text-only chat language and no call language -> required, never used", () => {
    for (const code of ["or", "it", "nl"]) {
      const r = resolveCallLanguage({ preferredLanguage: code, callLanguage: null });
      expect(r).toEqual({ ok: false, reason: "no_voice_ready_language", offending: code });
    }
  });

  it("a requested voice-ready language wins; a requested text-only one is refused", () => {
    expect(resolveCallLanguage({ preferredLanguage: "or" }, "ta")).toEqual({ ok: true, language: "ta", source: "request" });
    expect(resolveCallLanguage({ preferredLanguage: "te" }, "it")).toEqual({ ok: false, reason: "requested_not_voice_ready", offending: "it" });
    // "auto" in the request means "not specified" (the app always sends it).
    expect(resolveCallLanguage({ preferredLanguage: "te" }, "auto")).toEqual({ ok: true, language: "te", source: "preferred_language" });
  });

  it("a bad stored call language is ignored, not used", () => {
    expect(resolveCallLanguage({ preferredLanguage: "te", callLanguage: "nl" })).toEqual({ ok: true, language: "te", source: "preferred_language" });
  });
});

describe("other party (callee, invitee, agent, inbound)", () => {
  it("falls back to auto-detect instead of a text-only language", () => {
    expect(languageForOtherParty({ preferredLanguage: "or" })).toBe("auto");
    expect(languageForOtherParty({ preferredLanguage: "or", callLanguage: "hi" })).toBe("hi");
    expect(languageForOtherParty({ preferredLanguage: "te" })).toBe("te");
  });
  it("a text-only language requested for them is replaced by their own", () => {
    expect(languageForOtherParty({ preferredLanguage: "te" }, "it")).toBe("te");
    expect(languageForOtherParty({ preferredLanguage: "nl" }, "it")).toBe("auto");
  });
});

describe("initiator", () => {
  it("aware clients get CALL_LANGUAGE_REQUIRED", () => {
    expect(() => languageForInitiator({ preferredLanguage: "or" }, "auto", true)).toThrow(CallLanguageRequiredError);
    try {
      languageForInitiator({ preferredLanguage: "or" }, "auto", true);
    } catch (e) {
      expect(isCallLanguageRequired(e)).toBe(true);
      expect((e as CallLanguageRequiredError).offending).toBe("or");
    }
  });
  it("older clients (no flag) get auto-detect, never the text-only language", () => {
    expect(languageForInitiator({ preferredLanguage: "or" }, "auto", false)).toBe("auto");
    expect(languageForInitiator({ preferredLanguage: "te" }, "it", false)).toBe("auto");
  });
  it("voice-ready users are unaffected either way", () => {
    expect(languageForInitiator({ preferredLanguage: "te" }, "auto", true)).toBe("te");
    expect(languageForInitiator({ preferredLanguage: "te" }, "auto", false)).toBe("te");
  });
});

describe("responses and gates", () => {
  it("409 body names the language and lists only voice-ready ones", () => {
    const body = callLanguageRequiredBody("or");
    expect(body.code).toBe("CALL_LANGUAGE_REQUIRED");
    expect(body.message).toContain("Odia");
    expect(body.voiceLanguages.map((l) => l.code)).toEqual(VOICE_20);
  });
  it("firstNonVoiceLanguage", () => {
    expect(firstNonVoiceLanguage("auto", "te")).toBeNull();
    expect(firstNonVoiceLanguage(undefined, "")).toBeNull();
    expect(firstNonVoiceLanguage("te", "it")).toBe("it");
  });
  it("the bot never speaks a text-only language in a cloned voice", () => {
    for (const c of ["or", "it", "nl", "it-IT"]) expect(canSpeakInClonedVoice(c)).toBe(false);
    for (const c of ["te", "hi", "en", "ta"]) expect(canSpeakInClonedVoice(c)).toBe(true);
  });
});
