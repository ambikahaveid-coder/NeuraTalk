import { describe, expect, it } from "vitest";
import { allowedByAudience, audienceIdsOf, audienceModeOf, pickAudience, statusReplyQuote } from "../../server/status-rules";

describe("status audience", () => {
  it("everyone by default, and for old updates without a saved choice", () => {
    expect(allowedByAudience({}, 5)).toBe(true);
    expect(allowedByAudience({ audienceMode: null, audienceIds: null }, 5)).toBe(true);
    expect(audienceModeOf("nonsense")).toBe("all");
  });
  it("everyone except", () => {
    const post = { audienceMode: "except", audienceIds: [5, 6] };
    expect(allowedByAudience(post, 5)).toBe(false);
    expect(allowedByAudience(post, 7)).toBe(true);
  });
  it("only some people; an empty or broken list shows it to nobody", () => {
    expect(allowedByAudience({ audienceMode: "only", audienceIds: [5] }, 5)).toBe(true);
    expect(allowedByAudience({ audienceMode: "only", audienceIds: [5] }, 6)).toBe(false);
    expect(allowedByAudience({ audienceMode: "only", audienceIds: "broken" }, 5)).toBe(false);
  });
  it("picks from chat partners only", () => {
    expect(pickAudience([1, 2, 3], "only", [2, 99])).toEqual([2]);
    expect(pickAudience([1, 2, 3], "except", [2])).toEqual([1, 3]);
  });
  it("cleans ids", () => expect(audienceIdsOf([1, "2", 1, -3, null, 1.5])).toEqual([1, 2]));
});

describe("status reply quote", () => {
  it("keeps the author's own words, shortened", () => {
    const q = statusReplyQuote({ id: 9, kind: "text", textContent: "a".repeat(300), background: "#1E66F5" }, 4);
    expect(q.text).toHaveLength(160);
    expect(q).toMatchObject({ statusId: 9, ownerId: 4, kind: "text" });
    expect(statusReplyQuote({ id: 1, kind: "photo", textContent: null, background: null }, 4).text).toBe("");
  });
});
