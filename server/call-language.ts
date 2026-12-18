/**
 * Chat language vs call language.
 *
 * A person's chat language (users.preferred_language) can be any of the 23
 * languages NeuraTalk translates text into. Calls are narrower: only the
 * "voice-ready" languages below may be used as the language someone speaks
 * and hears on a call. Odia, Italian and Dutch are text-only until their
 * voice output has been tested.
 *
 * Every call path asks resolveCallLanguage() (or languageForOtherParty())
 * which language to use, so they all follow the same rules:
 *   1. A language the client asked for in this call, if it is voice-ready.
 *   2. The person's saved call language (users.call_language), if voice-ready.
 *   3. No call language saved: their chat language, if it is voice-ready, or
 *      "auto" (runtime auto-detect) when they have none -- the behaviour
 *      before call_language existed.
 *   4. Otherwise the person must choose a call language (CALL_LANGUAGE_REQUIRED).
 *      A text-only language is never used silently.
 */

export const LANGUAGES = [
  { code: "en", name: "English", voice: true },
  { code: "es", name: "Spanish", voice: true },
  { code: "hi", name: "Hindi", voice: true },
  { code: "te", name: "Telugu", voice: true },
  { code: "ta", name: "Tamil", voice: true },
  { code: "kn", name: "Kannada", voice: true },
  { code: "ml", name: "Malayalam", voice: true },
  { code: "mr", name: "Marathi", voice: true },
  { code: "gu", name: "Gujarati", voice: true },
  { code: "bn", name: "Bengali", voice: true },
  { code: "pa", name: "Punjabi", voice: true },
  { code: "ur", name: "Urdu", voice: true },
  { code: "fr", name: "French", voice: true },
  { code: "de", name: "German", voice: true },
  { code: "ja", name: "Japanese", voice: true },
  { code: "ko", name: "Korean", voice: true },
  { code: "zh", name: "Chinese", voice: true },
  { code: "ar", name: "Arabic", voice: true },
  { code: "pt", name: "Portuguese", voice: true },
  { code: "ru", name: "Russian", voice: true },
  { code: "or", name: "Odia", voice: false },
  { code: "it", name: "Italian", voice: false },
  { code: "nl", name: "Dutch", voice: false },
] as const;

export const VOICE_LANGUAGES = LANGUAGES.filter((l) => l.voice).map((l) => ({ code: l.code, name: l.name }));
const VOICE_CODES = new Set<string>(VOICE_LANGUAGES.map((l) => l.code));
export const TEXT_ONLY_CODES = new Set<string>(LANGUAGES.filter((l) => !l.voice).map((l) => l.code));

/** "te-IN" / "TE" -> "te". Empty -> "". */
export function baseCode(code: unknown): string {
  return String(code ?? "").trim().toLowerCase().split(/[-_]/)[0];
}

export function isVoiceReady(code: unknown): boolean {
  return VOICE_CODES.has(baseCode(code));
}

/** Odia, Italian, Dutch: chat translation only, never spoken on a call. */
export function isTextOnly(code: unknown): boolean {
  return TEXT_ONLY_CODES.has(baseCode(code));
}

export function languageName(code: unknown): string {
  const base = baseCode(code);
  return LANGUAGES.find((l) => l.code === base)?.name ?? String(code ?? "");
}

export type CallLanguageUser = {
  preferredLanguage?: string | null;
  callLanguage?: string | null;
} | null | undefined;

export type CallLanguageSource = "request" | "call_language" | "preferred_language" | "auto_detect";

export type CallLanguageResult =
  | { ok: true; language: string; source: CallLanguageSource }
  | { ok: false; reason: "requested_not_voice_ready" | "no_voice_ready_language"; offending: string };

function clean(code: unknown): string {
  return String(code ?? "").trim().toLowerCase();
}

/** The one rule every call path uses for the person's own call language. */
export function resolveCallLanguage(user: CallLanguageUser, requested?: string | null): CallLanguageResult {
  const req = clean(requested);
  if (req && req !== "auto") {
    if (isVoiceReady(req)) return { ok: true, language: req, source: "request" };
    return { ok: false, reason: "requested_not_voice_ready", offending: req };
  }
  const saved = clean(user?.callLanguage);
  if (saved && saved !== "auto" && isVoiceReady(saved)) {
    return { ok: true, language: saved, source: "call_language" };
  }
  const preferred = clean(user?.preferredLanguage);
  if (!preferred || preferred === "auto") return { ok: true, language: "auto", source: "auto_detect" };
  if (isVoiceReady(preferred)) return { ok: true, language: preferred, source: "preferred_language" };
  return { ok: false, reason: "no_voice_ready_language", offending: preferred };
}

/**
 * For someone who is not starting the call (the person being called, people
 * invited to a group call, a business agent, an inbound phone call). They
 * can't be asked mid-ring, so when they have no voice-ready language the
 * call uses runtime auto-detect ("auto") -- never their text-only language.
 */
export function languageForOtherParty(user: CallLanguageUser, requested?: string | null): string {
  const r = resolveCallLanguage(user, requested);
  if (r.ok) return r.language;
  if (r.reason === "requested_not_voice_ready") {
    // The caller asked for a language for this person that has no voice; use the person's own.
    const own = resolveCallLanguage(user, null);
    if (own.ok) return own.language;
  }
  return "auto";
}

export class CallLanguageRequiredError extends Error {
  readonly code = "CALL_LANGUAGE_REQUIRED";
  constructor(readonly offending: string) {
    super("CALL_LANGUAGE_REQUIRED");
  }
}

/**
 * The person starting a call. Clients that can show a call-language picker
 * send `callLanguageAware: true` and get CALL_LANGUAGE_REQUIRED back. Older
 * app builds (2.0.12 and before) can't handle that answer -- they show a
 * generic "Could not start the call" -- so for them the call goes ahead with
 * runtime auto-detect, the same as a person with no language on file.
 */
export function languageForInitiator(user: CallLanguageUser, requested: string | null | undefined, callLanguageAware: boolean): string {
  const r = resolveCallLanguage(user, requested);
  if (r.ok) return r.language;
  if (callLanguageAware) throw new CallLanguageRequiredError(r.offending);
  return "auto";
}

export function isCallLanguageRequired(error: unknown): error is CallLanguageRequiredError {
  return error instanceof CallLanguageRequiredError
    || (error instanceof Error && error.message === "CALL_LANGUAGE_REQUIRED");
}

/** The HTTP 409 body. */
export function callLanguageRequiredBody(offending?: string) {
  const name = offending ? languageName(offending) : "";
  const message = name && isTextOnly(offending)
    ? `${name} works for chat translation but not for calls yet. Choose the language you'll speak on calls.`
    : "Choose the language you'll speak on calls.";
  return { code: "CALL_LANGUAGE_REQUIRED", message, voiceLanguages: VOICE_LANGUAGES };
}

/**
 * For endpoints that take languages straight from the client and speak in
 * them: the first one that is set, not "auto" and not voice-ready, or null.
 */
export function firstNonVoiceLanguage(...languages: unknown[]): string | null {
  for (const l of languages) {
    const code = clean(l);
    if (code && code !== "auto" && !isVoiceReady(code)) return code;
  }
  return null;
}
