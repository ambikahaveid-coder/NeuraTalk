/**
 * How many message templates a business may keep, as on WhatsApp Business:
 * 250 until the business is verified (blue tick), 6,000 after. NeuraTalk
 * super admins can set a different number for one business.
 *
 * A deleted template frees its slot. Its name can't be used again for 30
 * days (WhatsApp's rule), and messages already sent with it stay as they are.
 */
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { requireAuth, requireSuperAdmin } from "../../role-middleware";
import { logger } from "../../observability";

export const TEMPLATE_LIMIT_UNVERIFIED = 250;
export const TEMPLATE_LIMIT_VERIFIED = 6000;
export const TEMPLATE_NAME_REUSE_DAYS = 30;
const SETTINGS_KEY = "templateLimit";

export class TemplateLimitError extends Error {
  status = 403;
  code = "TEMPLATE_LIMIT";
  constructor(public used: number, public max: number, verified: boolean) {
    super(verified
      ? `You have ${used} of ${max} templates. Delete one you no longer use to add another.`
      : `You have ${used} of ${max} templates. Delete one you no longer use, or get the blue tick to keep up to ${TEMPLATE_LIMIT_VERIFIED.toLocaleString("en-IN")}.`);
    // Mapped by the handlers that already map TemplateSendError by name.
    this.name = "TemplateSendError";
  }
}

export async function ensureTemplateLimitColumns(): Promise<void> {
  await db.execute(sql`ALTER TABLE "templates" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp`);
  await db.execute(sql`ALTER TABLE "templates" ADD COLUMN IF NOT EXISTS "deleted_by" integer`);
}

function rows<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? (result as T[])) || [];
}

/** The override a super admin set, or null for the standard limit. */
export function templateLimitOverride(settings: unknown): number | null {
  const v = (settings as Record<string, unknown> | null)?.[SETTINGS_KEY];
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
}

export interface TemplateLimit { used: number; max: number; verified: boolean; custom: boolean; standard: number }

export async function getTemplateLimit(businessId: number): Promise<TemplateLimit> {
  const [org] = rows<{ verified_at: Date | null; settings: unknown }>(await db.execute(sql`
    SELECT verified_at, settings FROM organizations WHERE id = ${businessId}`));
  const [count] = rows<{ n: number }>(await db.execute(sql`
    SELECT count(*)::int AS n FROM templates WHERE business_id = ${businessId} AND deleted_at IS NULL`));
  const verified = Boolean(org?.verified_at);
  const standard = verified ? TEMPLATE_LIMIT_VERIFIED : TEMPLATE_LIMIT_UNVERIFIED;
  const override = templateLimitOverride(org?.settings);
  return { used: Number(count?.n ?? 0), max: override ?? standard, verified, custom: override !== null, standard };
}

/** Throws TemplateLimitError when the business has no free slot. */
export async function assertTemplateSlot(businessId: number): Promise<void> {
  const limit = await getTemplateLimit(businessId);
  if (limit.used >= limit.max) throw new TemplateLimitError(limit.used, limit.max, limit.verified);
}

/** Super admin: a number of templates for one business, or null for the standard limit. */
export async function setTemplateLimitOverride(businessId: number, limit: number | null): Promise<void> {
  if (limit === null) {
    await db.execute(sql`UPDATE organizations SET settings = coalesce(settings, '{}'::jsonb) - ${SETTINGS_KEY} WHERE id = ${businessId}`);
  } else {
    await db.execute(sql`UPDATE organizations SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), ${`{${SETTINGS_KEY}}`}::text[], to_jsonb(${limit}::int)) WHERE id = ${businessId}`);
  }
}

/**
 * Deletes a template: its versions are archived so it can't be sent, and it
 * stops counting toward the limit. Returns false when there is no such template.
 */
export async function deleteTemplate(businessId: number, templateId: number, actorUserId: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [t] = rows<{ id: number }>(await tx.execute(sql`
      UPDATE templates SET deleted_at = now(), deleted_by = ${actorUserId}
      WHERE id = ${templateId} AND business_id = ${businessId} AND deleted_at IS NULL RETURNING id`));
    if (!t) return false;
    await tx.execute(sql`
      UPDATE template_versions SET status = 'archived', archived_at = coalesce(archived_at, now()), archived_by = coalesce(archived_by, ${actorUserId})
      WHERE template_id = ${templateId} AND status <> 'archived'`);
    // A template still waiting for review leaves the review queue.
    await tx.execute(sql`
      UPDATE approval_requests SET status = 'cancelled'
      WHERE resource_type = 'template_version' AND status = 'pending'
        AND resource_id IN (SELECT id FROM template_versions WHERE template_id = ${templateId})`);
    return true;
  });
}

/** True when a deleted template's display name was used in the last 30 days. */
export async function nameRecentlyDeleted(businessId: number, title: string): Promise<boolean> {
  const [r] = rows<{ n: number }>(await db.execute(sql`
    SELECT count(*)::int AS n FROM templates t
    JOIN template_versions v ON v.template_id = t.id
    WHERE t.business_id = ${businessId} AND t.deleted_at > now() - make_interval(days => ${TEMPLATE_NAME_REUSE_DAYS})
      AND lower(v.title) = lower(${title})`));
  return Number(r?.n ?? 0) > 0;
}

/** Super admin: see and change one business's template limit. */
export function registerTemplateLimitRoutes(app: Express): void {
  const admin = [requireAuth, requireSuperAdmin];
  const companyId = (req: Request) => {
    const id = Number(req.params.companyId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  app.get("/api/admin/companies/:companyId/template-limit", ...admin, async (req: Request, res: Response) => {
    const id = companyId(req);
    if (!id) return res.status(400).json({ success: false, error: "Invalid company" });
    return res.json({ success: true, limit: await getTemplateLimit(id) });
  });
  app.put("/api/admin/companies/:companyId/template-limit", ...admin, async (req: Request, res: Response) => {
    const id = companyId(req);
    const raw = (req.body ?? {}).limit;
    const limit = raw === null ? null : Number(raw);
    if (!id) return res.status(400).json({ success: false, error: "Invalid company" });
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100_000)) {
      return res.status(400).json({ success: false, error: "Enter a number from 1 to 100000, or null for the standard limit." });
    }
    await setTemplateLimitOverride(id, limit);
    logger.info("TemplateLimit", "Changed", { businessId: id, limit, by: req.user!.id });
    return res.json({ success: true, limit: await getTemplateLimit(id) });
  });
}
