/**
 * NeuraTalk policy enforcement on a business, the way WhatsApp enforces its
 * Business Messaging Policy:
 *
 *   warning → can't start conversations for 1 day → 3 days → 7 days → 30 days
 *           → account locked (no messages at all) → account disabled
 *
 * - "restricted": no campaigns, broadcasts or templates (business-initiated);
 *   replies to customers who write first, order updates and codes still go.
 *   A timed restriction ends by itself at `expires_at` (auto-lift).
 * - "locked": no outgoing business messages at all until NeuraTalk lifts it.
 * - "disabled": the same, permanently, unless an appeal is approved.
 * - "lifted": ends whatever restriction / lock / disable is active.
 *
 * Each action counts as a strike for 365 days (WhatsApp keeps violations on
 * record for a year) unless it is overturned on appeal. The super admin
 * sees the suggested next step from the strike count.
 * Table `business_policy_actions` is created at startup (additive).
 */
import { db } from "../../db";
import { sql } from "drizzle-orm";

export type PolicyActionType = "warning" | "restricted" | "locked" | "disabled" | "lifted";
export type EnforcementLevel = "none" | "restricted" | "locked" | "disabled";

export const RESTRICTION_DAYS = [1, 3, 7, 30] as const;
export const STRIKE_WINDOW_DAYS = 365;

export interface PolicyAction {
  id: number;
  action: PolicyActionType;
  reason: string;
  reportId: number | null;
  createdAt: string;
  /** A timed restriction ends by itself at this time. */
  expiresAt: string | null;
  /** Set when NeuraTalk overturned this action on appeal. */
  overturnedAt: string | null;
}

export interface EnforcementState {
  level: EnforcementLevel;
  action: PolicyAction | null;
  /** When a timed restriction ends by itself. */
  until: string | null;
}

export async function ensurePolicyTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_policy_actions" (
      "id" serial PRIMARY KEY,
      "business_id" integer NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "action" text NOT NULL,
      "reason" text NOT NULL,
      "report_id" integer,
      "created_by" integer,
      "created_at" timestamp DEFAULT now()
    )`);
  await db.execute(sql`ALTER TABLE "business_policy_actions" ADD COLUMN IF NOT EXISTS "expires_at" timestamp`);
  await db.execute(sql`ALTER TABLE "business_policy_actions" ADD COLUMN IF NOT EXISTS "overturned_at" timestamp`);
  await db.execute(sql`ALTER TABLE "business_policy_actions" ADD COLUMN IF NOT EXISTS "overturned_by" integer`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_policy_actions_business_idx" ON "business_policy_actions" ("business_id", "created_at")`);
}

function rows(result: unknown): Record<string, unknown>[] {
  return ((result as { rows?: Record<string, unknown>[] }).rows ?? (result as Record<string, unknown>[])) || [];
}

const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

function toAction(r: Record<string, unknown>): PolicyAction {
  return {
    id: Number(r.id),
    action: r.action as PolicyActionType,
    reason: String(r.reason),
    reportId: r.report_id == null ? null : Number(r.report_id),
    createdAt: iso(r.created_at)!,
    expiresAt: iso(r.expires_at),
    overturnedAt: iso(r.overturned_at),
  };
}

export async function listPolicyActions(businessId: number, limit = 20): Promise<PolicyAction[]> {
  try {
    const result = await db.execute(sql`
      SELECT id, action, reason, report_id, created_at, expires_at, overturned_at FROM business_policy_actions
      WHERE business_id = ${businessId} ORDER BY created_at DESC, id DESC LIMIT ${limit}`);
    return rows(result).map(toAction);
  } catch {
    return [];
  }
}

export async function getPolicyAction(businessId: number, actionId: number): Promise<PolicyAction | null> {
  const [r] = rows(await db.execute(sql`
    SELECT id, action, reason, report_id, created_at, expires_at, overturned_at FROM business_policy_actions
    WHERE business_id = ${businessId} AND id = ${actionId}`));
  return r ? toAction(r) : null;
}

