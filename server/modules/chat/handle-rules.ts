/**
 * @usernames (like WhatsApp usernames): an optional public name people can use to
 * find you and start a chat without knowing your phone number.
 * Rules: 3–30 characters, a–z 0–9 . _ only, at least one letter, no dot at the
 * start or end, no "..", not starting with "www", not a reserved name.
 */
export const RESERVED_HANDLES = new Set([
  "neuratalk", "neura", "mindwhile", "admin", "administrator", "support", "help", "helpdesk", "official",
  "system", "root", "api", "security", "safety", "grievance", "grievances", "team", "staff", "moderator",
  "verify", "verified", "billing", "payments", "pay", "upi", "bank", "police", "govt", "government", "null", "undefined",
]);

/** Names that would pass for NeuraTalk staff wherever they appear in a username. */
export const BRAND_WORDS = ["neuratalk", "mindwhile"];

/** "@Kiran.K " → "kiran.k" (no other changes; validate separately). */
export function normalizeHandle(raw: string): string {
  return String(raw ?? "").trim().replace(/^@+/, "").toLowerCase();
}

/** Why this handle can't be used, or null if it's fine. */
export function handleProblem(raw: string): string | null {
  const h = normalizeHandle(raw);
  if (h.length < 3) return "Use at least 3 characters.";
  if (h.length > 30) return "Use at most 30 characters.";
  if (!/^[a-z0-9._]+$/.test(h)) return "Use only letters, numbers, dots (.) and underscores (_).";
  if (!/[a-z]/.test(h)) return "Add at least one letter.";
  if (h.startsWith(".") || h.endsWith(".")) return "A username can't start or end with a dot.";
  if (h.includes("..")) return "Don't use two dots in a row.";
  if (h.startsWith("www")) return "A username can't start with www.";
  const bare = h.replace(/[._\d]/g, "");
  if (RESERVED_HANDLES.has(h) || RESERVED_HANDLES.has(bare)) return "That username is reserved.";
  // Nobody may look like NeuraTalk itself ("neuratalk_support", "official.neuratalk").
  if (BRAND_WORDS.some((w) => bare.includes(w))) return "That username is reserved.";
  return null;
}
