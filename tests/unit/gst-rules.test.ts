import { describe, expect, it } from "vitest";
import { escapeHtml, financialYear, formatInvoiceNumber, gstinProblem, invoicePrefixProblem, splitInclusive } from "../../server/modules/billing/gst-rules";

describe("GSTIN check", () => {
  it("accepts real-format GSTINs with the right check digit", () => {
    expect(gstinProblem("27AAPFU0939F1ZV")).toBeNull(); // published example
    expect(gstinProblem("29aagcb7383j1z4")).toBeNull(); // lower case is fine
  });
  it("rejects a wrong check digit, bad format and unknown state", () => {
    expect(gstinProblem("27AAPFU0939F1ZW")).toMatch(/typing mistake/);
    expect(gstinProblem("27AAPFU0939F1Z")).toMatch(/15 characters/);
    expect(gstinProblem("99AAPFU0939F1ZV")).toMatch(/state code/);
  });
});

describe("invoice numbers", () => {
  it("financial year runs April to March in India time", () => {
    expect(financialYear(new Date("2026-04-01T00:00:00+05:30"))).toBe("2627");
    expect(financialYear(new Date("2027-03-31T23:59:00+05:30"))).toBe("2627");
    expect(financialYear(new Date("2026-03-31T20:00:00Z"))).toBe("2627"); // 1 Apr 01:30 IST
    expect(financialYear(new Date("2026-12-11T10:00:00Z"))).toBe("2627");
  });
  it("is at most 16 characters", () => {
    expect(formatInvoiceNumber("NT", "2627", 1)).toBe("NT/2627/00001");
    expect(formatInvoiceNumber("ABCD", "2627", 42)).toBe("ABCD/2627/00042");
    expect(formatInvoiceNumber("ABCD", "2627", 999_999)).toBe("ABCD/2627/999999");
    expect(() => formatInvoiceNumber("ABCD", "2627", 1_000_000)).toThrow();
  });
  it("prefix rules", () => {
    expect(invoicePrefixProblem("NT")).toBeNull();
    expect(invoicePrefixProblem("NT-INV")).not.toBeNull();
    expect(invoicePrefixProblem("ABCDE")).not.toBeNull();
  });
});

describe("GST split of a price that already includes GST", () => {
  it("parts add back to exactly what was paid", () => {
    for (const total of [100, 99_999, 118_000, 50_001, 1]) {
      for (const inter of [true, false]) {
        const s = splitInclusive(total, 18, inter);
        expect(s.taxable + s.cgst + s.sgst + s.igst).toBe(total);
        expect(s.tax).toBe(s.cgst + s.sgst + s.igst);
      }
    }
  });
  it("₹1,180 at 18% = ₹1,000 + ₹180; same state splits in half", () => {
    expect(splitInclusive(118_000, 18, false)).toEqual({ taxable: 100_000, cgst: 9_000, sgst: 9_000, igst: 0, tax: 18_000 });
    expect(splitInclusive(118_000, 18, true)).toEqual({ taxable: 100_000, cgst: 0, sgst: 0, igst: 18_000, tax: 18_000 });
  });
  it("no GST at 0%", () => {
    expect(splitInclusive(50_000, 0, false)).toEqual({ taxable: 50_000, cgst: 0, sgst: 0, igst: 0, tax: 0 });
  });
});

it("escapes HTML", () => {
  expect(escapeHtml(`<script>"x"&'y'</script>`)).toBe("&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;");
});
