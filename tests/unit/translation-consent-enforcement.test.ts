import { describe, it, expect } from "vitest";
import { isTranslationConsentDenied } from "../../server/translation-consent";

/**
 * P0-4: users.consentTranslation was written by /api/compliance/consent but
 * never read anywhere -- translation ran through Sarvam/Azure/OpenAI/
 * ElevenLabs regardless of its value. Now enforced via a single shared
 * predicate (isTranslationConsentDenied), called BEFORE any provider is
 * invoked, at all three chat-translation entry points: personal chat text
 * send (server/personal-chat-routes.ts), group chat text send, and group
 * chat voice-message processing (both in server/group-chats.ts).
 *
 * Opt-out semantics (see server/translation-consent.ts): consentTranslation
 * defaults to false and the apps never record consent, so `false` alone means
 * "never asked". Only a recorded refusal -- false WITH a consentTimestamp from
 * /api/compliance/consent -- blocks translation.
 */

describe("P0-4: isTranslationConsentDenied predicate", () => {
  const recordedAt = new Date("2026-10-01T10:00:00Z");

  it("1. recorded refusal (false + consent timestamp) -> denied (providers must not be called)", () => {
    expect(isTranslationConsentDenied(false, recordedAt)).toBe(true);
    expect(isTranslationConsentDenied(false, recordedAt.toISOString())).toBe(true);
  });

  it("2. consent true -> not denied, recorded or not", () => {
    expect(isTranslationConsentDenied(true, recordedAt)).toBe(false);
    expect(isTranslationConsentDenied(true, null)).toBe(false);
  });

  it("schema default (false, never recorded) -> not denied -- this is every real user, since no app records consent", () => {
    expect(isTranslationConsentDenied(false, null)).toBe(false);
    expect(isTranslationConsentDenied(false, undefined)).toBe(false);
  });

  it("unset/null consent -> not denied", () => {
    expect(isTranslationConsentDenied(undefined, undefined)).toBe(false);
    expect(isTranslationConsentDenied(null, recordedAt)).toBe(false);
  });
});

describe("P0-4: consent gate is wired BEFORE any provider call at all three chat entry points", () => {
  it("personal-chat-routes.ts gates the translatePersonalText calls behind translationConsentDenied", async () => {
    const fs = await import("fs");
    const path = await import("path");
    const source = fs.readFileSync(path.resolve(__dirname, "../../server/personal-chat-routes.ts"), "utf8");

    // Translation now runs after delivery (finishMessageInBackground), but the
    // send route still decides, from the consent flag, whether it may run.
    const gateIdx = source.indexOf("const translationConsentDenied = isTranslationConsentDenied(");
    expect(gateIdx).toBeGreaterThan(-1);
    const allowedIdx = source.indexOf("const translationAllowed = ");
    expect(allowedIdx).toBeGreaterThan(gateIdx);
    const allowedLine = source.slice(allowedIdx, source.indexOf("\n", allowedIdx));
    expect(allowedLine).toContain("senderRow?.translationEnabled !== false");
    expect(allowedLine).toContain("!translationConsentDenied");
    expect(source).toContain("translationAllowed,");

    // The only translatePersonalText call for chat messages sits behind that decision.
    const providerCallIdx = source.indexOf("translatePersonalText(content");
    expect(providerCallIdx).toBeGreaterThan(-1);
    // Targets are empty unless consent allows translation; the AI-minutes check comes after.
    const targetsIdx = source.lastIndexOf("const targets = isText && job.translationAllowed", providerCallIdx);
    expect(targetsIdx).toBeGreaterThan(-1);
    const guardIdx = source.lastIndexOf("if (targets.length > 0 && await mayTranslateChatFor(job.viewerId))", providerCallIdx);
    expect(guardIdx).toBeGreaterThan(targetsIdx);
    expect(source.slice(guardIdx, providerCallIdx)).not.toContain("\n  }\n");
  });

  it("group-chats.ts gates the TEXT-message translateText loop behind groupTranslationConsentDenied", async () => {
    const fs = await import("fs");
    const path = await import("path");
    const source = fs.readFileSync(path.resolve(__dirname, "../../server/group-chats.ts"), "utf8");

    const textRouteIdx = source.indexOf('router.post("/api/group-chats/:groupId/messages"');
    const voiceRouteIdx = source.indexOf('router.post("/api/group-chats/:groupId/voice-messages"');
    // The text route sends through the shared sendGroupMessage (also used by the business-group API).
    expect(source.slice(textRouteIdx, voiceRouteIdx)).toContain("sendGroupMessage(");
    const sendFnIdx = source.indexOf("export async function sendGroupMessage(");
    expect(sendFnIdx).toBeGreaterThan(-1);
    const textRouteBody = source.slice(sendFnIdx, textRouteIdx);

    expect(textRouteBody).toContain("groupTranslationConsentDenied");
    const gateIdx = textRouteBody.indexOf("groupTranslationConsentDenied = isTranslationConsentDenied(");
    const providerCallIdx = textRouteBody.indexOf("await translateText(");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(providerCallIdx).toBeGreaterThan(-1);
    expect(gateIdx).toBeLessThan(providerCallIdx);
  });

  it("group-chats.ts gates the VOICE-message translation loop (processVoiceMessage) behind voiceTranslationConsentDenied -- a separate route, so consent can't be bypassed by switching to voice", async () => {
    const fs = await import("fs");
    const path = await import("path");
    const source = fs.readFileSync(path.resolve(__dirname, "../../server/group-chats.ts"), "utf8");

    const fnIdx = source.indexOf("async function processVoiceMessage(");
    expect(fnIdx).toBeGreaterThan(-1);
    const fnBody = source.slice(fnIdx);

    expect(fnBody).toContain("voiceTranslationConsentDenied");
    const gateIdx = fnBody.indexOf("voiceTranslationConsentDenied = isTranslationConsentDenied(");
    const providerCallIdx = fnBody.indexOf("await translateText(");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(providerCallIdx).toBeGreaterThan(-1);
    expect(gateIdx).toBeLessThan(providerCallIdx);
  });

  it("3. provider-failure fail-open behavior in translatePersonalText is untouched -- the try/catch chain still ends by returning the original text, not throwing or fabricating a translation", async () => {
    const fs = await import("fs");
    const path = await import("path");
    const source = fs.readFileSync(path.resolve(__dirname, "../../server/personal-chat-routes.ts"), "utf8");
    const fnIdx = source.indexOf("async function translatePersonalText(");
    const fnEndIdx = source.indexOf("\nasync function resolveRecipientUser", fnIdx);
    const fnBody = source.slice(fnIdx, fnEndIdx);
    // The final catch of the final fallback (elevenlabs) must return the
    // original `text`, not throw or return an empty/fabricated string.
    expect(fnBody).toMatch(/catch\s*\{\s*return text;\s*\}/);
  });
});
