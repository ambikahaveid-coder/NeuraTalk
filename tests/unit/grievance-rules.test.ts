import { describe, expect, it } from "vitest";
import { clampPolicy, dueAt, LEGAL_MAX, slaClassFor, ticketRef } from "../../server/modules/compliance/grievance-rules";

describe("which clock a complaint runs on", () => {
  it("intimate images, deepfakes and child abuse: 2-hour class", () => {
    for (const c of ["intimate_images", "deepfake", "child_sexual_abuse", "Intimate or Sexual Images of Me Shared Without Consent", "AI Misuse (Deepfake, Synthetic Voice Fraud)", "Child Sexual Abuse Material"]) {
      expect(slaClassFor(c)).toBe("ncii");
    }
    expect(slaClassFor("harassment", "he posted morphed photos of me")).toBe("ncii");
  });
  it("impersonation: urgent", () => {
    expect(slaClassFor("impersonation")).toBe("urgent");
    expect(slaClassFor("Voice Cloning / Impersonation Without Consent")).toBe("urgent");
    expect(slaClassFor("other", "someone made a fake profile with my photo")).toBe("urgent");
  });
  it("orders and everything else", () => {
    expect(slaClassFor("government_order")).toBe("gov_order");
    expect(slaClassFor("spam", "a minor issue with my child's account")).toBe("standard");
    expect(slaClassFor("fraud")).toBe("standard");
  });
});

describe("deadlines", () => {
  const t0 = new Date("2026-12-12T10:00:00Z");
  it("legal maximums: 7 days / 36 h / 2 h / 3 h", () => {
    const p = clampPolicy(null);
    expect(p).toEqual(LEGAL_MAX);
    expect(dueAt("standard", t0, p).toISOString()).toBe("2026-12-19T10:00:00.000Z");
    expect(dueAt("urgent", t0, p).toISOString()).toBe("2026-12-13T22:00:00.000Z");
    expect(dueAt("ncii", t0, p).toISOString()).toBe("2026-12-12T12:00:00.000Z");
    expect(dueAt("gov_order", t0, p).toISOString()).toBe("2026-12-12T13:00:00.000Z");
  });
  it("settings can be stricter, never looser", () => {
    expect(clampPolicy({ resolveDays: 3, nciiHours: 1 })).toEqual({ ...LEGAL_MAX, resolveDays: 3, nciiHours: 1 });
    expect(clampPolicy({ resolveDays: 30, urgentHours: 72, nciiHours: 0, govOrderHours: -1 })).toEqual(LEGAL_MAX);
  });
});

it("complaint number", () => {
  expect(ticketRef(123, new Date("2026-12-12T10:00:00Z"))).toBe("GRV-2612-000123");
  expect(ticketRef(5, new Date("2026-12-31T20:00:00Z"))).toBe("GRV-2701-000005"); // 1 Jan IST
});
