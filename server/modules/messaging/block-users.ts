/**
 * Block users, like WhatsApp's Block Users API:
 *  - block up to 1,000 customers per request (by customer id or phone);
 *  - only customers who wrote to the business in the last 24 hours can be
 *    blocked through the API (WhatsApp's rule, so it's used against spam,
 *    not to wipe a customer list);
 *  - a business's block list holds up to 64,000 customers;
 *  - unblock the same way; list with paging.
 * A blocked customer's messages don't reach the business
 * (BlockedByBusinessError in service.ts) and they get no campaigns.
 * Results are per customer, so one bad entry doesn't stop the rest.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { CUSTOMER_STATUS, PERMISSIONS } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requirePermission } from "../../role-middleware";
import { normalizePhoneForIndia } from "@shared/phone";
import { createAuditLog } from "../../audit";
import { logger } from "../../observability";
import { pgIntArray } from "./pg-array";

export const MAX_BLOCK_PER_REQUEST = 1000;
export const MAX_BLOCKLIST = 64_000;
const rows = <T>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? []) as T[];

const bodySchema = z.object({
  customerIds: z.array(z.number().int().positive()).max(MAX_BLOCK_PER_REQUEST).optional(),
  phones: z.array(z.string().trim().min(6).max(32)).max(MAX_BLOCK_PER_REQUEST).optional(),
}).refine((v) => (v.customerIds?.length ?? 0) + (v.phones?.length ?? 0) > 0, { message: "Give customerIds or phones" })
  .refine((v) => (v.customerIds?.length ?? 0) + (v.phones?.length ?? 0) <= MAX_BLOCK_PER_REQUEST, { message: `Up to ${MAX_BLOCK_PER_REQUEST} per request` });

type Target = { input: string | number; customerId: number | null };

async function resolveTargets(businessId: number, body: z.infer<typeof bodySchema>): Promise<Target[]> {
  const out: Target[] = [];
  const ids = body.customerIds ?? [];
  if (ids.length) {
    const found = new Set(rows<{ id: number }>(await db.execute(sql`SELECT id FROM customers WHERE business_id = ${businessId} AND id = ANY(${pgIntArray(ids)}::int[])`)).map((r) => Number(r.id)));
    for (const id of ids) out.push({ input: id, customerId: found.has(id) ? id : null });
  }
  for (const phone of body.phones ?? []) {
    const n = normalizePhoneForIndia(phone);
    const [c] = n ? rows<{ id: number }>(await db.execute(sql`SELECT id FROM customers WHERE business_id = ${businessId} AND normalized_phone = ${n} LIMIT 1`)) : [];
    out.push({ input: phone, customerId: c ? Number(c.id) : null });
  }
  return out;
}

export function registerBlockUserRoutes(app: Express): void {
  const team = [requireAuth, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_SEND)];
  const base = "/api/business/:businessId/block-users";
  const idOf = (req: Request) => Number(req.params.businessId);

  app.get(base, ...team, async (req: Request, res: Response) => {
    const businessId = idOf(req);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const list = rows<{ id: number; name: string | null; phone: string | null; updated_at: Date }>(await db.execute(sql`
      SELECT id, name, phone, updated_at FROM customers WHERE business_id = ${businessId} AND status = ${CUSTOMER_STATUS.BLOCKED}
      ORDER BY updated_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`));
    const [{ n }] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM customers WHERE business_id = ${businessId} AND status = ${CUSTOMER_STATUS.BLOCKED}`));
    res.json({ success: true, total: Number(n), limit, offset, maxBlocklist: MAX_BLOCKLIST, blocked: list.map((c) => ({ customerId: c.id, name: c.name, phone: c.phone, blockedAt: c.updated_at })) });
  });

  app.post(base, ...team, async (req: Request, res: Response) => {
    const businessId = idOf(req);
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? "Check the list." });
    try {
      const targets = await resolveTargets(businessId, parsed.data);
      const known = targets.filter((t) => t.customerId).map((t) => t.customerId!) as number[];
      // Who wrote in the last 24 hours (WhatsApp's rule for the block API).
      const recent = new Set(known.length ? rows<{ id: number }>(await db.execute(sql`
        SELECT DISTINCT bc.customer_id AS id FROM business_conversations bc
        JOIN messaging_messages m ON m.conversation_id = bc.conversation_id
        JOIN messaging_participants p ON p.id = m.sender_participant_id
        WHERE bc.business_id = ${businessId} AND bc.customer_id = ANY(${pgIntArray(known)}::int[])
          AND (p.participant_type = 'customer' OR (p.participant_type = 'user' AND p.role = 'customer'))
          AND m.created_at > now() - interval '24 hours'`)).map((r) => Number(r.id)) : []);
      const [{ n }] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM customers WHERE business_id = ${businessId} AND status = ${CUSTOMER_STATUS.BLOCKED}`));
      let room = MAX_BLOCKLIST - Number(n);
      const results: Array<{ input: string | number; customerId: number | null; blocked: boolean; error?: string }> = [];
      for (const t of targets) {
        if (!t.customerId) { results.push({ ...t, blocked: false, error: "Not one of your customers" }); continue; }
        if (!recent.has(t.customerId)) { results.push({ ...t, blocked: false, error: "Only customers who wrote to you in the last 24 hours can be blocked here" }); continue; }
        if (room <= 0) { results.push({ ...t, blocked: false, error: `Your block list is full (${MAX_BLOCKLIST.toLocaleString("en-IN")})` }); continue; }
        const done = rows<{ id: number }>(await db.execute(sql`
          UPDATE customers SET status = ${CUSTOMER_STATUS.BLOCKED}, updated_at = now()
          WHERE id = ${t.customerId} AND business_id = ${businessId} AND status <> ${CUSTOMER_STATUS.BLOCKED} RETURNING id`));
        if (done.length) room--;
        results.push({ ...t, blocked: true });
      }
      const blocked = results.filter((r) => r.blocked).length;
      await createAuditLog({ userId: req.user!.id, organizationId: businessId, action: "update" as never, entityType: "customer_block", newValue: { blocked, requested: targets.length } }).catch(() => undefined);
      res.status(blocked === targets.length ? 200 : 207).json({ success: blocked > 0, blocked, failed: targets.length - blocked, results });
    } catch (error) {
      logger.error("BlockUsers", "block failed", error instanceof Error ? error : new Error(String(error)));
      res.status(500).json({ success: false, error: "Couldn't block. Try again." });
    }
  });

  app.delete(base, ...team, async (req: Request, res: Response) => {
    const businessId = idOf(req);
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? "Check the list." });
    try {
      const targets = await resolveTargets(businessId, parsed.data);
      const results: Array<{ input: string | number; customerId: number | null; unblocked: boolean; error?: string }> = [];
      for (const t of targets) {
        if (!t.customerId) { results.push({ ...t, unblocked: false, error: "Not one of your customers" }); continue; }
        await db.execute(sql`
          UPDATE customers SET status = ${CUSTOMER_STATUS.ACTIVE}, updated_at = now()
          WHERE id = ${t.customerId} AND business_id = ${businessId} AND status = ${CUSTOMER_STATUS.BLOCKED}`);
        results.push({ ...t, unblocked: true });
      }
      const unblocked = results.filter((r) => r.unblocked).length;
      res.status(unblocked === targets.length ? 200 : 207).json({ success: unblocked > 0, unblocked, failed: targets.length - unblocked, results });
    } catch (error) {
      logger.error("BlockUsers", "unblock failed", error instanceof Error ? error : new Error(String(error)));
      res.status(500).json({ success: false, error: "Couldn't unblock. Try again." });
    }
  });
}
