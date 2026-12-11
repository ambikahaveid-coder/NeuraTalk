/**
 * Appeals ("Request review"), the way WhatsApp Business lets a business ask
 * Meta to look again at:
 *   - a rejected message template (WhatsApp Manager → Request review), and
 *   - a policy action: warning, restriction, lock or disable (Business Support
 *     Home → Request review).
 *
 * One appeal per decision. NeuraTalk (super admin) approves or rejects it with
 * a note the business sees:
 *   - approved template  → the template is approved (template.status_update)
 *   - approved action    → the action is overturned: it stops being in force and
 *                          no longer counts as a strike (policy.ts)
 * Table `business_appeals` is created at startup (additive).
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { users } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requireRole, requireSuperAdmin } from "../../role-middleware";
import { logger } from "../../observability";
import { sendPushNotification } from "../../firebase-admin";
import { getPolicyAction, overturnPolicyAction, listPolicyActions, type PolicyAction } from "./policy";

export const APPEAL_WINDOW_DAYS = 90;
const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? (r as T[])) || [];

export type AppealKind = "template" | "policy";

export async function ensureAppealTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_appeals" (
      "id" serial PRIMARY KEY,
      "business_id" integer NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "kind" text NOT NULL,
      "target_id" integer NOT NULL,
      "message" text NOT NULL,
      "status" text NOT NULL DEFAULT 'pending',
      "decision_note" text,
      "created_by" integer,
      "decided_by" integer,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "decided_at" timestamp
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "business_appeals_one_per_decision" ON "business_appeals" ("business_id", "kind", "target_id")`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_appeals_status_idx" ON "business_appeals" ("status", "created_at")`);
}

interface AppealRow {
  id: number; business_id: number; kind: AppealKind; target_id: number; message: string; status: string;
  decision_note: string | null; created_at: string; decided_at: string | null;
}

interface RejectedTemplate { versionId: number; templateId: number; name: string; category: string; language: string; content: string; reason: string | null; decidedAt: string | null }

async function rejectedTemplates(businessId: number, versionIds?: number[]): Promise<RejectedTemplate[]> {
  if (versionIds && versionIds.length === 0) return [];
  const list = rows<{ id: number; template_id: number; name: string; category: string; language: string; content: string; rejection_reason: string | null; decided_at: string | null; status: string }>(await db.execute(sql`
    SELECT v.id, v.template_id, t.name, t.category, v.language, v.content, v.rejection_reason, v.decided_at, v.status
    FROM template_versions v JOIN templates t ON t.id = v.template_id
    WHERE t.business_id = ${businessId}
      ${versionIds ? sql`AND v.id IN (${sql.join(versionIds.map((id) => sql`${id}`), sql`, `)})` : sql`AND v.status = 'rejected'`}
    ORDER BY v.decided_at DESC NULLS LAST LIMIT 200`));
  return list.map((v) => ({
    versionId: v.id, templateId: v.template_id, name: v.name, category: v.category, language: v.language,
    content: v.content, reason: v.rejection_reason, decidedAt: v.decided_at,
  }));
}

function present(a: AppealRow) {
  return {
    id: a.id, kind: a.kind, targetId: a.target_id, message: a.message, status: a.status,
    decisionNote: a.decision_note, createdAt: a.created_at, decidedAt: a.decided_at,
  };
}

/** A policy action the business may still ask NeuraTalk to look at again. */
function actionAppealable(a: PolicyAction, now = Date.now()) {
  return a.action !== "lifted" && !a.overturnedAt && now - Date.parse(a.createdAt) <= APPEAL_WINDOW_DAYS * 86_400_000;
}

/** What the business can appeal, and every appeal it made (for Account health and Templates). */
export async function appealsOverview(businessId: number) {
  const appeals = rows<AppealRow>(await db.execute(sql`SELECT * FROM business_appeals WHERE business_id = ${businessId} ORDER BY created_at DESC LIMIT 200`));
  const used = new Set(appeals.map((a) => `${a.kind}:${a.target_id}`));
  const actions = await listPolicyActions(businessId, 50);
  const templates = await rejectedTemplates(businessId);
  return {
    appeals: appeals.map(present),
    appealable: {
      policy: actions.filter((a) => actionAppealable(a) && !used.has(`policy:${a.id}`)).map((a) => a.id),
      templates: templates.filter((t) => !used.has(`template:${t.versionId}`)).map((t) => t.versionId),
    },
    rejectedTemplates: templates,
  };
}

const createSchema = z.object({
  kind: z.enum(["template", "policy"]),
  targetId: z.number().int().positive(),
  message: z.string().trim().min(20, "Tell NeuraTalk why in at least 20 characters.").max(2000),
});

async function notifyAdmins(businessId: number, title: string, body: string) {
  const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.organizationId, businessId), eq(users.role, "company_admin")));
  for (const a of admins) sendPushNotification(a.id, { title, body, data: { type: "business_notice", businessId: String(businessId) } }).catch(() => {});
}

