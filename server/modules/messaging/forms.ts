/**
 * Business forms (like WhatsApp Flows): a business builds a form (booking,
 * enquiry, feedback, sign-up…), sends it in a chat, the customer fills it in
 * inside the chat, and the answers land with the business (list + CSV +
 * webhook message.received with formResponse).
 *
 * Like Flows, a form can have several screens (up to 8, "Next" between them)
 * and these inputs: short/long text, number, date, phone, email, single
 * choice (radio), dropdown, checkboxes (several), an opt-in tick box (with an
 * optional terms link), and a photo or document upload.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { businessConversations, customers, messagingMessages, PERMISSIONS } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requirePermission } from "../../role-middleware";
import { logger } from "../../observability";
import { sendBusinessAgentMessage, sendUserInitiatedMessage } from "./service";
import { shareAttachment } from "./attachments";

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

export async function ensureFormsTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_forms" (
      "id" serial PRIMARY KEY NOT NULL,
      "business_id" integer NOT NULL,
      "name" text NOT NULL,
      "title" text NOT NULL,
      "intro" text,
      "fields" jsonb NOT NULL,
      "is_active" boolean NOT NULL DEFAULT true,
      "created_by" integer,
      "created_at" timestamp DEFAULT now(),
      "updated_at" timestamp DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_forms_business_idx" ON "business_forms" ("business_id")`);
  await db.execute(sql`ALTER TABLE "business_forms" ADD COLUMN IF NOT EXISTS "screens" jsonb`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_form_responses" (
      "id" serial PRIMARY KEY NOT NULL,
      "form_id" integer NOT NULL REFERENCES "business_forms"("id") ON DELETE CASCADE,
      "business_id" integer NOT NULL,
      "form_message_id" integer NOT NULL,
      "customer_user_id" integer NOT NULL,
      "business_conversation_id" integer,
      "answers" jsonb NOT NULL,
      "created_at" timestamp DEFAULT now()
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "business_form_responses_once" ON "business_form_responses" ("form_message_id", "customer_user_id")`);
}

export const FIELD_TYPES = ["text", "long_text", "number", "date", "choice", "dropdown", "checkboxes", "opt_in", "phone", "email", "photo", "document"] as const;
export const MAX_SCREENS = 8;
export const MAX_FIELDS = 50;
/** How many options each kind may list. */
const OPTION_LIMIT: Partial<Record<(typeof FIELD_TYPES)[number], number>> = { choice: 12, checkboxes: 20, dropdown: 200 };
const fieldSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9_]{1,30}$/, "Field ids use a-z, 0-9 and _"),
  label: z.string().trim().min(1).max(300),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(200).optional(),
  /** Which screen the field is on (1 = first). */
  screen: z.number().int().min(1).max(MAX_SCREENS).optional(),
  /** Opt-in: a terms / privacy link the customer can open (https). */
  link: z.string().trim().url().max(500).refine((u) => u.startsWith("https://"), "Links must start with https://").optional(),
}).superRefine((f, ctx) => {
  const limit = OPTION_LIMIT[f.type];
  if (limit) {
    if (!f.options || f.options.length < 2) ctx.addIssue({ code: "custom", message: `"${f.label}" needs at least 2 options.` });
    else if (f.options.length > limit) ctx.addIssue({ code: "custom", message: `"${f.label}" can have up to ${limit} options.` });
    else if (new Set(f.options).size !== f.options.length) ctx.addIssue({ code: "custom", message: `"${f.label}" has the same option twice.` });
  }
  if (f.type !== "opt_in" && f.label.length > 80) ctx.addIssue({ code: "custom", message: "A question is up to 80 characters (an opt-in text up to 300)." });
});

const formSchema = z.object({
  name: z.string().trim().min(2).max(60),
  title: z.string().trim().min(2).max(80),
  intro: z.string().trim().max(300).optional(),
  /** Screen titles (several screens, like WhatsApp Flows); none = one screen. */
  screens: z.array(z.object({ title: z.string().trim().min(1).max(30) })).max(MAX_SCREENS).optional(),
  fields: z.array(fieldSchema).min(1).max(MAX_FIELDS)
    .refine((f) => new Set(f.map((x) => x.id)).size === f.length, "Each field needs its own id."),
}).superRefine((form, ctx) => {
  const screens = Math.max(1, form.screens?.length ?? 0);
  if (form.fields.some((f) => (f.screen ?? 1) > screens)) ctx.addIssue({ code: "custom", message: "A question is on a screen that doesn't exist." });
  for (let n = 1; n <= screens; n++) {
    if (!form.fields.some((f) => (f.screen ?? 1) === n)) ctx.addIssue({ code: "custom", message: `Screen ${n} has no questions.` });
  }
});

