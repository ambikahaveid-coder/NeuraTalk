import { describe, expect, it } from "vitest";
import { auditTitle, sortAndTrim, type HistoryEvent } from "../../server/modules/admin/history-rules";

describe("admin history timeline", () => {
  it("names audit actions in plain words", () => {
    expect(auditTitle("update", "grievance_policy")).toBe("Changed · grievance policy");
    expect(auditTitle("force_logout", "user_sessions")).toBe("Force logout · user sessions");
    expect(auditTitle("APPROVE", "")).toBe("Approved");
  });
  it("puts the newest first and keeps at most the limit", () => {
    const ev = (at: string): HistoryEvent => ({ at, kind: "log", title: at, byId: null });
    const out = sortAndTrim([ev("2026-01-02T00:00:00.000Z"), ev("2026-03-01T00:00:00.000Z"), ev("2026-02-01T00:00:00.000Z")], 2);
    expect(out.map((e) => e.at.slice(0, 7))).toEqual(["2026-03", "2026-02"]);
  });
  it("never lets log rows push out decisions", () => {
    const logs: HistoryEvent[] = Array.from({ length: 10 }, (_, i) => ({ at: `2026-05-${String(i + 10)}T00:00:00.000Z`, kind: "log", title: "x", byId: null }));
    const signup: HistoryEvent = { at: "2025-01-01T00:00:00.000Z", kind: "account", title: "Company signed up", byId: null };
    const out = sortAndTrim([...logs, signup], 5);
    expect(out).toHaveLength(5);
    expect(out[out.length - 1].title).toBe("Company signed up");
  });
});
