/**
 * Which languages NeuraTalk may SPEAK (text-to-speech), in one place.
 *
 * Text (chat) supports all 23 languages in call-language.ts. Speech is
 * narrower: only the 20 voice-ready languages are spoken. Odia, Italian and
 * Dutch exist in some provider voice maps, but their spoken output has not
 * been verified, so they are not spoken anywhere (chat Listen, voice-message
 * translation, voice memos, calls, phone bridges) and the caller falls back to
 * showing the text. Unknown codes are refused too: a provider fed text in a
 * language it doesn't know reads it in the wrong voice/language.
 *
 * Once a text-only language's voice output has been checked on a real
 * provider, it can be enabled with SPEECH_VERIFIED_EXTRA_LANGUAGES=or,it,nl
 * (only the text-only codes are accepted there).
 *
 * "auto" / empty is allowed: the provider picks from the text, as before.
 */
import { LANGUAGES, TEXT_ONLY_CODES, baseCode, isVoiceReady, languageName } from "./call-language";

export const SPEECH_LANGUAGE_NOT_SUPPORTED = "SPEECH_LANGUAGE_NOT_SUPPORTED";

export class SpeechLanguageNotSupportedError extends Error {
  readonly code = SPEECH_LANGUAGE_NOT_SUPPORTED;
  constructor(readonly language: string) {
    super(`Speech is not available in ${languageName(language) || language || "this language"} yet`);
    this.name = "SpeechLanguageNotSupportedError";
  }
}

export function isSpeechLanguageNotSupported(error: unknown): error is SpeechLanguageNotSupportedError {
  return error instanceof SpeechLanguageNotSupportedError
    || (typeof error === "object" && error !== null && (error as { code?: unknown }).code === SPEECH_LANGUAGE_NOT_SUPPORTED);
}

function verifiedExtras(): Set<string> {
  const raw = String(process.env.SPEECH_VERIFIED_EXTRA_LANGUAGES ?? "");
  return new Set(raw.split(",").map((c) => baseCode(c)).filter((c) => TEXT_ONLY_CODES.has(c)));
}

/** May NeuraTalk speak this language? */
export function canSpeakLanguage(code: unknown): boolean {
  const base = baseCode(code);
  if (base === "" || base === "auto") return true;
  return isVoiceReady(base) || verifiedExtras().has(base);
}

/** Throws SpeechLanguageNotSupportedError when the language may not be spoken. */
export function assertCanSpeakLanguage(code: unknown): void {
  if (!canSpeakLanguage(code)) throw new SpeechLanguageNotSupportedError(String(code ?? ""));
}

/** JSON body for a refused speech request: the client keeps showing the text. */
export function speechLanguageNotSupportedBody(code: unknown) {
  const name = languageName(code) || String(code ?? "");
  return {
    error: `Listening isn't available in ${name} yet. The text is shown instead.`,
    code: SPEECH_LANGUAGE_NOT_SUPPORTED,
    language: baseCode(code),
    textOnly: true,
  };
}

/** For admin/diagnostics: the capability of every chat language. */
export function speechCapabilityMatrix() {
  const extras = verifiedExtras();
  return LANGUAGES.map((l) => ({
    code: l.code,
    name: l.name,
    text: true,
    speech: l.voice || extras.has(l.code),
    liveCall: l.voice,
  }));
}
