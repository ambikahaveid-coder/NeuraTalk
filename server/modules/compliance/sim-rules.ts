/**
 * SIM binding rules (pure, unit tested). DoT Telecommunication Cyber Security
 * directions to app-based communication services: the app must keep working
 * only while the SIM of the registered number is in the phone, checked at
 * least every 24 hours; existing users get graded steps instead of a cut-off.
 *
 * What an Android app can honestly see: whether a SIM is ready, its operator
 * (MCC+MNC) and country without any permission; with "Phone" permission, each
 * SIM's subscription and, on many phones, its number. iPhones expose nothing,
 * so iOS is "unsupported" and the super admin decides whether to allow it.
 */

export type SimMode = "off" | "monitor" | "notify" | "enforce";
export type SimStatus = "ok" | "no_sim" | "number_mismatch" | "sim_changed" | "unsupported" | "not_checked" | "stale";

export interface SimPolicy {
  mode: SimMode;
  checkHours: number;
  graceHours: number;
  /** Accounts created on or before this moment are "existing" (graded steps, never cut off by enforce). */
  grandfatherCutoff: string;
  /** After this date existing accounts are enforced too (null = not yet decided). */
  grandfatherUntil: string | null;
  allowIos: boolean;
  /** Browser / linked-device logins: logged out after this many hours (0 = only on risk). */
  linkedMaxHours: number;
  maxLinkedDevices: number;
}

export const DEFAULT_SIM_POLICY: SimPolicy = {
  mode: "notify",
  checkHours: 24,
  graceHours: 6,
  grandfatherCutoff: "2026-12-31T18:29:59.999Z", // 31 Dec 2026 23:59:59 IST
  grandfatherUntil: null,
  allowIos: true,
  linkedMaxHours: 0,
  maxLinkedDevices: 4,
};

export function normalizePolicy(p: Partial<SimPolicy> | null | undefined): SimPolicy {
  const d = DEFAULT_SIM_POLICY;
  const num = (v: unknown, def: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : def;
  };
  const date = (v: unknown, def: string | null) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : def);
  return {
    mode: (["off", "monitor", "notify", "enforce"] as const).includes(p?.mode as SimMode) ? (p!.mode as SimMode) : d.mode,
    checkHours: num(p?.checkHours, d.checkHours, 1, 24), // the directions say at least every 24 hours
    graceHours: num(p?.graceHours, d.graceHours, 0, 48),
    grandfatherCutoff: date(p?.grandfatherCutoff, d.grandfatherCutoff)!,
    grandfatherUntil: date(p?.grandfatherUntil, null),
    allowIos: typeof p?.allowIos === "boolean" ? p.allowIos : d.allowIos,
    linkedMaxHours: num(p?.linkedMaxHours, d.linkedMaxHours, 0, 24 * 30),
    maxLinkedDevices: num(p?.maxLinkedDevices, d.maxLinkedDevices, 1, 10),
  };
}

export interface SimReport {
  platform: "android" | "ios" | "web" | string;
  simReady: boolean;
  /** Operators of the SIMs in the phone, e.g. ["40445", "405857"]. */
  operators: string[];
  /** Last 10 digits of numbers the phone could read (often empty). */
  numbers: string[];
  permission: boolean;
}

export interface Binding { operators: string[]; boundAt: string }

const last10 = (n: string) => n.replace(/\D/g, "").slice(-10);

/** Compare what the phone reports now with the bound SIM and the account's number. */
export function evaluateSim(report: SimReport, accountPhone: string | null, binding: Binding | null): SimStatus {
  if (report.platform === "ios") return "unsupported";
  if (report.platform !== "android") return "unsupported";
  if (!report.simReady) return "no_sim";
  const mine = accountPhone ? last10(accountPhone) : "";
  const readable = report.numbers.map(last10).filter((n) => n.length === 10);
  if (mine && readable.length) return readable.includes(mine) ? "ok" : "number_mismatch";
  // Number not readable: the bound SIM's operator must still be in the phone.
  if (binding && binding.operators.length && report.operators.length) {
    return report.operators.some((o) => binding.operators.includes(o)) ? "ok" : "sim_changed";
  }
  return "ok";
}

export function isGrandfathered(createdAt: Date | string | null, policy: SimPolicy, now = new Date()): boolean {
  if (!createdAt) return true;
  const existing = new Date(createdAt).getTime() <= Date.parse(policy.grandfatherCutoff);
  if (!existing) return false;
  return !policy.grandfatherUntil || now.getTime() < Date.parse(policy.grandfatherUntil);
}

/**
 * What the app should do now, and whether sending / calling is blocked.
 *  - monitor: record only;  notify: show a banner;  enforce: block (except existing accounts in their grace).
 */
export function decide(
  policy: SimPolicy,
  status: SimStatus,
  lastOkAt: Date | string | null,
  createdAt: Date | string | null,
  now = new Date(),
): { effective: SimStatus; action: "none" | "prompt" | "block"; grandfathered: boolean } {
  const grandfathered = isGrandfathered(createdAt, policy, now);
  let effective = status;
  const okWindowMs = (policy.checkHours + policy.graceHours) * 3_600_000;
  if (status === "ok" && lastOkAt && now.getTime() - new Date(lastOkAt).getTime() > okWindowMs) effective = "stale";
  if (status === "ok" && !lastOkAt) effective = "not_checked";
  const fine = effective === "ok" || (effective === "unsupported" && policy.allowIos);
  if (policy.mode === "off" || policy.mode === "monitor" || fine) return { effective, action: "none", grandfathered };
  if (policy.mode === "notify" || grandfathered) return { effective, action: "prompt", grandfathered };
  return { effective, action: "block", grandfathered };
}

export const SIM_MESSAGE: Record<SimStatus, string> = {
  ok: "Your SIM is linked.",
  no_sim: "No SIM found. Put the SIM of your NeuraTalk number in this phone.",
  number_mismatch: "The SIM in this phone isn't your NeuraTalk number. Put that SIM in, or sign in again with this number.",
  sim_changed: "Your SIM changed. Put your NeuraTalk number's SIM back in, or sign in again to link the new one.",
  unsupported: "This phone can't confirm the SIM.",
  not_checked: "Open NeuraTalk on your phone so it can check your SIM.",
  stale: "Open NeuraTalk on your phone (with your SIM in it) so it can check your SIM again.",
};
