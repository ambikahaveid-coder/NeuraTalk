/**
 * Grievances (IT Rules 2021 as amended 2026, DPDP Act 2023).
 *
 * Every report (app, web form, business report) is a grievance with a
 * complaint number (GRV-2612-000123), acknowledged at once, and a deadline:
 * 7 days to resolve; 2 hours to remove intimate images / deepfakes / child
 * abuse; 36 hours for impersonation; 3 hours for a court / government order.
 * The super admin sees what is overdue or due soon; every 10 minutes the
 * server flags anything past its deadline (log alarm + push to super admins).
 * The person who complained can check status with the number.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { AUDIT_ACTION, platformSettings } from "@shared/schema";
import { requireAuth, requireRole } from "../../role-middleware";
import { createAuditLog } from "../../audit";
import { logger } from "../../observability";
import { clampPolicy, dueAt, LEGAL_MAX, SLA_LABEL, slaClassFor, ticketRef, type GrievancePolicy, type SlaClass } from "./grievance-rules";

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const POLICY_KEY = "grievance_policy";

export async function ensureGrievanceColumns(): Promise<void> {
  for (const col of [
    `"ticket_ref" text`, `"sla_class" text`, `"acknowledged_at" timestamp`, `"due_at" timestamp`,
    `"reporter_email" text`, `"action_taken" text`, `"action_at" timestamp`, `"breach_flagged_at" timestamp`,
    `"order_authority" text`, `"order_reference" text`,
  ]) await db.execute(sql.raw(`ALTER TABLE "abuse_reports" ADD COLUMN IF NOT EXISTS ${col}`));
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "abuse_reports_ticket_ref_uq" ON "abuse_reports" ("ticket_ref") WHERE "ticket_ref" IS NOT NULL`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "abuse_reports_open_due_idx" ON "abuse_reports" ("due_at") WHERE "status" IN ('pending', 'reviewing')`);
}

export async function getGrievancePolicy(): Promise<GrievancePolicy> {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, POLICY_KEY));
  let v: unknown = row?.value;
  if (typeof v === "string") try { v = JSON.parse(v); } catch { v = null; }
  return clampPolicy(v as Partial<GrievancePolicy> | null);
}

/** Give a new report its complaint number, clock and acknowledgement. Never throws. */
export async function stampGrievance(reportId: number, category: string, description?: string | null, opts: { reporterEmail?: string | null; slaClass?: SlaClass } = {}) {
  try {
    const now = new Date();
    const cls = opts.slaClass ?? slaClassFor(category, description);
    const due = dueAt(cls, now, await getGrievancePolicy());
    const ref = ticketRef(reportId, now);
    await db.execute(sql`UPDATE abuse_reports SET ticket_ref = ${ref}, sla_class = ${cls}, acknowledged_at = ${now}, due_at = ${due},
      reporter_email = coalesce(${opts.reporterEmail ?? null}, reporter_email) WHERE id = ${reportId}`);
    if (cls !== "standard") logger.warn("Grievance", `URGENT ${cls} complaint ${ref}: act by ${due.toISOString()}`, { reportId, slaClass: cls });
    return { ticketRef: ref, slaClass: cls, dueAt: due, label: SLA_LABEL[cls] };
  } catch (error) {
    logger.error("Grievance", `couldn't stamp report ${reportId}`, error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

/** Every 10 minutes: flag open complaints past their deadline (once each). */
export async function flagOverdueGrievances(): Promise<number> {
  const late = rows<{ id: number; ticket_ref: string; sla_class: string; due_at: Date }>(await db.execute(sql`
    UPDATE abuse_reports SET breach_flagged_at = now()
    WHERE status IN ('pending', 'reviewing') AND due_at IS NOT NULL AND due_at < now() AND breach_flagged_at IS NULL
    RETURNING id, ticket_ref, sla_class, due_at`));
  if (!late.length) return 0;
  for (const g of late) logger.error("Grievance", `GRIEVANCE_SLA_BREACH ${g.ticket_ref} (${g.sla_class}) was due ${new Date(g.due_at).toISOString()}`);
  try {
    const { sendPushNotification } = await import("../../firebase-admin");
    const admins = rows<{ id: number }>(await db.execute(sql`SELECT id FROM users WHERE role = 'super_admin' AND coalesce(is_active, true) LIMIT 20`));
    for (const a of admins) {
      void sendPushNotification(a.id, { title: `${late.length} complaint(s) past the legal deadline`, body: late.slice(0, 3).map((g) => g.ticket_ref).join(", "), data: { type: "grievance_breach" } }).catch(() => undefined);
    }
  } catch { /* push is best effort */ }
  return late.length;
}

export function startGrievanceScheduler(): void {
  setInterval(() => { void flagOverdueGrievances().catch((e) => logger.warn("Grievance", `overdue sweep failed: ${String(e)}`)); }, 10 * 60_000);
}

type Row = {
  id: number; ticket_ref: string | null; sla_class: string | null; category: string; description: string | null; status: string;
  created_at: Date; acknowledged_at: Date | null; due_at: Date | null; resolved_at: Date | null; resolution: string | null;
  action_taken: string | null; action_at: Date | null; reported_entity_type: string | null; reported_entity_id: number | null;
  reported_user_id: number | null; reporter_user_id: number | null; reporter_email: string | null; order_authority: string | null; order_reference: string | null;
  breach_flagged_at: Date | null;
};

const ACTIONS = ["content_removed", "account_suspended", "account_warned", "business_restricted", "no_violation", "referred_to_police"] as const;
const ACTION_LABEL: Record<(typeof ACTIONS)[number], string> = {
  content_removed: "Content removed", account_suspended: "Account suspended", account_warned: "Account warned",
  business_restricted: "Business restricted", no_violation: "No rule was broken", referred_to_police: "Referred to the police",
};

function publicView(r: Row) {
  const open = r.status === "pending" || r.status === "reviewing";
  return {
    ticketRef: r.ticket_ref, type: SLA_LABEL[(r.sla_class as SlaClass) ?? "standard"] ?? "Complaint", status: open ? (r.status === "reviewing" ? "Being reviewed" : "Received") : r.status === "resolved" ? "Resolved" : "Closed",
    receivedAt: r.created_at, acknowledgedAt: r.acknowledged_at, dueBy: r.due_at, resolvedAt: r.resolved_at,
    outcome: r.action_taken ? ACTION_LABEL[r.action_taken as (typeof ACTIONS)[number]] ?? r.action_taken : null,
    reply: open ? null : r.resolution,
    appeal: open ? null : "Not satisfied? Within 30 days you can appeal to the Grievance Appellate Committee (gac.gov.in). For personal data: the Data Protection Board of India.",
  };
}

function adminView(r: Row) {
  const now = Date.now();
  const due = r.due_at ? new Date(r.due_at).getTime() : null;
  const open = r.status === "pending" || r.status === "reviewing";
  return {
    id: r.id, ticketRef: r.ticket_ref, slaClass: r.sla_class ?? "standard", slaLabel: SLA_LABEL[(r.sla_class as SlaClass) ?? "standard"],
    category: r.category, description: r.description, status: r.status, createdAt: r.created_at, dueAt: r.due_at,
    overdue: open && due !== null && due < now, minutesLeft: open && due !== null ? Math.round((due - now) / 60_000) : null,
    actionTaken: r.action_taken, actionAt: r.action_at, resolution: r.resolution, resolvedAt: r.resolved_at,
    reportedEntityType: r.reported_entity_type, reportedEntityId: r.reported_entity_id, reportedUserId: r.reported_user_id,
    reporterUserId: r.reporter_user_id, reporterEmail: r.reporter_email, orderAuthority: r.order_authority, orderReference: r.order_reference,
    metDeadline: !open && due !== null && r.resolved_at ? new Date(r.resolved_at).getTime() <= due : null,
  };
}

export function registerGrievanceRoutes(app: Express): void {
  const admin = [requireAuth, requireRole("super_admin")];

  // The person who complained: status by complaint number (+ email for web reports).
  app.get("/api/grievances/:ref", async (req: Request, res: Response) => {
    const ref = String(req.params.ref).trim().toUpperCase();
    if (!/^GRV-\d{4}-\d{6}$/.test(ref)) return res.status(400).json({ success: false, error: "Complaint numbers look like GRV-2612-000123." });
    const [r] = rows<Row>(await db.execute(sql`SELECT * FROM abuse_reports WHERE ticket_ref = ${ref}`));
    const email = String(req.query.email ?? "").trim().toLowerCase();
    const userId = (req as Request & { user?: { id: number } }).user?.id;
    const mine = r && ((userId && r.reporter_user_id === userId) || (email && r.reporter_email && r.reporter_email.toLowerCase() === email));
    // Same answer for "not found" and "not yours", so numbers can't be probed.
    if (!r || !mine) return res.status(404).json({ success: false, error: "No complaint with that number for this account / email." });
    res.json({ success: true, grievance: publicView(r) });
  });

  app.get("/api/me/grievances", requireAuth, async (req: Request, res: Response) => {
    const list = rows<Row>(await db.execute(sql`SELECT * FROM abuse_reports WHERE reporter_user_id = ${req.user!.id} AND ticket_ref IS NOT NULL ORDER BY id DESC LIMIT 50`));
    res.json({ success: true, grievances: list.map(publicView) });
  });

  // ---------------------------------------------------------------- super admin
  app.get("/api/admin/grievances", ...admin, async (req: Request, res: Response) => {
    const view = String(req.query.view ?? "open");
    const where = view === "all" ? sql`ticket_ref IS NOT NULL`
      : view === "closed" ? sql`ticket_ref IS NOT NULL AND status IN ('resolved', 'dismissed')`
      : sql`ticket_ref IS NOT NULL AND status IN ('pending', 'reviewing')`;
    const list = rows<Row>(await db.execute(sql`SELECT * FROM abuse_reports WHERE ${where} ORDER BY ${view === "open" ? sql`due_at ASC NULLS LAST` : sql`id DESC`} LIMIT 200`));
    const [s] = rows<{ open: number; overdue: number; due_soon: number; urgent_open: number; closed_30d: number; met_30d: number }>(await db.execute(sql`
      SELECT count(*) FILTER (WHERE status IN ('pending','reviewing'))::int AS open,
             count(*) FILTER (WHERE status IN ('pending','reviewing') AND due_at < now())::int AS overdue,
             count(*) FILTER (WHERE status IN ('pending','reviewing') AND due_at >= now() AND due_at < now() + interval '2 hours')::int AS due_soon,
             count(*) FILTER (WHERE status IN ('pending','reviewing') AND sla_class <> 'standard')::int AS urgent_open,
             count(*) FILTER (WHERE status IN ('resolved','dismissed') AND resolved_at > now() - interval '30 days')::int AS closed_30d,
             count(*) FILTER (WHERE status IN ('resolved','dismissed') AND resolved_at > now() - interval '30 days' AND resolved_at <= due_at)::int AS met_30d
      FROM abuse_reports WHERE ticket_ref IS NOT NULL`));
    res.json({ success: true, grievances: list.map(adminView), summary: s, policy: await getGrievancePolicy(), legalMax: LEGAL_MAX });
  });

  app.put("/api/admin/grievances/policy", ...admin, async (req: Request, res: Response) => {
    const p = z.object({
      resolveDays: z.number().int().min(1), urgentHours: z.number().int().min(1), nciiHours: z.number().int().min(1), govOrderHours: z.number().int().min(1),
    }).safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ success: false, error: "Each time must be a whole number, at least 1." });
    const over = (Object.keys(LEGAL_MAX) as Array<keyof GrievancePolicy>).find((k) => p.data[k] > LEGAL_MAX[k]);
    if (over) return res.status(400).json({ success: false, error: `That's longer than the law allows (${over}: max ${LEGAL_MAX[over]}).` });
    await db.execute(sql`INSERT INTO platform_settings (key, value) VALUES (${POLICY_KEY}, ${JSON.stringify(p.data)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.UPDATE as never, entityType: "grievance_policy", entityId: 0, newValue: p.data });
    res.json({ success: true, policy: await getGrievancePolicy() });
  });

  // A court / government order (Section 69A / 79(3)(b) IT Act): logged with its deadline.
  app.post("/api/admin/grievances/orders", ...admin, async (req: Request, res: Response) => {
    const p = z.object({
      authority: z.string().trim().min(3, "Who issued the order?").max(200),
      orderReference: z.string().trim().min(2, "Order number / date").max(200),
      description: z.string().trim().min(10, "What must be removed or blocked?").max(5000),
      targetType: z.enum(["user", "message", "group", "channel", "business", "other"]).default("other"),
      targetId: z.number().int().positive().optional(),
      receivedAt: z.string().datetime().optional(),
    }).safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ success: false, error: p.error.issues[0]?.message ?? "Check the details." });
    const d = p.data;
    const [r] = rows<{ id: number }>(await db.execute(sql`
      INSERT INTO abuse_reports (reported_entity_type, reported_entity_id, category, description, status, order_authority, order_reference, evidence)
      VALUES (${d.targetType}, ${d.targetId ?? null}, 'government_order', ${d.description}, 'reviewing', ${d.authority}, ${d.orderReference}, '[]'::jsonb) RETURNING id`));
    const stamped = await stampGrievance(r.id, "government_order", d.description, { slaClass: "gov_order" });
    // The clock starts when the order was received, not when it was typed in.
    if (d.receivedAt) {
      const due = dueAt("gov_order", new Date(d.receivedAt), await getGrievancePolicy());
      await db.execute(sql`UPDATE abuse_reports SET due_at = ${due}, created_at = ${new Date(d.receivedAt)} WHERE id = ${r.id}`);
      if (stamped) stamped.dueAt = due;
    }
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.CREATE as never, entityType: "government_order", entityId: r.id, newValue: { authority: d.authority, orderReference: d.orderReference } });
    res.status(201).json({ success: true, id: r.id, ...stamped });
  });

  // Record what was done and close it (the person who complained sees the outcome + reply).
  app.post("/api/admin/grievances/:id/decide", ...admin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const p = z.object({
      action: z.enum(ACTIONS),
      reply: z.string().trim().min(10, "Write the reply the person will see (at least 10 characters).").max(2000),
    }).safeParse(req.body ?? {});
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ success: false, error: "Invalid id" });
    if (!p.success) return res.status(400).json({ success: false, error: p.error.issues[0]?.message ?? "Check the details." });
    const status = p.data.action === "no_violation" ? "dismissed" : "resolved";
    const [r] = rows<Row>(await db.execute(sql`
      UPDATE abuse_reports SET status = ${status}, action_taken = ${p.data.action}, action_at = now(), resolution = ${p.data.reply},
        resolved_at = now(), reviewed_by = ${req.user!.id}
      WHERE id = ${id} AND status IN ('pending', 'reviewing') RETURNING *`));
    if (!r) return res.status(409).json({ success: false, error: "Already closed, or not found." });
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.UPDATE as never, entityType: "grievance", entityId: id, newValue: { action: p.data.action, status } });
    if (r.reporter_user_id) {
      void import("../../firebase-admin").then((m) => m.sendPushNotification(r.reporter_user_id!, {
        title: `Your complaint ${r.ticket_ref} is closed`, body: ACTION_LABEL[p.data.action], data: { type: "grievance_update", ticketRef: r.ticket_ref ?? "" },
      })).catch(() => undefined);
    }
    res.json({ success: true, grievance: adminView(r) });
  });
}