export function registerAppealRoutes(app: Express): void {
  const owner = [requireAuth, requireCompanyAccess("businessId"), requireRole("company_admin", "super_admin")];
  const bizId = (req: Request) => { const n = Number(req.params.businessId); return Number.isSafeInteger(n) && n > 0 ? n : null; };

  app.get("/api/business/:businessId/appeals", ...owner, async (req: Request, res: Response) => {
    const businessId = bizId(req);
    if (!businessId) return res.status(400).json({ success: false, error: "Invalid business" });
    res.json({ success: true, ...(await appealsOverview(businessId)) });
  });

  app.post("/api/business/:businessId/appeals", ...owner, async (req: Request, res: Response) => {
    const businessId = bizId(req);
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!businessId || !parsed.success) return res.status(400).json({ success: false, error: parsed.success ? "Invalid business" : parsed.error.issues[0]?.message });
    const { kind, targetId, message } = parsed.data;
    if (kind === "policy") {
      const action = await getPolicyAction(businessId, targetId);
      if (!action) return res.status(404).json({ success: false, error: "Notice not found" });
      if (!actionAppealable(action)) {
        return res.status(409).json({ success: false, code: "NOT_APPEALABLE", error: action.overturnedAt ? "This was already overturned." : `Reviews can be asked within ${APPEAL_WINDOW_DAYS} days.` });
      }
    } else {
      const [tpl] = await rejectedTemplates(businessId, [targetId]);
      if (!tpl) return res.status(404).json({ success: false, error: "Template not found" });
      const [v] = rows<{ status: string }>(await db.execute(sql`SELECT status FROM template_versions WHERE id = ${targetId}`));
      if (v?.status !== "rejected") return res.status(409).json({ success: false, code: "NOT_APPEALABLE", error: "Only a rejected template can be reviewed again." });
    }
    const inserted = rows<AppealRow>(await db.execute(sql`
      INSERT INTO business_appeals (business_id, kind, target_id, message, created_by)
      VALUES (${businessId}, ${kind}, ${targetId}, ${message}, ${req.user!.id})
      ON CONFLICT (business_id, kind, target_id) DO NOTHING RETURNING *`));
    if (!inserted[0]) return res.status(409).json({ success: false, code: "ALREADY_APPEALED", error: "You already asked for a review of this. Each decision can be reviewed once." });
    logger.info("Appeals", "Appeal submitted", { businessId, kind, targetId, appealId: inserted[0].id });
    res.status(201).json({ success: true, appeal: present(inserted[0]) });
  });

  // Withdraw a pending appeal (it can't be submitted again).
  app.delete("/api/business/:businessId/appeals/:appealId", ...owner, async (req: Request, res: Response) => {
    const businessId = bizId(req);
    const appealId = Number(req.params.appealId);
    if (!businessId || !Number.isSafeInteger(appealId)) return res.status(400).json({ success: false, error: "Invalid appeal" });
    const done = rows<AppealRow>(await db.execute(sql`
      UPDATE business_appeals SET status = 'withdrawn', decided_at = now()
      WHERE id = ${appealId} AND business_id = ${businessId} AND status = 'pending' RETURNING *`));
    if (!done[0]) return res.status(409).json({ success: false, error: "Only a pending request can be withdrawn." });
    res.json({ success: true, appeal: present(done[0]) });
  });

  // ---------------- NeuraTalk's queue (super admin)
  app.get("/api/admin/appeals", requireAuth, requireSuperAdmin, async (req: Request, res: Response) => {
    const status = typeof req.query.status === "string" && ["pending", "approved", "rejected", "withdrawn", "all"].includes(req.query.status) ? req.query.status : "pending";
    const list = rows<AppealRow & { business: string; verified_at: string | null; who: string | null }>(await db.execute(sql`
      SELECT a.*, o.name AS business, o.verified_at, coalesce(nullif(trim(u.display_name), ''), u.username) AS who
      FROM business_appeals a JOIN organizations o ON o.id = a.business_id LEFT JOIN users u ON u.id = a.created_by
      ${status === "all" ? sql`` : sql`WHERE a.status = ${status}`}
      ORDER BY a.created_at ${status === "pending" ? sql`ASC` : sql`DESC`} LIMIT 300`));
    const policyIds = list.filter((a) => a.kind === "policy").map((a) => a.target_id);
    const actions = policyIds.length ? rows<{ id: number; action: string; reason: string; created_at: string; expires_at: string | null; overturned_at: string | null }>(await db.execute(sql`
      SELECT id, action, reason, created_at, expires_at, overturned_at FROM business_policy_actions WHERE id IN (${sql.join(policyIds.map((id) => sql`${id}`), sql`, `)})`)) : [];
    const actionById = new Map(actions.map((a) => [a.id, a]));
    // Each business's appealed templates, looked up per business (ownership-checked).
    const templatesByBiz = new Map<number, Map<number, RejectedTemplate>>();
    for (const businessId of Array.from(new Set(list.filter((x) => x.kind === "template").map((x) => x.business_id)))) {
      const ids = list.filter((x) => x.kind === "template" && x.business_id === businessId).map((x) => x.target_id);
      templatesByBiz.set(businessId, new Map((await rejectedTemplates(businessId, ids)).map((t) => [t.versionId, t])));
    }
    const pending = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM business_appeals WHERE status = 'pending'`))[0]?.n ?? 0;
    res.json({
      success: true, pending,
      appeals: list.map((a) => {
        const act = a.kind === "policy" ? actionById.get(a.target_id) : undefined;
        return {
          ...present(a), business: { id: a.business_id, name: a.business, verified: !!a.verified_at }, requestedBy: a.who,
          target: a.kind === "policy"
            ? (act ? { action: act.action, reason: act.reason, createdAt: act.created_at, expiresAt: act.expires_at, overturned: !!act.overturned_at } : null)
            : (templatesByBiz.get(a.business_id)?.get(a.target_id) ?? null),
        };
      }),
    });
  });

  const decideSchema = z.object({ note: z.string().trim().max(1000).optional() });
  async function decide(req: Request, res: Response, approve: boolean) {
    const appealId = Number(req.params.appealId);
    const parsed = decideSchema.safeParse(req.body ?? {});
    if (!Number.isSafeInteger(appealId) || !parsed.success) return res.status(400).json({ success: false, error: "Invalid request" });
    if (!approve && (parsed.data.note?.length ?? 0) < 5) return res.status(400).json({ success: false, error: "Tell the business why the decision stays." });
    const [appeal] = rows<AppealRow>(await db.execute(sql`SELECT * FROM business_appeals WHERE id = ${appealId}`));
    if (!appeal) return res.status(404).json({ success: false, error: "Appeal not found" });
    if (appeal.status !== "pending") return res.status(409).json({ success: false, error: "This appeal was already decided." });
    const adminId = req.user!.id;
    const { emitBusinessEvent } = await import("../webhooks/service");
    try {
      await db.transaction(async (tx) => {
        const claimed = rows<AppealRow>(await tx.execute(sql`
          UPDATE business_appeals SET status = ${approve ? "approved" : "rejected"}, decision_note = ${parsed.data.note ?? null}, decided_by = ${adminId}, decided_at = now()
          WHERE id = ${appealId} AND status = 'pending' RETURNING *`));
        if (!claimed[0]) throw new Error("ALREADY_DECIDED");
        if (approve && appeal.kind === "template") {
          const { approveRejectedVersionOnAppeal } = await import("../templates/service");
          await approveRejectedVersionOnAppeal(appeal.business_id, adminId, appeal.target_id, tx as never);
        }
      });
    } catch (error) {
      if ((error as Error).message === "ALREADY_DECIDED") return res.status(409).json({ success: false, error: "This appeal was already decided." });
      if ((error as Error).name === "ValidationError") return res.status(409).json({ success: false, error: (error as Error).message });
      logger.error("Appeals", "Decision failed", error as Error);
      return res.status(500).json({ success: false, error: "Could not save the decision" });
    }
    if (approve && appeal.kind === "policy") await overturnPolicyAction(appeal.business_id, appeal.target_id, adminId);

    if (appeal.kind === "template") {
      const [t] = await rejectedTemplates(appeal.business_id, [appeal.target_id]);
      emitBusinessEvent(appeal.business_id, "template.status_update", {
        templateId: t?.templateId ?? null, templateName: t?.name ?? null, templateVersionId: appeal.target_id,
        status: approve ? "approved" : "rejected", reason: approve ? null : parsed.data.note, appeal: { id: appeal.id, decision: approve ? "approved" : "rejected" },
      });
      await notifyAdmins(appeal.business_id, approve ? `Template ${t?.name ?? ""} approved after review` : `Review of template ${t?.name ?? ""}: rejection stays`, parsed.data.note ?? (approve ? "You can send it now." : ""));
    } else {
      emitBusinessEvent(appeal.business_id, "account.update", { event: approve ? "APPEAL_APPROVED" : "APPEAL_REJECTED", appealId: appeal.id, policyActionId: appeal.target_id, note: parsed.data.note ?? null });
      await notifyAdmins(appeal.business_id, approve ? "NeuraTalk overturned the decision on your account" : "NeuraTalk reviewed your request: the decision stays", parsed.data.note ?? (approve ? "It no longer counts against your account." : ""));
    }
    logger.info("Appeals", "Appeal decided", { appealId, approve, by: adminId });
    const [updated] = rows<AppealRow>(await db.execute(sql`SELECT * FROM business_appeals WHERE id = ${appealId}`));
    res.json({ success: true, appeal: present(updated) });
  }
  app.post("/api/admin/appeals/:appealId/approve", requireAuth, requireSuperAdmin, (req, res) => decide(req, res, true));
  app.post("/api/admin/appeals/:appealId/reject", requireAuth, requireSuperAdmin, (req, res) => decide(req, res, false));
}

/** Pending appeals count (super admin badge). */
export async function pendingAppealCount(): Promise<number> {
  return rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM business_appeals WHERE status = 'pending'`))[0]?.n ?? 0;
}
