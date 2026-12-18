import { describe, it, expect, vi, afterEach } from "vitest";

// Speech-language rules (which languages may be spoken) and the external
// LiveKit target guard. Voice providers are faked: no network is used.

const providerCalls: string[] = [];
vi.mock("../../server/azure-service", () => ({
  isAzureSpeechAvailable: () => true,
  azureTTS: async (_t: string, lang: string) => { providerCalls.push(`azure:${lang}`); return Buffer.from("mp3"); },
  azureSTT: async () => "",
}));
vi.mock("../../server/sarvam-service", () => ({
  isSarvamAvailable: () => true,
  isSarvamLanguage: () => true,
  sarvamTTS: async (_t: string, lang: string) => { providerCalls.push(`sarvam:${lang}`); return Buffer.from("wav"); },
  sarvamSTT: async () => "",
}));
vi.mock("../../server/elevenlabs-service", () => ({
  elevenLabsTTS: async () => { providerCalls.push("elevenlabs"); return Buffer.from("x"); },
  elevenLabsSTT: async () => "",
  ELEVENLABS_VOICES: { rachel: "r" },
}));

const VOICE20 = ["en", "es", "hi", "te", "ta", "kn", "ml", "mr", "gu", "bn", "pa", "ur", "fr", "de", "ja", "ko", "zh", "ar", "pt", "ru"];

describe("which languages may be spoken", () => {
  afterEach(() => { delete process.env.SPEECH_VERIFIED_EXTRA_LANGUAGES; });

  it("the 20 voice-ready languages (and region forms) may be spoken", async () => {
    const m = await import("../../server/speech-languages");
    for (const c of VOICE20) expect(m.canSpeakLanguage(c)).toBe(true);
    expect(m.canSpeakLanguage("te-IN")).toBe(true);
    expect(m.canSpeakLanguage("EN")).toBe(true);
  });

  it("Odia, Italian, Dutch and unknown codes may not; auto/empty is left to the provider", async () => {
    const m = await import("../../server/speech-languages");
    for (const c of ["or", "it", "nl", "or-IN", "it-IT", "nl-NL", "xx", "tr", "klingon"]) expect(m.canSpeakLanguage(c)).toBe(false);
    expect(m.canSpeakLanguage("auto")).toBe(true);
    expect(m.canSpeakLanguage("")).toBe(true);
  });

  it("a text-only language can be enabled only after verification, and only those three", async () => {
    const m = await import("../../server/speech-languages");
    process.env.SPEECH_VERIFIED_EXTRA_LANGUAGES = "it, xx, tr";
    expect(m.canSpeakLanguage("it")).toBe(true);
    expect(m.canSpeakLanguage("nl")).toBe(false);
    expect(m.canSpeakLanguage("xx")).toBe(false);
    expect(m.canSpeakLanguage("tr")).toBe(false);
  });

  it("refusal body names the language and says the text is shown", async () => {
    const m = await import("../../server/speech-languages");
    const body = m.speechLanguageNotSupportedBody("or");
    expect(body.code).toBe("SPEECH_LANGUAGE_NOT_SUPPORTED");
    expect(body.error).toMatch(/Odia/);
    expect(body.textOnly).toBe(true);
  });

  it("capability matrix: 23 text languages, 20 spoken, 20 on live calls", async () => {
    const m = await import("../../server/speech-languages");
    const rows = m.speechCapabilityMatrix();
    expect(rows).toHaveLength(23);
    expect(rows.filter((r) => r.text)).toHaveLength(23);
    expect(rows.filter((r) => r.speech)).toHaveLength(20);
    expect(rows.filter((r) => r.liveCall)).toHaveLength(20);
  });
});

