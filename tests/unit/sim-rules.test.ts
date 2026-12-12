import { describe, expect, it } from "vitest";
import { decide, DEFAULT_SIM_POLICY, evaluateSim, isGrandfathered, normalizePolicy } from "../../server/modules/compliance/sim-rules";

const android = (o: Partial<Parameters<typeof evaluateSim>[0]> = {}) => ({ platform: "android", simReady: true, operators: ["40445"], numbers: [], permission: true, ...o });

describe("what the phone reports", () => {
  it("no SIM", () => expect(evaluateSim(android({ simReady: false }), "+919999000001", null)).toBe("no_sim"));
  it("number readable: must be the account's number", () => {
    expect(evaluateSim(android({ numbers: ["+91 99990 00001"] }), "+919999000001", null)).toBe("ok");
    expect(evaluateSim(android({ numbers: ["9876543210"] }), "+919999000001", null)).toBe("number_mismatch");
  });
  it("number not readable: the bound SIM's operator must still be there", () => {
    const binding = { operators: ["40445"], boundAt: "x" };
    expect(evaluateSim(android(), "+919999000001", binding)).toBe("ok");
    expect(evaluateSim(android({ operators: ["405857"] }), "+919999000001", binding)).toBe("sim_changed");
    expect(evaluateSim(android({ operators: ["405857", "40445"] }), "+919999000001", binding)).toBe("ok"); // dual SIM
  });
  it("iPhone can't be checked", () => expect(evaluateSim({ ...android(), platform: "ios" }, "+919999000001", null)).toBe("unsupported"));
});

describe("what happens", () => {
  const now = new Date("2027-01-05T10:00:00Z");
  const newUser = "2027-01-02T00:00:00Z", oldUser = "2026-06-01T00:00:00Z";
  const enforce = normalizePolicy({ mode: "enforce" });
  it("accounts created by 31 Dec 2026 are existing (graded), later ones are not", () => {
    expect(isGrandfathered("2026-12-31T18:00:00Z", enforce, now)).toBe(true); // 23:30 IST 31 Dec
    expect(isGrandfathered("2026-12-31T18:31:00Z", enforce, now)).toBe(false); // 00:01 IST 1 Jan
    expect(isGrandfathered(oldUser, normalizePolicy({ mode: "enforce", grandfatherUntil: "2027-01-01T00:00:00Z" }), now)).toBe(false);
  });
  it("enforce: a new account without its SIM is blocked; an existing one is prompted", () => {
    expect(decide(enforce, "no_sim", null, newUser, now).action).toBe("block");
    expect(decide(enforce, "no_sim", null, oldUser, now).action).toBe("prompt");
  });
  it("a check older than 24 h + grace counts as stale", () => {
    const d = decide(enforce, "ok", "2027-01-03T00:00:00Z", newUser, now);
    expect(d.effective).toBe("stale");
    expect(d.action).toBe("block");
    expect(decide(enforce, "ok", "2027-01-05T00:00:00Z", newUser, now).action).toBe("none");
  });
  it("notify only prompts, monitor/off do nothing", () => {
    expect(decide(normalizePolicy({ mode: "notify" }), "no_sim", null, newUser, now).action).toBe("prompt");
    expect(decide(normalizePolicy({ mode: "monitor" }), "no_sim", null, newUser, now).action).toBe("none");
    expect(decide(normalizePolicy({ mode: "off" }), "no_sim", null, newUser, now).action).toBe("none");
  });
  it("iPhones allowed unless the super admin turns that off", () => {
    expect(decide(enforce, "unsupported", null, newUser, now).action).toBe("none");
    expect(decide(normalizePolicy({ mode: "enforce", allowIos: false }), "unsupported", null, newUser, now).action).toBe("block");
  });
  it("checks can't be less often than every 24 hours", () => {
    expect(normalizePolicy({ checkHours: 72 }).checkHours).toBe(24);
    expect(normalizePolicy({ mode: "bogus" as never }).mode).toBe(DEFAULT_SIM_POLICY.mode);
  });
});
