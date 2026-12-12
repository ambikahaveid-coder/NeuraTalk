/**
 * GST tax invoices for money a business pays NeuraTalk (message credits and plans).
 *
 *   Super admin                               Business (company admin)
 *   - NeuraTalk's GST details (GSTIN, state,  - its own GSTIN / legal name / address / state
 *     SAC, rate, invoice prefix)              - list of invoices, open / save as PDF
 *   - every invoice issued, "issue missing"
 *
 * An invoice is issued automatically when a payment is approved. The price the
 * business paid already includes GST, so it is split into taxable value + tax
 * (the parts add back to exactly what was paid). Without a GSTIN NeuraTalk
 * can't charge GST, so a "Bill of Supply" with no tax is issued instead.
 * Numbers look like NT/2627/00001: max 16 characters, new series each April.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { AUDIT_ACTION } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requireRole } from "../../role-middleware";
import { createAuditLog } from "../../audit";
import { logger } from "../../observability";
import {
  escapeHtml, financialYear, formatInvoiceNumber, gstinProblem, GST_STATES, invoicePrefixProblem, splitInclusive, stateLabel,
} from "./gst-rules";

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
export const GST_RATES = [0, 5, 18, 40] as const;
const LINK_MINUTES = 15;

export async function ensureTaxInvoiceColumns(): Promise<void> {
  await db.execute(sql`ALTER TABLE "gst_settings" ADD COLUMN IF NOT EXISTS "invoice_fy" text`);
  await db.execute(sql`ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "recharge_request_id" integer`);
  await db.execute(sql`ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "document_type" text NOT NULL DEFAULT 'tax_invoice'`);
  await db.execute(sql`ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "supplier_state_code" text`);
  await db.execute(sql`ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "customer_state_code" text`);
  await db.execute(sql`ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "payment_reference" text`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "invoices_recharge_request_uq" ON "invoices" ("recharge_request_id") WHERE "recharge_request_id" IS NOT NULL`);
}

type GstRow = {
  id: number; organization_id: number | null; gstin: string | null; legal_name: string; trade_name: string | null;
  registered_address: string | null; state_code: string | null; invoice_prefix: string | null; invoice_counter: number | null;
  invoice_fy: string | null; hsn_code: string | null; default_gst_rate: number | null;
};

async function platformGst(): Promise<GstRow | null> {
  const [g] = rows<GstRow>(await db.execute(sql`SELECT * FROM gst_settings WHERE organization_id IS NULL ORDER BY id LIMIT 1`));
  return g ?? null;
}
async function businessGst(businessId: number): Promise<GstRow | null> {
  const [g] = rows<GstRow>(await db.execute(sql`SELECT * FROM gst_settings WHERE organization_id = ${businessId} ORDER BY id LIMIT 1`));
  return g ?? null;
}

const cleanPrefix = (p: string | null | undefined) => {
  const c = String(p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  return c || "INV";
};

/**
 * Next number in this financial year's series. One UPDATE … RETURNING, so two
 * invoices issued at the same moment can never get the same number.
 */
export async function nextInvoiceNumber(executor: { execute: typeof db.execute } = db): Promise<string> {
  const fy = financialYear();
  // A number already used (e.g. the prefix was changed back, or settings were re-entered) is skipped.
  for (let attempt = 0; attempt < 1000; attempt++) {
    const [r] = rows<{ invoice_counter: number; invoice_prefix: string | null }>(await executor.execute(sql`
      UPDATE gst_settings SET
        invoice_counter = CASE WHEN invoice_fy = ${fy} THEN coalesce(invoice_counter, 0) + 1 ELSE 1 END,
        invoice_fy = ${fy}, updated_at = now()
      WHERE id = (SELECT id FROM gst_settings WHERE organization_id IS NULL ORDER BY id LIMIT 1)
      RETURNING invoice_counter, invoice_prefix`));
    if (!r) throw new Error("NeuraTalk's GST details aren't filled in yet");
    const number = formatInvoiceNumber(cleanPrefix(r.invoice_prefix), fy, r.invoice_counter);
    const used = rows(await executor.execute(sql`SELECT 1 FROM invoices WHERE invoice_number = ${number} LIMIT 1`));
    if (!used.length) return number;
  }
  throw new Error("Couldn't find a free invoice number");
}

