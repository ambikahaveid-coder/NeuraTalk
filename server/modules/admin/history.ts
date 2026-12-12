/**
 * "Who did what, when" for the super admin: one timeline per company and per user,
 * built from the columns the app already saves (approved_by, suspended_by, decided_by,
 * reviewed_by, lifted_by …) plus the audit log. Read-only.
 */
import type { Express, Request, Response } from "express";
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth, requireRole } from "../../role-middleware";
import { isBrowserAgent } from "../../device-label";
import { logger } from "../../observability";

import { auditTitle, sortAndTrim, type HistoryEvent } from "./history-rules";

type Row = Record<string, unknown>;

const rows = (r: unknown) => ((r as { rows?: Row[] }).rows ?? []) as Row[];
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const num = (v: unknown) => (v == null ? null : Number(v));
const str = (v: unknown) => (v == null || v === "" ? null : String(v));

/** A source that may not exist in every database (tables created by ensure-functions). */
async function safe(query: SQL, label: string): Promise<Row[]> {
  try { return rows(await db.execute(query)); } catch (error) {
    logger.debug("History", `${label} skipped: ${String(error)}`);
    return [];
  }
}

/** A short "why" from an audit row's new value, if it has one. */
function reasonOf(v: unknown): string | null {
  const o = (typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v) as Record<string, unknown> | null;
  const r = o && (o.reason ?? o.note ?? o.decisionNote);
  return typeof r === "string" && r.trim() ? r.trim().slice(0, 300) : null;
}

function push(out: HistoryEvent[], at: unknown, kind: string, title: string, byId: unknown, detail?: unknown) {
  const when = iso(at);
  if (when) out.push({ at: when, kind, title, byId: num(byId), detail: str(detail) });
}

async function nameUsers(events: HistoryEvent[]): Promise<HistoryEvent[]> {
  const ids = Array.from(new Set(events.map((e) => e.byId).filter((x): x is number => !!x)));
  if (!ids.length) return events;
  const people = await safe(sql`SELECT id, coalesce(nullif(display_name, ''), username) AS name, role FROM users WHERE id = ANY(${`{${ids.join(",")}}`}::int[])`, "names");
  const map = new Map(people.map((p) => [Number(p.id), `${p.name}${p.role === "super_admin" ? " (NeuraTalk)" : ""}`]));
  return events.map((e) => ({ ...e, by: e.byId ? map.get(e.byId) ?? `User ${e.byId}` : null }));
}

export async function companyHistory(orgId: number): Promise<{ company: Row | null; events: HistoryEvent[] }> {
  const [org] = await safe(sql`SELECT * FROM organizations WHERE id = ${orgId}`, "organization");
  if (!org) return { company: null, events: [] };
  const ev: HistoryEvent[] = [];
  push(ev, org.created_at, "account", "Company signed up", null);
  push(ev, org.approved_at, "account", "Company approved", org.approved_by);
  push(ev, org.rejected_at, "account", "Company rejected", org.rejected_by, org.rejection_reason);
  push(ev, org.verified_at, "verification", "Blue tick given", org.verified_by);
  push(ev, org.suspended_at, "account", "Company suspended", org.suspended_by, org.suspension_reason);
  push(ev, org.reactivated_at, "account", "Company reactivated", org.reactivated_by);
  push(ev, org.deactivated_at, "account", "Company deactivated", org.deactivated_by, org.deactivation_reason);

  for (const r of await safe(sql`SELECT * FROM business_verification_requests WHERE business_id = ${orgId} ORDER BY id DESC LIMIT 20`, "verification")) {
    push(ev, r.submitted_at, "verification", "Blue tick requested", r.submitted_by, r.brand_name);
    if (r.reviewed_at) push(ev, r.reviewed_at, "verification", `Blue tick request ${r.status}`, r.reviewed_by, r.decision_reason);
  }
  for (const r of await safe(sql`SELECT * FROM business_name_reviews WHERE business_id = ${orgId} ORDER BY id DESC LIMIT 20`, "names")) {
    push(ev, r.submitted_at, "name", `Name change asked: "${r.old_name}" → "${r.new_name}"`, r.submitted_by);
    if (r.decided_at) push(ev, r.decided_at, "name", `Name change ${r.status}`, r.decided_by, r.reason);
  }
  for (const r of await safe(sql`SELECT * FROM business_policy_actions WHERE business_id = ${orgId} ORDER BY id DESC LIMIT 50`, "policy")) {
    push(ev, r.created_at, "enforcement", `Account ${String(r.action).replace(/_/g, " ")}`, r.created_by, r.reason);
    if (r.overturned_at) push(ev, r.overturned_at, "enforcement", `Decision overturned (${String(r.action).replace(/_/g, " ")})`, r.overturned_by);
  }
  for (const r of await safe(sql`SELECT * FROM business_appeals WHERE business_id = ${orgId} ORDER BY id DESC LIMIT 30`, "appeals")) {
    push(ev, r.created_at, "appeal", `Review asked (${String(r.kind).replace(/_/g, " ")})`, r.created_by, r.message);
    if (r.decided_at) push(ev, r.decided_at, "appeal", `Review ${r.status}`, r.decided_by, r.decision_note);
  }
  for (const r of await safe(sql`
    SELECT t.name, v.version_number AS version, v.language, v.status, v.submitted_by, v.submitted_at, v.decided_by, v.decided_at, v.rejection_reason, v.archived_by, v.archived_at
    FROM template_versions v JOIN templates t ON t.id = v.template_id WHERE t.business_id = ${orgId} ORDER BY v.id DESC LIMIT 60`, "template versions")) {
    const label = `Template "${r.name}"${r.version ? ` v${r.version}` : ""}${r.language ? ` (${r.language})` : ""}`;
    push(ev, r.submitted_at, "template", `${label} sent for review`, r.submitted_by);
    if (r.decided_at) push(ev, r.decided_at, "template", `${label} ${r.status === "rejected" ? "rejected" : "approved"}`, r.decided_by, r.rejection_reason);
    if (r.archived_at) push(ev, r.archived_at, "template", `${label} archived`, r.archived_by);
  }
  for (const r of await safe(sql`SELECT name, deleted_at, deleted_by FROM templates WHERE business_id = ${orgId} AND deleted_at IS NOT NULL LIMIT 30`, "templates deleted")) {
    push(ev, r.deleted_at, "template", `Template "${r.name}" deleted`, r.deleted_by);
  }
  for (const r of await safe(sql`
    SELECT action, entity_type, user_id, created_at, new_value FROM audit_logs
    WHERE organization_id = ${orgId} OR (entity_type IN ('organization', 'company') AND entity_id = ${orgId})
    ORDER BY id DESC LIMIT 100`, "audit")) {
    push(ev, r.created_at, "log", auditTitle(String(r.action), String(r.entity_type ?? "")), r.user_id, reasonOf(r.new_value));
  }
  const company = { id: org.id, name: org.name, status: org.status, dataRetentionDays: org.data_retention_days, supportedLanguages: org.supported_languages };
  return { company, events: await nameUsers(sortAndTrim(ev)) };
}

