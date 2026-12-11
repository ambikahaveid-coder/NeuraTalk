import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/db", () => ({ db: {} }));

import { enforcementOf, strikesOf, nextLadderStep, enforcementErrorBody, BusinessEnforcementError, type PolicyAction } from "../../server/modules/messaging/policy";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-11T12:00:00Z");
let nextId = 1;
function a(action: PolicyAction["action"], daysAgo: number, extra: Partial<PolicyAction> = {}): PolicyAction {
  return { id: nextId++, action, reason: "r", reportId: null, createdAt: new Date(NOW - daysAgo * DAY).toISOString(), expiresAt: null, overturnedAt: null, ...extra };
}
// Newest first, like listPolicyActions.
const list = (...xs: PolicyAction[]) => xs;

describe("enforcement ladder (WhatsApp-style policy enforcement)", () => {
  it("nothing in force with no actions or only warnings", () => {
    expect(enforcementOf([], NOW).level).toBe("none");
    expect(enforcementOf(list(a("warning", 1)), NOW).level).toBe("none");
  });

  it("a timed pause is in force until it ends, then ends by itself", () => {
    const pause = a("restricted", 0.5, { expiresAt: new Date(NOW + 0.5 * DAY).toISOString() });
    expect(enforcementOf(list(pause), NOW)).toMatchObject({ level: "restricted", until: pause.expiresAt });
    expect(enforcementOf(list(pause), NOW + DAY).level).toBe("none");
  });

  it("an open-ended pause stays until lifted", () => {
    expect(enforcementOf(list(a("restricted", 40)), NOW).level).toBe("restricted");
    expect(enforcementOf(list(a("lifted", 1), a("restricted", 40)), NOW).level).toBe("none");
  });

  it("the newest of lock / disable / lift wins, and warnings don't hide it", () => {
    expect(enforcementOf(list(a("warning", 0), a("locked", 1)), NOW).level).toBe("locked");
    expect(enforcementOf(list(a("disabled", 0), a("locked", 1)), NOW).level).toBe("disabled");
  });

  it("an overturned action is skipped: the one before it applies again", () => {
    const lock = a("locked", 0, { overturnedAt: new Date(NOW).toISOString() });
    expect(enforcementOf(list(lock), NOW).level).toBe("none");
    expect(enforcementOf(list(lock, a("restricted", 2)), NOW).level).toBe("restricted");
  });

  it("strikes: last 365 days, not lifts, not overturned", () => {
    const xs = list(
      a("lifted", 0), a("locked", 1), a("restricted", 10, { overturnedAt: new Date(NOW).toISOString() }),
      a("warning", 100), a("warning", 400),
    );
    expect(strikesOf(xs, NOW)).toBe(2);
  });

  it("next step: warning → 1 / 3 / 7 / 30 days → lock → disable", () => {
    expect(nextLadderStep(0)).toMatchObject({ action: "warning" });
    expect([1, 2, 3, 4].map((s) => nextLadderStep(s).days)).toEqual([1, 3, 7, 30]);
    expect(nextLadderStep(5).action).toBe("locked");
    expect(nextLadderStep(6).action).toBe("disabled");
    expect(nextLadderStep(12).action).toBe("disabled");
  });

  it("locked / disabled send errors map to 403 with their code", () => {
    const e = new BusinessEnforcementError("ACCOUNT_LOCKED", "Spam.");
    expect(e.status).toBe(403);
    // Named like TemplateSendError so every existing send handler maps it by name.
    expect(e.name).toBe("TemplateSendError");
    expect(enforcementErrorBody(e)).toMatchObject({ code: "ACCOUNT_LOCKED" });
    expect(enforcementErrorBody(new Error("other"))).toBeNull();
  });
});
