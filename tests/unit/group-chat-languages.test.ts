import { describe, it, expect, vi } from "vitest";

// group-chats.ts opens the database at import; these tests only read the language list.
vi.mock("../../server/db", () => ({ db: {} }));

// The list the endpoint returned before Odia, Italian and Dutch were added.
const PREVIOUS_20 = [
  ["en", "English"], ["es", "Spanish"], ["hi", "Hindi"], ["te", "Telugu"], ["ta", "Tamil"],
  ["kn", "Kannada"], ["ml", "Malayalam"], ["mr", "Marathi"], ["gu", "Gujarati"], ["bn", "Bengali"],
  ["pa", "Punjabi"], ["ur", "Urdu"], ["fr", "French"], ["de", "German"], ["ja", "Japanese"],
  ["ko", "Korean"], ["zh", "Chinese"], ["ar", "Arabic"], ["pt", "Portuguese"], ["ru", "Russian"],
];

describe("group chat languages", () => {
  it("default list is unchanged for older app builds: same 20, same order, same shape", async () => {
    const { languagesFor } = await import("../../server/group-chats");
    const list = languagesFor(undefined);
    expect(list.map((l) => [l.code, l.name])).toEqual(PREVIOUS_20);
    expect(list.every((l) => Object.keys(l).join(",") === "code,name")).toBe(true);
  }, 30_000);

  it("include=text gives all 23 with no duplicate codes", async () => {
    const { languagesFor } = await import("../../server/group-chats");
    const list = languagesFor("text");
    expect(list).toHaveLength(23);
    expect(new Set(list.map((l) => l.code)).size).toBe(23);
    expect(list.slice(0, 20).map((l) => [l.code, l.name])).toEqual(PREVIOUS_20);
    expect(list.slice(20).map((l) => l.code)).toEqual(["or", "it", "nl"]);
  });

  it("keeps text and voice apart: the three new languages are text only", async () => {
    const { languagesFor } = await import("../../server/group-chats");
    const list = languagesFor("text");
    expect(list.every((l) => l.text === true)).toBe(true);
    expect(list.filter((l) => !l.voice).map((l) => l.code)).toEqual(["or", "it", "nl"]);
  });

  it("an unknown include value falls back to the default list", async () => {
    const { languagesFor } = await import("../../server/group-chats");
    expect(languagesFor("everything")).toEqual(languagesFor(undefined));
    expect(languagesFor(["text"])).toEqual(languagesFor(undefined));
  });

  it("matches the website / admin seed list (same 23 codes)", async () => {
    const { languagesFor } = await import("../../server/group-chats");
    const fs = await import("fs");
    const seed = fs.readFileSync("server/seed.ts", "utf8");
    const seedCodes = [...seed.matchAll(/\{ code: "([a-z]{2})", name:/g)].map((m) => m[1]).sort();
    expect(seedCodes).toHaveLength(23);
    expect(languagesFor("text").map((l) => l.code).sort()).toEqual(seedCodes);
  });

  it("the chat translator names every one of the 23 (no bare codes sent to the model)", async () => {
    const fs = await import("fs");
    const src = fs.readFileSync("server/translation/chat-translate.ts", "utf8");
    const block = src.slice(src.indexOf("LANGUAGE_NAMES"), src.indexOf("};", src.indexOf("LANGUAGE_NAMES")));
    const named = new Set([...block.matchAll(/\b([a-z]{2}): "/g)].map((m) => m[1]));
    const { languagesFor } = await import("../../server/group-chats");
    expect(languagesFor("text").filter((l) => !named.has(l.code)).map((l) => l.code)).toEqual([]);
  });
});