export async function userHistory(userId: number) {
  const [u] = await safe(sql`SELECT id, username, display_name, phone, role, is_active, created_at, last_login_at, organization_id FROM users WHERE id = ${userId}`, "user");
  if (!u) return null;
  const ev: HistoryEvent[] = [];
  push(ev, u.created_at, "account", "Joined", null);
  push(ev, u.last_login_at, "session", "Last sign-in", null);
  for (const r of await safe(sql`SELECT * FROM user_suspensions WHERE user_id = ${userId} ORDER BY id DESC LIMIT 30`, "suspensions")) {
    push(ev, r.starts_at ?? r.created_at, "suspension", `Suspended${r.expires_at ? ` until ${new Date(r.expires_at as string).toLocaleDateString("en-IN")}` : ""}`, r.suspended_by, r.reason);
    if (r.lifted_at) push(ev, r.lifted_at, "suspension", "Suspension lifted", r.lifted_by);
  }
  for (const r of await safe(sql`
    SELECT action, entity_type, user_id, created_at, new_value FROM audit_logs
    WHERE (entity_type IN ('user', 'users', 'user_sessions', 'user_role') AND entity_id = ${userId}) OR (user_id = ${userId} AND action IN ('login', 'logout', 'force_logout'))
    ORDER BY id DESC LIMIT 100`, "audit")) {
    push(ev, r.created_at, "log", auditTitle(String(r.action), String(r.entity_type ?? "")), r.user_id, reasonOf(r.new_value));
  }
  const sessions = await safe(sql`SELECT user_agent, created_at, last_activity_at FROM user_sessions WHERE user_id = ${userId} AND expires_at > now()`, "sessions");
  const [sim] = await safe(sql`SELECT status, last_check_at, last_ok_at FROM sim_bindings WHERE user_id = ${userId}`, "sim");
  return {
    user: { id: u.id, name: u.display_name || u.username, phone: u.phone ? `••••${String(u.phone).slice(-4)}` : null, role: u.role, isActive: u.is_active, organizationId: u.organization_id },
    signedIn: { phones: sessions.filter((s) => !isBrowserAgent(s.user_agent as string)).length, browsers: sessions.filter((s) => isBrowserAgent(s.user_agent as string)).length },
    sim: sim ? { status: sim.status, lastCheckAt: iso(sim.last_check_at), lastOkAt: iso(sim.last_ok_at) } : null,
    events: await nameUsers(sortAndTrim(ev)),
  };
}

export function registerAdminHistoryRoutes(app: Express): void {
  const admin = [requireAuth, requireRole("super_admin")];
  app.get("/api/admin/history/company/:orgId", ...admin, async (req: Request, res: Response) => {
    const orgId = Number(req.params.orgId);
    if (!Number.isSafeInteger(orgId) || orgId <= 0) return res.status(400).json({ success: false, error: "Invalid company" });
    const h = await companyHistory(orgId);
    if (!h.company) return res.status(404).json({ success: false, error: "Company not found" });
    res.json({ success: true, ...h });
  });
  app.get("/api/admin/history/user/:userId", ...admin, async (req: Request, res: Response) => {
    const userId = Number(req.params.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ success: false, error: "Invalid user" });
    const h = await userHistory(userId);
    if (!h) return res.status(404).json({ success: false, error: "User not found" });
    res.json({ success: true, ...h });
  });
}