type Field = z.infer<typeof fieldSchema>;
type FormRow = { id: number; business_id: number; name: string; title: string; intro: string | null; fields: Field[]; screens: Array<{ title: string }> | null; is_active: boolean; created_at: Date };

const present = (f: FormRow, responses?: number) => ({
  id: f.id, name: f.name, title: f.title, intro: f.intro, fields: f.fields, screens: f.screens ?? [], createdAt: f.created_at, ...(responses !== undefined ? { responses } : {}),
});

function validIds(req: Request, res: Response, next: NextFunction) {
  for (const key of ["businessId", "formId", "conversationId", "messageId"]) {
    const v = req.params[key];
    if (v !== undefined && !(Number.isSafeInteger(Number(v)) && Number(v) > 0)) return res.status(400).json({ success: false, error: "Invalid id." });
  }
  next();
}

/** Checks one answer against its field; returns the clean value or an error message. */
export function checkAnswer(field: Field, raw: unknown): { value: string | null; values?: string[] } | { error: string } {
  if (field.type === "checkboxes") {
    const list = Array.isArray(raw) ? raw.map((x) => String(x).trim()).filter(Boolean) : typeof raw === "string" && raw.trim() ? [raw.trim()] : [];
    if (!list.length) return field.required ? { error: `Tick at least one option for "${field.label}".` } : { value: null };
    if (list.some((x) => !field.options?.includes(x))) return { error: `Pick from the options for "${field.label}".` };
    const values = Array.from(new Set(list));
    return { value: values.join(", "), values };
  }
  if (field.type === "opt_in") {
    const yes = raw === true || raw === "true" || raw === "yes";
    if (!yes) return field.required ? { error: "Please tick the box to agree." } : { value: null };
    return { value: "Yes" };
  }
  const v = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!v) return field.required ? { error: `"${field.label}" is required.` } : { value: null };
  if (v.length > (field.type === "long_text" ? 2000 : 200)) return { error: `"${field.label}" is too long.` };
  switch (field.type) {
    case "number":
      return /^-?\d+(\.\d+)?$/.test(v) ? { value: v } : { error: `"${field.label}" must be a number.` };
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(v).getTime()) ? { value: v } : { error: `"${field.label}" must be a date.` };
    case "choice":
    case "dropdown":
      return field.options?.includes(v) ? { value: v } : { error: `Pick one of the options for "${field.label}".` };
    case "photo":
    case "document":
      // An upload the customer made (checked and shared with the business on submit).
      return /^\/objects\/[A-Za-z0-9/_.-]+$/.test(v) && !v.includes("..") ? { value: v } : { error: `Add the ${field.type === "photo" ? "photo" : "file"} for "${field.label}".` };
    case "phone":
      return v.replace(/\D/g, "").length >= 10 && v.replace(/\D/g, "").length <= 15 ? { value: v } : { error: `"${field.label}" must be a phone number.` };
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? { value: v } : { error: `"${field.label}" must be an email address.` };
    default:
      return { value: v };
  }
}

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  // Neutralise spreadsheet formulas and quote everything.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function registerFormRoutes(app: Express): void {
  const team = [requireAuth, validIds, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_SEND)];

  app.get("/api/business/:businessId/forms", ...team, async (req: Request, res: Response) => {
    const list = rows<FormRow & { responses: number }>(await db.execute(sql`
      SELECT f.*, (SELECT count(*)::int FROM business_form_responses r WHERE r.form_id = f.id) AS responses
      FROM business_forms f WHERE f.business_id = ${Number(req.params.businessId)} AND f.is_active ORDER BY f.created_at DESC`));
    res.json({ success: true, forms: list.map((f) => present(f, f.responses)) });
  });

  app.post("/api/business/:businessId/forms", ...team, async (req: Request, res: Response) => {
    const parsed = formSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? "Check the form." });
    const businessId = Number(req.params.businessId);
    const [{ n }] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM business_forms WHERE business_id = ${businessId} AND is_active`));
    if (n >= 50) return res.status(400).json({ success: false, error: "You can keep up to 50 forms." });
    const [f] = rows<FormRow>(await db.execute(sql`
      INSERT INTO business_forms (business_id, name, title, intro, fields, screens, created_by)
      VALUES (${businessId}, ${parsed.data.name}, ${parsed.data.title}, ${parsed.data.intro ?? null}, ${JSON.stringify(parsed.data.fields)}::jsonb,
        ${parsed.data.screens?.length ? JSON.stringify(parsed.data.screens) : null}::jsonb, ${req.user!.id})
      RETURNING *`));
    res.status(201).json({ success: true, form: present(f, 0) });
  });

  app.put("/api/business/:businessId/forms/:formId", ...team, async (req: Request, res: Response) => {
    const parsed = formSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? "Check the form." });
    const updated = rows<FormRow>(await db.execute(sql`
      UPDATE business_forms SET name = ${parsed.data.name}, title = ${parsed.data.title}, intro = ${parsed.data.intro ?? null},
        fields = ${JSON.stringify(parsed.data.fields)}::jsonb, screens = ${parsed.data.screens?.length ? JSON.stringify(parsed.data.screens) : null}::jsonb, updated_at = now()
      WHERE id = ${Number(req.params.formId)} AND business_id = ${Number(req.params.businessId)} AND is_active RETURNING *`));
    if (!updated.length) return res.status(404).json({ success: false, error: "Form not found." });
    res.json({ success: true, form: present(updated[0]) });
  });

  app.delete("/api/business/:businessId/forms/:formId", ...team, async (req: Request, res: Response) => {
    // Archived, not deleted: answers already given stay readable.
    await db.execute(sql`UPDATE business_forms SET is_active = false WHERE id = ${Number(req.params.formId)} AND business_id = ${Number(req.params.businessId)}`);
    res.json({ success: true });
  });

  /** Send a form in a chat (normal 24-hour rule applies). */
  app.post("/api/business/:businessId/conversations/:conversationId/form", ...team, async (req: Request, res: Response) => {
    const parsed = z.object({ formId: z.number().int().positive() }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: "Pick a form." });
    const businessId = Number(req.params.businessId);
    const [f] = rows<FormRow>(await db.execute(sql`SELECT * FROM business_forms WHERE id = ${parsed.data.formId} AND business_id = ${businessId} AND is_active`));
    if (!f) return res.status(404).json({ success: false, error: "Form not found." });
    try {
      const result = await sendBusinessAgentMessage({
        businessId,
        businessConversationId: Number(req.params.conversationId),
        authenticatedUserId: req.user!.id,
        content: `📝 ${f.title}`,
        messageType: "form",
        extraMetadata: { form: { id: f.id, title: f.title, intro: f.intro, fields: f.fields, ...(f.screens?.length ? { screens: f.screens } : {}) } },
      });
      res.status(201).json({ success: true, messageId: result.message.id });
    } catch (error) {
      { const { enforcementErrorBody } = await import("./policy"); const locked = enforcementErrorBody(error); if (locked) return res.status(403).json({ success: false, ...locked }); }
      if ((error as Error)?.name === "ServiceWindowClosedError") {
        return res.status(409).json({ success: false, code: "SERVICE_WINDOW_CLOSED", error: (error as Error).message });
      }
      if ((error as Error)?.name === "NotFoundError") return res.status(404).json({ success: false, error: "Conversation not found" });
      logger.error("Forms", "Could not send form", error as Error);
      res.status(500).json({ success: false, error: "Could not send the form." });
    }
  });

  app.get("/api/business/:businessId/forms/:formId/responses", ...team, async (req: Request, res: Response) => {
    const [owned] = rows<{ id: number }>(await db.execute(sql`SELECT id FROM business_forms WHERE id = ${Number(req.params.formId)} AND business_id = ${Number(req.params.businessId)}`));
    if (!owned) return res.status(404).json({ success: false, error: "Form not found." });
    const list = rows<{ id: number; answers: unknown; created_at: Date; customer_name: string | null; customer_id: number | null }>(await db.execute(sql`
      SELECT r.id, r.answers, r.created_at, coalesce(nullif(c.name, ''), u.display_name, c.phone) AS customer_name, c.id AS customer_id
      FROM business_form_responses r
      LEFT JOIN customers c ON c.business_id = r.business_id AND c.linked_user_id = r.customer_user_id
      LEFT JOIN users u ON u.id = r.customer_user_id
      WHERE r.form_id = ${Number(req.params.formId)} AND r.business_id = ${Number(req.params.businessId)}
      ORDER BY r.created_at DESC LIMIT 1000`));
    res.json({ success: true, responses: list.map((r) => ({ id: r.id, answers: r.answers, createdAt: r.created_at, customerName: r.customer_name, customerId: r.customer_id })) });
  });

  app.get("/api/business/:businessId/forms/:formId/responses.csv", ...team, async (req: Request, res: Response) => {
    const businessId = Number(req.params.businessId);
    const [f] = rows<FormRow>(await db.execute(sql`SELECT * FROM business_forms WHERE id = ${Number(req.params.formId)} AND business_id = ${businessId}`));
    if (!f) return res.status(404).json({ success: false, error: "Form not found." });
    const list = rows<{ answers: Array<{ id: string; value: string | null }>; created_at: Date; customer_name: string | null }>(await db.execute(sql`
      SELECT r.answers, r.created_at, coalesce(nullif(c.name, ''), u.display_name, c.phone) AS customer_name FROM business_form_responses r
      LEFT JOIN customers c ON c.business_id = r.business_id AND c.linked_user_id = r.customer_user_id
      LEFT JOIN users u ON u.id = r.customer_user_id
      WHERE r.form_id = ${f.id} AND r.business_id = ${businessId} ORDER BY r.created_at`));
    const header = ["Submitted at", "Customer", ...f.fields.map((x) => x.label)].map(csvCell).join(",");
    const lines = list.map((r) => [
      new Date(r.created_at).toISOString(), r.customer_name ?? "",
      ...f.fields.map((x) => (Array.isArray(r.answers) ? r.answers.find((a) => a.id === x.id)?.value : "") ?? ""),
    ].map(csvCell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${f.name.replace(/[^\w-]+/g, "_")}-responses.csv"`);
    res.send("﻿" + [header, ...lines].join("\r\n"));
  });

  /** Customer fills in a form they received. Once per form message. */
  app.post("/api/messaging/business/:businessId/forms/:messageId/submit", requireAuth, validIds, async (req: Request, res: Response) => {
    const businessId = Number(req.params.businessId);
    const messageId = Number(req.params.messageId);
    const userId = req.user!.id;
    const answersIn = (req.body?.answers ?? {}) as Record<string, unknown>;
    if (typeof answersIn !== "object" || Array.isArray(answersIn)) return res.status(400).json({ success: false, error: "Invalid answers." });
    // The form message must be in this customer's own chat with this business.
    const [conv] = await db.select({ id: businessConversations.id, conversationId: businessConversations.conversationId })
      .from(businessConversations).innerJoin(customers, eq(customers.id, businessConversations.customerId))
      .where(and(eq(businessConversations.businessId, businessId), eq(customers.linkedUserId, userId))).limit(1);
    const [msg] = conv
      ? await db.select().from(messagingMessages).where(and(eq(messagingMessages.id, messageId), eq(messagingMessages.conversationId, conv.conversationId)))
      : [];
    const form = (msg?.metadata as { form?: { id: number; title: string; fields: Field[] } } | null)?.form;
    if (!msg || msg.messageType !== "form" || !form) return res.status(404).json({ success: false, error: "Form not found." });
    const answers: Array<{ id: string; label: string; value: string | null; values?: string[]; type?: string }> = [];
    for (const field of form.fields) {
      const checked = checkAnswer(field, answersIn[field.id]);
      if ("error" in checked) return res.status(400).json({ success: false, error: checked.error, field: field.id });
      answers.push({ id: field.id, label: field.label, value: checked.value, ...(checked.values ? { values: checked.values } : {}), ...(field.type === "photo" || field.type === "document" || field.type === "opt_in" ? { type: field.type } : {}) });
    }
    // Uploaded photos/documents: only the customer's own uploads, then readable by the business's team.
    for (const a of answers) {
      if ((a.type === "photo" || a.type === "document") && a.value) {
        try {
          await shareAttachment(userId, businessId, null, a.value);
        } catch {
          return res.status(400).json({ success: false, error: `Upload "${a.label}" again.`, field: a.id });
        }
      }
    }
    const inserted = rows<{ id: number }>(await db.execute(sql`
      INSERT INTO business_form_responses (form_id, business_id, form_message_id, customer_user_id, business_conversation_id, answers)
      VALUES (${form.id}, ${businessId}, ${messageId}, ${userId}, ${conv!.id}, ${JSON.stringify(answers)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING id`));
    if (!inserted.length) return res.status(409).json({ success: false, error: "You already sent this form." });
    try {
      const summary = [`📝 ${form.title}`, ...answers.filter((a) => a.value).map((a) => `${a.label}: ${a.type === "photo" ? "📷 photo" : a.type === "document" ? "📄 file" : a.value}`)].join("\n");
      const sent = await sendUserInitiatedMessage({
        businessId, authenticatedUserId: userId, content: summary.slice(0, 8000), messageType: "form_response",
        replyToMessageId: messageId,
        extraMetadata: { formResponse: { formMessageId: messageId, formId: form.id, title: form.title, answers } },
      });
      res.status(201).json({ success: true, responseId: inserted[0].id, messageId: sent.message.id });
    } catch (err) {
      // Keep it all-or-nothing for the customer: without the chat message the answer is removed.
      await db.execute(sql`DELETE FROM business_form_responses WHERE id = ${inserted[0].id}`).catch(() => undefined);
      if ((err as Error)?.name === "BusinessBlockedError") return res.status(409).json({ success: false, error: "You blocked this business. Unblock it first." });
      logger.error("Forms", "Could not submit form", err as Error);
      res.status(500).json({ success: false, error: "Could not send. Try again." });
    }
  });
}
