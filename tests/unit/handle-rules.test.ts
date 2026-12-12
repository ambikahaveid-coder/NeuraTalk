import { describe, expect, it } from "vitest";
import { handleProblem, normalizeHandle } from "../../server/modules/chat/handle-rules";

describe("@username rules", () => {
  it("normalizes", () => {
    expect(normalizeHandle("  @@Kiran.K ")).toBe("kiran.k");
  });
  it("accepts good names", () => {
    for (const h of ["kiran", "kiran.k", "ravi_99", "a1b", "@Sushma.Reddy"]) expect(handleProblem(h)).toBeNull();
  });
  it("refuses bad names with a reason", () => {
    expect(handleProblem("ab")).toMatch(/at least 3/);
    expect(handleProblem("a".repeat(31))).toMatch(/at most 30/);
    expect(handleProblem("kiran k")).toMatch(/only letters/);
    expect(handleProblem("kiran-k")).toMatch(/only letters/);
    expect(handleProblem("9876543210")).toMatch(/one letter/);
    expect(handleProblem(".kiran")).toMatch(/dot/);
    expect(handleProblem("kiran.")).toMatch(/dot/);
    expect(handleProblem("ki..ran")).toMatch(/two dots/);
    expect(handleProblem("wwwkiran")).toMatch(/www/);
  });
  it("blocks reserved and look-alike official names", () => {
    expect(handleProblem("neuratalk")).toMatch(/reserved/);
    expect(handleProblem("Support")).toMatch(/reserved/);
    expect(handleProblem("admin_1")).toMatch(/reserved/);
    expect(handleProblem("neura.talk")).toMatch(/reserved/);
    expect(handleProblem("kiran_support")).toBeNull();
  });
});

describe("brand names in usernames", () => {
  it("refuses anything that passes for NeuraTalk staff", async () => {
    const { handleProblem } = await import("../../server/modules/chat/handle-rules");
    for (const h of ["neuratalk_support", "official.neuratalk", "neura.talk", "mindwhile_team", "neuratalk1"]) {
      expect(handleProblem(h)).toMatch(/reserved/);
    }
    expect(handleProblem("neural_kiran")).toBeNull();
  });
});
