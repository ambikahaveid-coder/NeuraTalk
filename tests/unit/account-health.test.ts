import { describe, it, expect, vi } from "vitest";

vi.mock("../../server/db", () => ({ db: {} }));

describe("business messaging account health rules", () => {
  it("rates quality from blocks/opt-outs/reports per customer reached", async () => {
    const { qualityFor } = await import("../../server/modules/messaging/account-health");
    expect(qualityFor(10, 5)).toBe("new"); // too few customers to judge
    expect(qualityFor(100, 1)).toBe("high"); // 1%
    expect(qualityFor(100, 3)).toBe("medium"); // 3%
    expect(qualityFor(100, 5)).toBe("low"); // 5%
    expect(qualityFor(1000, 19)).toBe("high");
  });

  it("uses WhatsApp's tiers (250, 2K, 10K, 100K, Unlimited), never past the ends", async () => {
    const { stepDown, nextTierFor, MESSAGING_TIERS, UNLIMITED_TIER, tierLabel } = await import("../../server/modules/messaging/account-health");
    expect(MESSAGING_TIERS).toEqual([250, 2000, 10000, 100000, UNLIMITED_TIER]);
    expect(nextTierFor(250)).toBe(2000);
    expect(nextTierFor(100000)).toBe(UNLIMITED_TIER);
    expect(nextTierFor(UNLIMITED_TIER)).toBeNull();
    expect(stepDown(10000)).toBe(2000);
    expect(stepDown(250)).toBe(250);
    expect(tierLabel(UNLIMITED_TIER)).toBe("Unlimited");
    expect(tierLabel(2000)).toBe("2,000");
  });

  it("reads the stored limit safely: unknown or missing values fall back to 250; the old 1,000 step is now 2,000", async () => {
    const { readStoredLimit } = await import("../../server/modules/messaging/account-health");
    expect(readStoredLimit(null)).toEqual({ tier: 250, pinned: false, updatedAt: null });
    expect(readStoredLimit({ messagingLimit: { tier: 999999, pinned: "yes" } })).toEqual({ tier: 250, pinned: false, updatedAt: null });
    expect(readStoredLimit({ messagingLimit: { tier: 10000, pinned: true, updatedAt: "2026-10-29T00:00:00.000Z" } }))
      .toEqual({ tier: 10000, pinned: true, updatedAt: "2026-10-29T00:00:00.000Z" });
    expect(readStoredLimit({ messagingLimit: { tier: 1000, pinned: true } }).tier).toBe(2000);
  });
});

describe("WhatsApp-style message pricing rules", () => {
  it("monthly volume discounts apply from each tier's start", async () => {
    const { discountFor, cleanVolumeTiers } = await import("../../server/modules/messaging/pricing");
    const tiers = cleanVolumeTiers([{ fromMessages: 100000, discountPercent: 10 }, { fromMessages: 10000, discountPercent: 5 }, { fromMessages: -1, discountPercent: 50 }, { fromMessages: 5, discountPercent: 100 }]);
    expect(tiers).toEqual([{ fromMessages: 10000, discountPercent: 5 }, { fromMessages: 100000, discountPercent: 10 }]);
    expect(discountFor(tiers, 0)).toBe(0);
    expect(discountFor(tiers, 9999)).toBe(0);
    expect(discountFor(tiers, 10000)).toBe(5);
    expect(discountFor(tiers, 250000)).toBe(10);
  });
});

describe("template quality (WhatsApp pausing)", () => {
  it("rates templates only with enough recipients, Low at 5% bad reactions", async () => {
    const { ratingFor, PAUSE_HOURS } = await import("../../server/modules/messaging/template-quality");
    expect(ratingFor(19, 19)).toBe("unknown");
    expect(ratingFor(100, 1)).toBe("high");
    expect(ratingFor(100, 4)).toBe("medium");
    expect(ratingFor(100, 5)).toBe("low");
    expect(PAUSE_HOURS).toEqual([3, 6]); // 3rd time: turned off
  });
});
