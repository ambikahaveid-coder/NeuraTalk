/** Pure passkey settings (no database), so unit tests can check them. */

export const PASSKEY_CHALLENGE_MINUTES = 5;
export const MAX_PASSKEYS_PER_USER = 10;

/** "AB:CD:…" (Play app-signing SHA-256) → the origin Android sends for that app. */
export function androidOriginFromFingerprint(fingerprint: string): string | null {
  const hex = String(fingerprint ?? "").trim().replace(/:/g, "");
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return `android:apk-key-hash:${Buffer.from(hex, "hex").toString("base64url")}`;
}

/**
 * Where passkeys may be made and used.
 * - PASSKEY_RP_ID (default neuratalk.in), PASSKEY_ORIGINS (comma list; default
 *   https://neuratalk.in + https://www.neuratalk.in).
 * - Android apps: one origin per ANDROID_APP_SHA256 fingerprint.
 */
export function passkeyConfig(env: Record<string, string | undefined>) {
  const rpID = (env.PASSKEY_RP_ID || "neuratalk.in").trim();
  const web = (env.PASSKEY_ORIGINS || `https://${rpID},https://www.${rpID}`)
    .split(",").map((s) => s.trim()).filter(Boolean);
  const android = String(env.ANDROID_APP_SHA256 ?? "").split(",")
    .map((s) => androidOriginFromFingerprint(s)).filter((s): s is string => !!s);
  return { rpID, rpName: "NeuraTalk", origins: Array.from(new Set([...web, ...android])) };
}

/** "Chrome on Windows" style default name for a new passkey. */
export function defaultPasskeyName(deviceLabel: string, count: number): string {
  const base = deviceLabel && deviceLabel !== "Unknown device" ? deviceLabel : "Passkey";
  return count > 0 ? `${base} (${count + 1})` : base;
}