type RechargeRow = {
  id: number; business_id: number; kind: string | null; plan_name: string | null; price_paise: number; credit_paise: number;
  payment_reference: string; method: string; decided_at: Date | null; partner_id: number | null; status: string;
};

export type IssueResult = { invoiceId: number; invoiceNumber: string; created: boolean } | { skipped: "not_approved" | "partner" | "no_gst_settings" };

/** Issue (once) the invoice for an approved payment. Safe to call again. */
export async function issueTopUpInvoice(requestId: number): Promise<IssueResult> {
  const [existing] = rows<{ id: number; invoice_number: string }>(await db.execute(sql`SELECT id, invoice_number FROM invoices WHERE recharge_request_id = ${requestId}`));
  if (existing) return { invoiceId: existing.id, invoiceNumber: existing.invoice_number, created: false };
  const [r] = rows<RechargeRow>(await db.execute(sql`
    SELECT r.*, p.name AS plan_name FROM business_recharge_requests r LEFT JOIN billing_plans p ON p.id = r.plan_id WHERE r.id = ${requestId}`));
  if (!r || r.status !== "approved") return { skipped: "not_approved" };
  if (r.partner_id) return { skipped: "partner" }; // the reseller bills its own customers
  const seller = await platformGst();
  if (!seller) return { skipped: "no_gst_settings" };

  const [org] = rows<{ name: string; email: string | null; phone: string | null; address: string | null }>(await db.execute(sql`
    SELECT name, email, phone, address FROM organizations WHERE id = ${r.business_id}`));
  const buyer = await businessGst(r.business_id);
  const registered = !!seller.gstin;
  const rate = registered ? (seller.default_gst_rate ?? 18) : 0;
  const supplierState = seller.gstin?.slice(0, 2) || seller.state_code || null;
  const customerState = buyer?.gstin?.slice(0, 2) || buyer?.state_code || supplierState;
  const interState = !!(supplierState && customerState && supplierState !== customerState);
  const split = splitInclusive(r.price_paise, rate, interState);
  const paidAt = r.decided_at ?? new Date();
  const description = r.kind === "plan"
    ? `NeuraTalk Business plan: ${r.plan_name ?? "plan"}`
    : `NeuraTalk Business message credits (prepaid)${r.credit_paise > r.price_paise ? `, credit added ₹${(r.credit_paise / 100).toFixed(2)} incl. free bonus` : ""}`;

  return db.transaction(async (tx) => {
    const number = await nextInvoiceNumber(tx);
    const [inv] = rows<{ id: number }>(await tx.execute(sql`
      INSERT INTO invoices (invoice_number, organization_id, period_start, period_end, subtotal_paise, discount_paise, taxable_amount_paise,
        cgst_paise, sgst_paise, igst_paise, total_tax_paise, total_amount_paise, currency, gst_percentage, place_of_supply, is_inter_state,
        customer_name, customer_email, customer_phone, customer_gstin, customer_address, seller_name, seller_gstin, seller_address,
        status, paid_at, notes, recharge_request_id, document_type, supplier_state_code, customer_state_code, payment_reference)
      VALUES (${number}, ${r.business_id}, ${paidAt}, ${paidAt}, ${split.taxable}, 0, ${split.taxable},
        ${split.cgst}, ${split.sgst}, ${split.igst}, ${split.tax}, ${r.price_paise}, 'INR', ${rate}, ${stateLabel(customerState)}, ${interState},
        ${buyer?.legal_name || org?.name || "Business"}, ${org?.email ?? null}, ${org?.phone ?? null}, ${buyer?.gstin ?? null},
        ${buyer?.registered_address || org?.address || null}, ${seller.legal_name}, ${seller.gstin ?? null}, ${seller.registered_address ?? null},
        'paid', ${paidAt}, ${`Paid by ${r.method.toUpperCase()}, reference ${r.payment_reference}`}, ${r.id},
        ${registered ? "tax_invoice" : "bill_of_supply"}, ${supplierState}, ${customerState}, ${r.payment_reference})
      RETURNING id`));
    await tx.execute(sql`
      INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price_paise, total_paise, hsn_code)
      VALUES (${inv.id}, ${description}, 1, ${split.taxable}, ${split.taxable}, ${seller.hsn_code || "998422"})`);
    logger.info("TaxInvoice", `issued ${number} for business ${r.business_id} (request ${r.id})`);
    return { invoiceId: inv.id, invoiceNumber: number, created: true };
  });
}

