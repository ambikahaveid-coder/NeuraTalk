import { describe, expect, it } from "vitest";
import { initialsOf } from "./initials";

describe("initialsOf", () => {
  it("skips words in brackets", () => {
    expect(initialsOf("Amit (Hindi)")).toBe("A");
    expect(initialsOf("Dr. Sarah (English)")).toBe("DS");
  });
  it("uses two words", () => {
    expect(initialsOf("Ravi Kumar")).toBe("RK");
    expect(initialsOf("  lakshmi   devi sharma ")).toBe("LD");
  });
  it("works for Indian scripts", () => {
    expect(initialsOf("अमित कुमार")).toBe("अकु"); // vowel sign stays with its letter
    expect(initialsOf("రవి")).toBe("ర");
  });
  it("uses a digit for phone-only names and falls back when empty", () => {
    expect(initialsOf("+91 98765 43210")).toBe("9");
    expect(initialsOf("", "G")).toBe("G");
    expect(initialsOf(null)).toBe("?");
  });
});
