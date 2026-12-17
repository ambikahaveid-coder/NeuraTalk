/**
 * Avatar initials from a display name, in any script.
 *
 * Words in brackets ("Amit (Hindi)") and symbols are ignored, so a name never
 * turns into "A(". Each initial is the first letter of a word together with any
 * marks that belong to it, so Indian scripts keep their vowel signs.
 */
// Built with RegExp() because the project's TypeScript target rejects the /u literal flag.
const NOT_WORD = new RegExp("[^\\p{L}\\p{M}\\p{N}\\s]", "gu");
const HAS_LETTER = new RegExp("\\p{L}", "u");
const LETTER_WITH_MARKS = new RegExp("\\p{L}\\p{M}*", "u");

export function initialsOf(name: string | null | undefined, fallback = "?"): string {
  const clean = (name ?? "")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(NOT_WORD, " ")
    .trim();
  const words = clean.split(/\s+/).filter((w) => HAS_LETTER.test(w));
  const firstLetter = (w: string) => (w.match(LETTER_WITH_MARKS)?.[0] ?? "").toUpperCase();
  const out = words.slice(0, 2).map(firstLetter).join("");
  if (out) return out;
  // A name that is only a phone number: show its first digit after the country code.
  const digits = clean.replace(/\s+/g, "");
  return digits ? digits.replace(/^91(?=\d{10}$)/, "").charAt(0) : fallback;
}