/** Called right after a payment is approved. Never fails the approval. */
export async function issueTopUpInvoiceQuietly(requestId: number): Promise<{ invoiceId: number; invoiceNumber: string } | null> {
  try {
    const r = await issueTopUpInvoice(requestId);
    return "invoiceId" in r ? { invoiceId: r.invoiceId, invoiceNumber: r.invoiceNumber } : null;
  } catch (error) {
    logger.error("TaxInvoice", `couldn't issue invoice for request ${requestId}`, error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

// ------------------------------------------------------------------ the document

const money = (p: number | null | undefined) => `₹${((p ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const istDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "";

function rupeesInWords(paise: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ""}`);
  const three = (n: number) => (n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${two(n % 100)}` : ""}` : two(n));
  const words = (n: number): string => {
    if (n === 0) return "Zero";
    const parts: string[] = [];
    const crore = Math.floor(n / 1e7), lakh = Math.floor((n % 1e7) / 1e5), thousand = Math.floor((n % 1e5) / 1e3), rest = n % 1e3;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (rest) parts.push(three(rest));
    return parts.join(" ");
  };
  const r = Math.floor(paise / 100), p = paise % 100;
  return `Rupees ${words(r)}${p ? ` and ${two(p)} Paise` : ""} Only`;
}

type InvoiceRow = {
  id: number; invoice_number: string; organization_id: number | null; created_at: Date; paid_at: Date | null; status: string;
  subtotal_paise: number; taxable_amount_paise: number; cgst_paise: number | null; sgst_paise: number | null; igst_paise: number | null;
  total_tax_paise: number; total_amount_paise: number; gst_percentage: number | null; place_of_supply: string | null; is_inter_state: boolean | null;
  customer_name: string; customer_email: string | null; customer_phone: string | null; customer_gstin: string | null; customer_address: string | null;
  seller_name: string; seller_gstin: string | null; seller_address: string | null; notes: string | null;
  document_type: string | null; supplier_state_code: string | null; customer_state_code: string | null; payment_reference: string | null;
};
type LineRow = { description: string; quantity: number; unit_price_paise: number; total_paise: number; hsn_code: string | null };

export async function renderTaxInvoiceHtml(invoiceId: number): Promise<string | null> {
  const [inv] = rows<InvoiceRow>(await db.execute(sql`SELECT * FROM invoices WHERE id = ${invoiceId}`));
  if (!inv) return null;
  const lines = rows<LineRow>(await db.execute(sql`SELECT * FROM invoice_line_items WHERE invoice_id = ${invoiceId} ORDER BY id`));
  const e = escapeHtml;
  const billOfSupply = inv.document_type === "bill_of_supply" || !inv.seller_gstin;
  const rate = inv.gst_percentage ?? 0;
  const title = billOfSupply ? "BILL OF SUPPLY" : "TAX INVOICE";
  const taxRows = billOfSupply ? "" : (inv.igst_paise ?? 0) > 0
    ? `<tr><td>IGST @ ${rate}%</td><td class="r">${money(inv.igst_paise)}</td></tr>`
    : `<tr><td>CGST @ ${rate / 2}%</td><td class="r">${money(inv.cgst_paise)}</td></tr><tr><td>SGST @ ${rate / 2}%</td><td class="r">${money(inv.sgst_paise)}</td></tr>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} ${e(inv.invoice_number)}</title>
<style>
body{font-family:Inter,'Segoe UI',Arial,sans-serif;color:#111;margin:0;padding:24px;background:#fff}
.doc{max-width:780px;margin:0 auto;border:1px solid #d4d4d8;padding:24px}
h1{font-size:20px;margin:0 0 4px;letter-spacing:.04em}
.top{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #111;padding-bottom:12px;margin-bottom:12px;flex-wrap:wrap}
.muted{color:#52525b;font-size:12px}.b{font-weight:600}
.cols{display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px}.cols>div{flex:1;min-width:240px;border:1px solid #e4e4e7;padding:10px;font-size:13px}
.label{font-size:11px;text-transform:uppercase;color:#52525b;margin-bottom:4px;letter-spacing:.06em}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #e4e4e7;padding:8px;text-align:left;vertical-align:top}
th{background:#f4f4f5}.r{text-align:right}.tot{width:320px;margin:12px 0 0 auto}.tot td{border:none;border-bottom:1px solid #e4e4e7}
.grand td{font-weight:700;font-size:15px;border-top:2px solid #111}
.foot{margin-top:16px;font-size:12px;color:#3f3f46}.sign{margin-top:28px;text-align:right;font-size:12px}
@media print{body{padding:0}.doc{border:none}.hint{display:none}}
</style></head><body><div class="doc">
<div class="top">
  <div><h1>${title}</h1><div class="muted">${billOfSupply ? "Supplier not registered under GST, no tax charged" : "Original for recipient"}</div></div>
  <div class="r" style="font-size:13px"><div><span class="b">No.</span> ${e(inv.invoice_number)}</div>
  <div><span class="b">Date</span> ${istDate(inv.created_at)}</div>${inv.paid_at ? `<div><span class="b">Paid on</span> ${istDate(inv.paid_at)}</div>` : ""}</div>
</div>
<div class="cols">
  <div><div class="label">Supplier</div><div class="b">${e(inv.seller_name)}</div>
  ${inv.seller_address ? `<div>${e(inv.seller_address)}</div>` : ""}
  <div>GSTIN: ${e(inv.seller_gstin || "Not registered")}</div>
  ${inv.supplier_state_code ? `<div>State: ${e(stateLabel(inv.supplier_state_code) ?? inv.supplier_state_code)}</div>` : ""}</div>
  <div><div class="label">Bill to</div><div class="b">${e(inv.customer_name)}</div>
  ${inv.customer_address ? `<div>${e(inv.customer_address)}</div>` : ""}
  ${inv.customer_gstin ? `<div>GSTIN: ${e(inv.customer_gstin)}</div>` : `<div class="muted">Unregistered (no GSTIN)</div>`}
  ${inv.customer_email ? `<div>${e(inv.customer_email)}</div>` : ""}
  <div>Place of supply: ${e(inv.place_of_supply || stateLabel(inv.customer_state_code) || "—")}</div></div>
</div>
<table><thead><tr><th>#</th><th>Description</th><th>SAC</th><th class="r">Qty</th><th class="r">Taxable value</th></tr></thead><tbody>
${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${e(l.description)}</td><td>${e(l.hsn_code || "")}</td><td class="r">${l.quantity}</td><td class="r">${money(l.total_paise)}</td></tr>`).join("")}
</tbody></table>
<table class="tot"><tbody>
<tr><td>Taxable value</td><td class="r">${money(inv.taxable_amount_paise)}</td></tr>
${taxRows}
<tr class="grand"><td>Total</td><td class="r">${money(inv.total_amount_paise)}</td></tr>
</tbody></table>
<div class="foot">
<div><span class="b">Amount in words:</span> ${rupeesInWords(inv.total_amount_paise)}</div>
${billOfSupply ? "" : `<div>Tax payable on reverse charge: No</div>`}
${inv.notes ? `<div>${e(inv.notes)}</div>` : ""}
<div>Status: ${e(inv.status === "paid" ? "Paid" : inv.status)}</div>
</div>
<div class="sign">For ${e(inv.seller_name)}<br><br>Authorised signatory<br><span class="muted">This is a computer-generated document.</span></div>
<p class="hint muted">To save as PDF: use your browser's Print and choose "Save as PDF".</p>
</div></body></html>`;
}

// ------------------------------------------------------------------ short-lived links

function linkSecret(): string {
  return process.env.INVOICE_LINK_SECRET || process.env.SESSION_SECRET || process.env.JWT_SECRET || "neuratalk-dev-invoice-links";
}
const sign = (id: number, exp: number) => createHmac("sha256", linkSecret()).update(`invoice:${id}:${exp}`).digest("base64url");

export function invoiceLink(id: number): string {
  const exp = Math.floor(Date.now() / 1000) + LINK_MINUTES * 60;
  return `/api/tax-invoices/${id}/view?exp=${exp}&sig=${sign(id, exp)}`;
}
function linkValid(id: number, exp: number, sig: string): boolean {
  if (!Number.isSafeInteger(exp) || exp < Date.now() / 1000) return false;
  const want = Buffer.from(sign(id, exp)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

// ------------------------------------------------------------------ routes

function validIds(req: Request, res: Response, next: NextFunction) {
  for (const key of ["businessId", "invoiceId"]) {
    const v = req.params[key];
    if (v !== undefined && !(Number.isSafeInteger(Number(v)) && Number(v) > 0)) return res.status(400).json({ success: false, error: "Invalid id." });
  }
  next();
}

const optionalText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const stateCode = z.string().trim().optional().nullable().transform((v) => (v ? v : null))
  .refine((v) => v === null || !!GST_STATES[v], { message: "Pick your state." });

const businessTaxSchema = z.object({
  gstin: optionalText(15),
  legalName: z.string().trim().min(2, "Write the legal name (as on PAN / GST).").max(120),
  address: z.string().trim().min(10, "Write the full billing address.").max(400),
  stateCode,
});

const platformTaxSchema = z.object({
  gstin: optionalText(15),
  legalName: z.string().trim().min(2).max(120),
  tradeName: optionalText(120),
  address: z.string().trim().min(10, "Write the registered address.").max(400),
  stateCode,
  gstRate: z.number().int().refine((v) => (GST_RATES as readonly number[]).includes(v), { message: "GST rate must be 0, 5, 18 or 40%." }),
  sacCode: z.string().trim().regex(/^\d{4,8}$/, "SAC code: 4 to 8 digits."),
  invoicePrefix: z.string().trim().toUpperCase(),
});

function presentTax(g: GstRow | null) {
  if (!g) return null;
  return {
    gstin: g.gstin, legalName: g.legal_name, tradeName: g.trade_name, address: g.registered_address,
    stateCode: g.state_code, stateName: g.state_code ? GST_STATES[g.state_code] ?? null : null,
    gstRate: g.default_gst_rate ?? 18, sacCode: g.hsn_code, invoicePrefix: g.invoice_prefix,
  };
}

const presentInvoice = (r: InvoiceRow & { business_name?: string }) => ({
  id: r.id, number: r.invoice_number, businessId: r.organization_id, businessName: r.business_name ?? r.customer_name,
  type: r.document_type === "bill_of_supply" ? "bill_of_supply" : "tax_invoice",
  date: r.created_at, paidAt: r.paid_at, status: r.status,
  taxablePaise: r.taxable_amount_paise, taxPaise: r.total_tax_paise, totalPaise: r.total_amount_paise,
  igstPaise: r.igst_paise ?? 0, cgstPaise: r.cgst_paise ?? 0, sgstPaise: r.sgst_paise ?? 0, gstRate: r.gst_percentage ?? 0,
  customerGstin: r.customer_gstin, paymentReference: r.payment_reference,
});

export function registerTaxInvoiceRoutes(app: Express): void {
  const base = "/api/business/:businessId";
  const view = [requireAuth, validIds, requireCompanyAccess("businessId"), requireRole("company_admin", "super_admin")];
  const admin = [requireAuth, validIds, requireRole("super_admin")];

  // ---------------------------------------------------------------- business
  app.get(`${base}/tax-details`, ...view, async (req: Request, res: Response) => {
    res.json({ success: true, details: presentTax(await businessGst(Number(req.params.businessId))), states: GST_STATES });
  });

  app.put(`${base}/tax-details`, ...view, async (req: Request, res: Response) => {
    const businessId = Number(req.params.businessId);
    const p = businessTaxSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ success: false, error: p.error.issues[0]?.message ?? "Check the details." });
    const d = p.data;
    const gstin = d.gstin?.toUpperCase() ?? null;
    if (gstin) {
      const problem = gstinProblem(gstin);
      if (problem) return res.status(400).json({ success: false, error: problem, code: "BAD_GSTIN" });
    }
    const state = gstin ? gstin.slice(0, 2) : d.stateCode;
    const before = await businessGst(businessId);
    if (before) {
      await db.execute(sql`UPDATE gst_settings SET gstin = ${gstin}, legal_name = ${d.legalName}, registered_address = ${d.address},
        state_code = ${state}, place_of_supply = ${state}, updated_at = now() WHERE id = ${before.id}`);
    } else {
      await db.execute(sql`INSERT INTO gst_settings (organization_id, gstin, legal_name, registered_address, state_code, place_of_supply)
        VALUES (${businessId}, ${gstin}, ${d.legalName}, ${d.address}, ${state}, ${state})`);
    }
    await createAuditLog({ userId: req.user!.id, organizationId: businessId, action: AUDIT_ACTION.UPDATE as never, entityType: "business_tax_details", entityId: businessId,
      oldValue: before ? { gstin: before.gstin, legalName: before.legal_name } : undefined, newValue: { gstin, legalName: d.legalName } });
    res.json({ success: true, details: presentTax(await businessGst(businessId)), note: "New invoices will use these details. Invoices already issued don't change." });
  });

  app.get(`${base}/invoices`, ...view, async (req: Request, res: Response) => {
    const list = rows<InvoiceRow>(await db.execute(sql`
      SELECT * FROM invoices WHERE organization_id = ${Number(req.params.businessId)} ORDER BY created_at DESC, id DESC LIMIT 200`));
    res.json({ success: true, invoices: list.map(presentInvoice) });
  });

  app.get(`${base}/invoices/:invoiceId/link`, ...view, async (req: Request, res: Response) => {
    const id = Number(req.params.invoiceId);
    const [inv] = rows<{ id: number }>(await db.execute(sql`SELECT id FROM invoices WHERE id = ${id} AND organization_id = ${Number(req.params.businessId)}`));
    if (!inv) return res.status(404).json({ success: false, error: "Invoice not found." });
    res.json({ success: true, url: invoiceLink(id), expiresInMinutes: LINK_MINUTES });
  });

  // Opened from a short-lived signed link, so it works in a new tab / phone browser.
  app.get("/api/tax-invoices/:invoiceId/view", validIds, async (req: Request, res: Response) => {
    const id = Number(req.params.invoiceId);
    if (!linkValid(id, Number(req.query.exp), String(req.query.sig ?? ""))) {
      return res.status(403).type("text/plain").send("This invoice link has expired. Open it again from NeuraTalk.");
    }
    const html = await renderTaxInvoiceHtml(id);
    if (!html) return res.status(404).type("text/plain").send("Invoice not found.");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.type("html").send(html);
  });

  // ---------------------------------------------------------------- super admin
  app.get("/api/admin/tax-settings", ...admin, async (_req: Request, res: Response) => {
    const g = await platformGst();
    res.json({ success: true, settings: presentTax(g), states: GST_STATES, rates: GST_RATES,
      nextNumberExample: formatInvoiceNumber(cleanPrefix(g?.invoice_prefix), financialYear(), g && g.invoice_fy === financialYear() ? (g.invoice_counter ?? 0) + 1 : 1) });
  });

  app.put("/api/admin/tax-settings", ...admin, async (req: Request, res: Response) => {
    const p = platformTaxSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ success: false, error: p.error.issues[0]?.message ?? "Check the details." });
    const d = p.data;
    const gstin = d.gstin?.toUpperCase() ?? null;
    if (gstin) {
      const problem = gstinProblem(gstin);
      if (problem) return res.status(400).json({ success: false, error: problem, code: "BAD_GSTIN" });
    }
    const prefixProblem = invoicePrefixProblem(d.invoicePrefix);
    if (prefixProblem) return res.status(400).json({ success: false, error: prefixProblem });
    if (!gstin && d.gstRate > 0) return res.status(400).json({ success: false, error: "Without a GSTIN you can't charge GST. Set the rate to 0% or add the GSTIN." });
    const state = gstin ? gstin.slice(0, 2) : d.stateCode;
    const before = await platformGst();
    if (before) {
      await db.execute(sql`UPDATE gst_settings SET gstin = ${gstin}, legal_name = ${d.legalName}, trade_name = ${d.tradeName}, registered_address = ${d.address},
        state_code = ${state}, place_of_supply = ${state}, default_gst_rate = ${d.gstRate}, hsn_code = ${d.sacCode}, invoice_prefix = ${d.invoicePrefix}, updated_at = now()
        WHERE id = ${before.id}`);
    } else {
      await db.execute(sql`INSERT INTO gst_settings (organization_id, gstin, legal_name, trade_name, registered_address, state_code, place_of_supply, default_gst_rate, hsn_code, invoice_prefix, invoice_counter)
        VALUES (NULL, ${gstin}, ${d.legalName}, ${d.tradeName}, ${d.address}, ${state}, ${state}, ${d.gstRate}, ${d.sacCode}, ${d.invoicePrefix}, 0)`);
    }
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.UPDATE as never, entityType: "platform_tax_settings", entityId: before?.id ?? 0,
      oldValue: before ? presentTax(before) ?? undefined : undefined, newValue: { ...d, gstin } });
    res.json({ success: true, settings: presentTax(await platformGst()) });
  });

  app.get("/api/admin/tax-invoices", ...admin, async (req: Request, res: Response) => {
    const q = String(req.query.q ?? "").trim().slice(0, 60);
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const list = rows<InvoiceRow & { business_name: string }>(await db.execute(sql`
      SELECT i.*, o.name AS business_name FROM invoices i LEFT JOIN organizations o ON o.id = i.organization_id
      WHERE i.recharge_request_id IS NOT NULL ${q ? sql`AND (i.invoice_number ILIKE ${like} OR o.name ILIKE ${like} OR i.payment_reference ILIKE ${like})` : sql``}
      ORDER BY i.created_at DESC, i.id DESC LIMIT 300`));
    const [m] = rows<{ missing: number }>(await db.execute(sql`
      SELECT count(*)::int AS missing FROM business_recharge_requests r
      WHERE r.status = 'approved' AND r.partner_id IS NULL AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.recharge_request_id = r.id)`));
    const [t] = rows<{ taxable: string; tax: string; total: string }>(await db.execute(sql`
      SELECT coalesce(sum(taxable_amount_paise), 0)::bigint AS taxable, coalesce(sum(total_tax_paise), 0)::bigint AS tax, coalesce(sum(total_amount_paise), 0)::bigint AS total
      FROM invoices WHERE recharge_request_id IS NOT NULL AND created_at > now() - interval '30 days'`));
    res.json({ success: true, invoices: list.map(presentInvoice), missing: m?.missing ?? 0, settingsReady: !!(await platformGst()),
      last30d: { taxablePaise: Number(t.taxable), taxPaise: Number(t.tax), totalPaise: Number(t.total) } });
  });

  app.post("/api/admin/tax-invoices/issue-missing", ...admin, async (req: Request, res: Response) => {
    if (!(await platformGst())) return res.status(400).json({ success: false, error: "Fill NeuraTalk's GST details first." });
    const pending = rows<{ id: number }>(await db.execute(sql`
      SELECT r.id FROM business_recharge_requests r WHERE r.status = 'approved' AND r.partner_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.recharge_request_id = r.id) ORDER BY r.decided_at, r.id LIMIT 200`));
    let issued = 0;
    for (const p of pending) if (await issueTopUpInvoiceQuietly(p.id)) issued++;
    await createAuditLog({ userId: req.user!.id, action: AUDIT_ACTION.CREATE as never, entityType: "tax_invoices", entityId: 0, newValue: { issued } });
    res.json({ success: true, issued, failed: pending.length - issued });
  });

  app.get("/api/admin/tax-invoices/:invoiceId/link", ...admin, async (req: Request, res: Response) => {
    res.json({ success: true, url: invoiceLink(Number(req.params.invoiceId)), expiresInMinutes: LINK_MINUTES });
  });

  app.get("/api/admin/tax-invoices.csv", ...admin, async (_req: Request, res: Response) => {
    const list = rows<InvoiceRow & { business_name: string }>(await db.execute(sql`
      SELECT i.*, o.name AS business_name FROM invoices i LEFT JOIN organizations o ON o.id = i.organization_id
      WHERE i.recharge_request_id IS NOT NULL AND i.created_at > now() - interval '400 days' ORDER BY i.created_at, i.id`));
    const cell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const r2 = (p: number | null) => ((p ?? 0) / 100).toFixed(2);
    const out = [["Invoice no", "Date", "Type", "Business", "Customer GSTIN", "Place of supply", "Taxable", "CGST", "SGST", "IGST", "Total", "Payment ref"].join(",")];
    for (const i of list) out.push([i.invoice_number, istDate(i.created_at), i.document_type, i.business_name ?? i.customer_name, i.customer_gstin, i.place_of_supply,
      r2(i.taxable_amount_paise), r2(i.cgst_paise), r2(i.sgst_paise), r2(i.igst_paise), r2(i.total_amount_paise), i.payment_reference].map(cell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="neuratalk-invoices-${financialYear()}.csv"`);
    res.send(out.join("\n"));
  });
}