describe("the shared text-to-speech function", () => {
  it("never sends Odia/Italian/Dutch/unknown text to any voice provider", async () => {
    const { textToSpeech } = await import("../../server/ai_integrations/audio/client");
    providerCalls.length = 0;
    for (const lang of ["or", "it", "nl", "xx"]) {
      await expect(textToSpeech("hello", "nova", "mp3", lang)).rejects.toMatchObject({ code: "SPEECH_LANGUAGE_NOT_SUPPORTED" });
    }
    expect(providerCalls).toEqual([]);
  });

  it("still speaks a voice-ready language", async () => {
    const { textToSpeech } = await import("../../server/ai_integrations/audio/client");
    providerCalls.length = 0;
    const audio = await textToSpeech("namaste", "nova", "mp3", "te");
    expect(audio.length).toBeGreaterThan(0);
    expect(providerCalls[0]).toBe("sarvam:te");
  });
});

describe("LiveKit target guard (local/test/staging never reach an unapproved LiveKit)", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of ["NEURATALK_ENV", "LIVEKIT_ALLOWED_HOSTS"]) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  });

  it("test runs (vitest) count as test: local hosts only, unless listed", async () => {
    delete process.env.NEURATALK_ENV;
    const g = await import("../../server/external-safety");
    expect(g.deploymentEnv()).toBe("test");
    expect(g.checkLiveKitTarget("ws://127.0.0.1:7880").allowed).toBe(true);
    expect(g.checkLiveKitTarget("ws://localhost:7880").allowed).toBe(true);
    expect(g.checkLiveKitTarget("ws://192.168.1.20:7880").allowed).toBe(true);
    expect(g.checkLiveKitTarget("wss://neuratalk-prod.livekit.cloud").allowed).toBe(false);
    process.env.LIVEKIT_ALLOWED_HOSTS = "my-test.livekit.cloud";
    expect(g.checkLiveKitTarget("wss://my-test.livekit.cloud").allowed).toBe(true);
    expect(g.checkLiveKitTarget("wss://neuratalk-prod.livekit.cloud").allowed).toBe(false);
  });

  it("staging must name its own LiveKit host", async () => {
    process.env.NEURATALK_ENV = "staging";
    const g = await import("../../server/external-safety");
    delete process.env.LIVEKIT_ALLOWED_HOSTS;
    expect(g.checkLiveKitTarget("wss://staging.livekit.cloud").allowed).toBe(false);
    expect(g.checkLiveKitTarget("ws://127.0.0.1:7880").allowed).toBe(false);
    process.env.LIVEKIT_ALLOWED_HOSTS = "staging.livekit.cloud";
    expect(g.checkLiveKitTarget("wss://staging.livekit.cloud").allowed).toBe(true);
    expect(g.checkLiveKitTarget("wss://prod.livekit.cloud").allowed).toBe(false);
  });

  it("production is unchanged", async () => {
    process.env.NEURATALK_ENV = "production";
    const g = await import("../../server/external-safety");
    expect(g.checkLiveKitTarget("wss://anything.livekit.cloud").allowed).toBe(true);
  });

  it("the LiveKit service treats a refused target as not configured (no room calls made)", async () => {
    process.env.NEURATALK_ENV = "local";
    delete process.env.LIVEKIT_ALLOWED_HOSTS;
    const before = { url: process.env.LIVEKIT_URL, k: process.env.LIVEKIT_API_KEY, s: process.env.LIVEKIT_API_SECRET };
    process.env.LIVEKIT_URL = "wss://neuratalk-prod.livekit.cloud";
    process.env.LIVEKIT_API_KEY = "k";
    process.env.LIVEKIT_API_SECRET = "s".repeat(32);
    try {
      const lk = await import("../../server/livekit-service");
      expect(lk.isLiveKitConfigured()).toBe(false);
      expect(lk.getClientConfig().url).toBeNull();
      await expect(lk.createCallRoom({ callId: "call_x" } as any)).rejects.toThrow();
      process.env.LIVEKIT_URL = "ws://127.0.0.1:9";
      expect(lk.isLiveKitConfigured()).toBe(true);
    } finally {
      process.env.LIVEKIT_URL = before.url; process.env.LIVEKIT_API_KEY = before.k; process.env.LIVEKIT_API_SECRET = before.s;
      if (before.url === undefined) delete process.env.LIVEKIT_URL;
      if (before.k === undefined) delete process.env.LIVEKIT_API_KEY;
      if (before.s === undefined) delete process.env.LIVEKIT_API_SECRET;
    }
  });
});