/** What is in force now, from newest to oldest; overturned actions don't count; timed restrictions end by themselves. */
export function enforcementOf(actions: PolicyAction[], now = Date.now()): EnforcementState {
  const latest = actions.find((a) => !a.overturnedAt && a.action !== "warning");
  if (!latest || latest.action === "lifted") return { level: "none", action: null, until: null };
  if (latest.action === "restricted" && latest.expiresAt && Date.parse(latest.expiresAt) <= now) return { level: "none", action: null, until: null };
  return { level: latest.action as Exclude<EnforcementLevel, "none">, action: latest, until: latest.action === "restricted" ? latest.expiresAt : null };
}

/** Kept for callers that only care about "is something in force". */
export function isRestricted(actions: PolicyAction[]): PolicyAction | null {
  return enforcementOf(actions).action;
}

export async function getEnforcement(businessId: number): Promise<EnforcementState> {
  return enforcementOf(await listPolicyActions(businessId, 50));
}

/** Strikes in the last year (warnings, restrictions, locks, disables), not counting overturned ones. */
export function strikesOf(actions: PolicyAction[], now = Date.now()): number {
  const since = now - STRIKE_WINDOW_DAYS * 86_400_000;
  return actions.filter((a) => a.action !== "lifted" && !a.overturnedAt && Date.parse(a.createdAt) >= since).length;
}

export interface LadderStep { action: Exclude<PolicyActionType, "lifted">; days: number | null; label: string }

/** The next step of the ladder for a business with `strikes` active strikes. */
export function nextLadderStep(strikes: number): LadderStep {
  if (strikes <= 0) return { action: "warning", days: null, label: "Warning" };
  const i = strikes - 1;
  if (i < RESTRICTION_DAYS.length) {
    const d = RESTRICTION_DAYS[i];
    return { action: "restricted", days: d, label: `Can't start conversations for ${d} day${d === 1 ? "" : "s"}` };
  }
  if (i === RESTRICTION_DAYS.length) return { action: "locked", days: null, label: "Lock the account" };
  return { action: "disabled", days: null, label: "Disable the account" };
}

export async function addPolicyAction(
  businessId: number, action: PolicyActionType, reason: string, adminUserId: number,
  reportId?: number | null, days?: number | null,
): Promise<PolicyAction> {
  await ensurePolicyTable();
  const expiresAt = action === "restricted" && days ? new Date(Date.now() + days * 86_400_000) : null;
  const [row] = rows(await db.execute(sql`
    INSERT INTO business_policy_actions (business_id, action, reason, report_id, created_by, expires_at)
    VALUES (${businessId}, ${action}, ${reason}, ${reportId ?? null}, ${adminUserId}, ${expiresAt})
    RETURNING id, action, reason, report_id, created_at, expires_at, overturned_at`));
  return toAction(row);
}

/** An appeal was approved: the action no longer counts and stops being in force. */
export async function overturnPolicyAction(businessId: number, actionId: number, adminUserId: number): Promise<void> {
  await db.execute(sql`
    UPDATE business_policy_actions SET overturned_at = now(), overturned_by = ${adminUserId}
    WHERE business_id = ${businessId} AND id = ${actionId} AND overturned_at IS NULL`);
}

/** Thrown before a locked or disabled business sends anything (mapped like TemplateSendError). */
export class BusinessEnforcementError extends Error {
  readonly status = 403;
  constructor(readonly code: "ACCOUNT_LOCKED" | "ACCOUNT_DISABLED", reason: string) {
    super(code === "ACCOUNT_DISABLED"
      ? `NeuraTalk disabled this business account: ${reason} You can ask for a review in Account health.`
      : `NeuraTalk locked this business account: ${reason} You can ask for a review in Account health.`);
    this.name = "TemplateSendError";
  }
}

/** Every outgoing business message (replies, templates, campaigns, groups) checks this. */
export async function assertBusinessMaySend(businessId: number): Promise<void> {
  const state = await getEnforcement(businessId);
  if (state.level === "locked") throw new BusinessEnforcementError("ACCOUNT_LOCKED", state.action!.reason);
  if (state.level === "disabled") throw new BusinessEnforcementError("ACCOUNT_DISABLED", state.action!.reason);
}

/** For route handlers: the HTTP answer when a send failed because the account is locked or disabled. */
export function enforcementErrorBody(error: unknown): { code: string; error: string } | null {
  const e = error as { code?: string; message?: string } | null;
  return e && (e.code === "ACCOUNT_LOCKED" || e.code === "ACCOUNT_DISABLED") ? { code: e.code, error: e.message ?? "Account locked" } : null;
}
