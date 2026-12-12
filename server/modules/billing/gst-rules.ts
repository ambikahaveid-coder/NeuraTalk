/**
 * Pure GST helpers (no database), so they can be unit tested.
 *
 * Rules followed (CGST Rules 2017, rule 46):
 *  - invoice number: max 16 characters, only letters, digits, "-" and "/",
 *    unique for the financial year (April to March);
 *  - same state → CGST + SGST (half each); different state → IGST;
 *  - a supplier without a GSTIN can't charge GST and issues a "Bill of Supply".
 */

export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
  "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
};

export const stateLabel = (code: string | null | undefined) =>
  code && GST_STATES[code] ? `${GST_STATES[code]} (${code})` : null;

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Checks the format AND the last check digit of a GSTIN. */
export function gstinProblem(raw: string): string | null {
  const g = raw.trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return "A GSTIN has 15 characters, like 36ABCDE1234F1Z5.";
  if (!GST_STATES[g.slice(0, 2)]) return "The first two digits of the GSTIN aren't a valid state code.";
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  const check = GSTIN_CHARS[(36 - (sum % 36)) % 36];
  if (check !== g[14]) return "This GSTIN has a typing mistake (the last character doesn't match).";
  return null;
}

/** "2627" for 1 Apr 2026 – 31 Mar 2027 (India time). */
export function financialYear(d: Date = new Date()): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const y = ist.getUTCFullYear(), startYear = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${String(startYear % 100).padStart(2, "0")}${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** Prefix: 1–4 letters/digits. Number: PREFIX/2627/00001 (max 16 characters, room for 999,999 a year). */
export function invoicePrefixProblem(prefix: string): string | null {
  return /^[A-Z0-9]{1,4}$/.test(prefix) ? null : "Invoice prefix: 1 to 4 capital letters or digits (like NT).";
}

export function formatInvoiceNumber(prefix: string, fy: string, counter: number): string {
  const room = 16 - prefix.length - fy.length - 2;
  const n = String(counter).padStart(Math.min(5, room), "0");
  const out = `${prefix}/${fy}/${n}`;
  if (out.length > 16) throw new Error("Invoice number would be longer than 16 characters");
  return out;
}

/**
 * Split a price the customer already paid (GST included) into taxable value
 * and tax. The parts always add back to exactly what was paid.
 */
export function splitInclusive(totalPaise: number, ratePercent: number, interState: boolean) {
  const taxable = ratePercent > 0 ? Math.round((totalPaise * 100) / (100 + ratePercent)) : totalPaise;
  const tax = totalPaise - taxable;
  if (interState) return { taxable, cgst: 0, sgst: 0, igst: tax, tax };
  const cgst = Math.floor(tax / 2);
  return { taxable, cgst, sgst: tax - cgst, igst: 0, tax };
}

export const escapeHtml = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
