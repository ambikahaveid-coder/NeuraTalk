/**
 * INVOICE GENERATION SERVICE
 * 
 * GST-compliant invoice generation with PDF support.
 * 
 * FEATURES:
 * - Unique invoice number generation
 * - GST calculation (CGST/SGST/IGST)
 * - Line items with HSN codes
 * - PDF generation
 * - Storage integration
 */

import { db } from "./db";
import {
  invoices, invoiceLineItems, gstSettings, subscriptions, usageRecords,
  organizations, users, billingPlans,
  INVOICE_STATUS, type Invoice, type InvoiceLineItem
} from "@shared/schema";
import { eq, sql, and, gte, lte } from "drizzle-orm";
import { logger } from "./observability";
import { nextInvoiceNumber, renderTaxInvoiceHtml } from "./modules/billing/tax-invoices";

// ============================================================================
// TYPES
// ============================================================================

interface CreateInvoiceParams {
  userId?: number;
  organizationId?: number;
  subscriptionId?: number;
  periodStart: Date;
  periodEnd: Date;
  lineItems: {
    description: string;
    quantity: number;
    unitPricePaise: number;
    hsnCode?: string;
    usageRecordId?: number;
    planId?: number;
  }[];
  notes?: string;
}

interface InvoiceResult {
  success: boolean;
  invoice?: Invoice;
  message?: string;
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Get platform GST settings
 */
async function getPlatformGstSettings() {
  const [settings] = await db.select()
    .from(gstSettings)
    .where(sql`${gstSettings.organizationId} IS NULL`);
  return settings;
}

/**
 * Get organization GST settings
 */
async function getOrgGstSettings(organizationId: number) {
  const [settings] = await db.select()
    .from(gstSettings)
    .where(eq(gstSettings.organizationId, organizationId));
  return settings;
}

/**
 * Generate next invoice number
 */
async function getNextInvoiceNumber(): Promise<string> {
  // One shared, race-free series per financial year (max 16 characters, GST rule 46).
  return nextInvoiceNumber();
}

/**
 * Calculate GST amounts
 */
function calculateGst(
  taxableAmountPaise: number,
  gstPercentage: number,
  isInterState: boolean
): { cgst: number; sgst: number; igst: number; totalTax: number } {
  const totalTax = Math.round((taxableAmountPaise * gstPercentage) / 100);
  
  if (isInterState) {
    return { cgst: 0, sgst: 0, igst: totalTax, totalTax };
  }
  
  const halfTax = Math.round(totalTax / 2);
  return { cgst: halfTax, sgst: halfTax, igst: 0, totalTax };
}

/**
 * Format price for display
 */
export function formatPricePaise(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

/**
 * Format date for invoice
 */
function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

// ============================================================================
// INVOICE GENERATION
// ============================================================================

/**
 * Create a new invoice
 */
export async function createInvoice(params: CreateInvoiceParams): Promise<InvoiceResult> {
  try {
    const { userId, organizationId, subscriptionId, periodStart, periodEnd, lineItems, notes } = params;

    if (!userId && !organizationId) {
      return { success: false, message: "Either userId or organizationId is required" };
    }

    if (lineItems.length === 0) {
      return { success: false, message: "At least one line item is required" };
    }

    // Get platform GST settings
    const platformGst = await getPlatformGstSettings();
    if (!platformGst) {
      return { success: false, message: "Platform GST settings not configured" };
    }

    // Get customer details
    let customerName = "";
    let customerEmail: string | null = null;
    let customerPhone: string | null = null;
    let customerGstin: string | null = null;
    let customerAddress: string | null = null;
    let customerStateCode: string | null = null;

    if (organizationId) {
      const [org] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
      if (org) {
        customerName = org.name;
        customerEmail = org.email;
        customerPhone = org.phone;
        customerAddress = org.address;
        
        // Get org GST settings
        const orgGst = await getOrgGstSettings(organizationId);
        if (orgGst) {
          customerGstin = orgGst.gstin;
          customerStateCode = orgGst.stateCode;
        }
      }
    } else if (userId) {
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      if (user) {
        customerName = user.username;
        customerEmail = user.email;
        customerPhone = user.phone;
      }
    }

    if (!customerName) {
      return { success: false, message: "Customer not found" };
    }

    // Calculate totals
    let subtotalPaise = 0;
    for (const item of lineItems) {
      subtotalPaise += item.quantity * item.unitPricePaise;
    }

    const discountPaise = 0; // Future: Add discount support
    const taxableAmountPaise = subtotalPaise - discountPaise;
    
    // Determine if inter-state (different state codes)
    const isInterState = customerStateCode !== null && 
                         platformGst.stateCode !== null && 
                         customerStateCode !== platformGst.stateCode;

    const gstPercentage = platformGst.defaultGstRate || 18;
    const { cgst, sgst, igst, totalTax } = calculateGst(taxableAmountPaise, gstPercentage, isInterState);

    const totalAmountPaise = taxableAmountPaise + totalTax;

    // Generate invoice number
    const invoiceNumber = await getNextInvoiceNumber();

    // Calculate due date (15 days from now)
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 15);

    // Create invoice
    const [invoice] = await db.insert(invoices).values({
      invoiceNumber,
      userId,
      organizationId,
      subscriptionId,
      periodStart,
      periodEnd,
      subtotalPaise,
      discountPaise,
      taxableAmountPaise,
      cgstPaise: cgst,
      sgstPaise: sgst,
      igstPaise: igst,
      totalTaxPaise: totalTax,
      totalAmountPaise,
      currency: "INR",
      gstPercentage,
      placeOfSupply: platformGst.placeOfSupply,
      isInterState,
      customerName,
      customerEmail,
      customerPhone,
      customerGstin,
      customerAddress,
      sellerName: platformGst.legalName,
      sellerGstin: platformGst.gstin,
      sellerAddress: platformGst.registeredAddress,
      status: "pending",
      dueDate,
      notes,
    }).returning();

    // Create line items
    for (const item of lineItems) {
      await db.insert(invoiceLineItems).values({
        invoiceId: invoice.id,
        description: item.description,
        quantity: item.quantity,
        unitPricePaise: item.unitPricePaise,
        totalPaise: item.quantity * item.unitPricePaise,
        usageRecordId: item.usageRecordId,
        planId: item.planId,
        hsnCode: item.hsnCode || platformGst.hsnCode,
      });
    }

    logger.info("Invoice", `Invoice created: ${invoiceNumber} for ${customerName}`);

    return { success: true, invoice };
  } catch (err) {
    logger.error("Invoice", "Failed to create invoice", err as Error);
    return { success: false, message: "Failed to create invoice" };
  }
}

/**
 * Create invoice for subscription purchase
 */
export async function createSubscriptionInvoice(subscriptionId: number): Promise<InvoiceResult> {
  try {
    // Get subscription with plan
    const [subscription] = await db.select({
      subscription: subscriptions,
      plan: billingPlans,
    })
      .from(subscriptions)
      .innerJoin(billingPlans, eq(subscriptions.planId, billingPlans.id))
      .where(eq(subscriptions.id, subscriptionId));

    if (!subscription) {
      return { success: false, message: "Subscription not found" };
    }

    const { subscription: sub, plan } = subscription;

    return createInvoice({
      userId: sub.userId || undefined,
      organizationId: sub.organizationId || undefined,
      subscriptionId: sub.id,
      periodStart: sub.startDate!,
      periodEnd: sub.endDate!,
      lineItems: [
        {
          description: `${plan.name} - ${plan.duration} subscription`,
          quantity: 1,
          unitPricePaise: plan.priceInPaise,
          planId: plan.id,
        },
      ],
    });
  } catch (err) {
    logger.error("Invoice", "Failed to create subscription invoice", err as Error);
    return { success: false, message: "Failed to create subscription invoice" };
  }
}

/**
 * Create invoice for postpaid usage
 */
export async function createUsageInvoice(
  organizationId: number,
  periodStart: Date,
  periodEnd: Date
): Promise<InvoiceResult> {
  try {
    // Get unbilled usage records
    const usageItems = await db.select()
      .from(usageRecords)
      .where(and(
        eq(usageRecords.organizationId, organizationId),
        eq(usageRecords.billed, false),
        gte(usageRecords.usageDate, periodStart),
        lte(usageRecords.usageDate, periodEnd)
      ));

    if (usageItems.length === 0) {
      return { success: false, message: "No unbilled usage found" };
    }

    // Create line items from usage
    const lineItems = usageItems.map(usage => {
      const billingSnapshot = usage.billingSnapshot as Record<string, unknown> | null;
      const invoiceableAmountPaise = typeof billingSnapshot?.invoiceableAmountPaise === "number"
        ? Math.max(0, billingSnapshot.invoiceableAmountPaise)
        : Math.max(0, usage.totalCostPaise || 0);

      return {
      description: `${usage.callType || "voice"} usage - ${usage.minutesConsumed} minutes (${formatDate(usage.usageDate!)})`,
      quantity: 1,
      unitPricePaise: invoiceableAmountPaise,
      usageRecordId: usage.id,
      };
    });

    const result = await createInvoice({
      organizationId,
      periodStart,
      periodEnd,
      lineItems,
    });

    // Mark usage as billed
    if (result.success && result.invoice) {
      for (const usage of usageItems) {
        await db.update(usageRecords)
          .set({ 
            billed: true, 
            invoiceId: result.invoice.id 
          })
          .where(eq(usageRecords.id, usage.id));
      }
    }

    return result;
  } catch (err) {
    logger.error("Invoice", "Failed to create usage invoice", err as Error);
    return { success: false, message: "Failed to create usage invoice" };
  }
}

/**
 * Mark invoice as paid
 */
export async function markInvoicePaid(invoiceId: number, paymentId?: number): Promise<InvoiceResult> {
  try {
    const [invoice] = await db.update(invoices)
      .set({
        status: "paid",
        paidAt: new Date(),
        paymentId,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, invoiceId))
      .returning();

    logger.info("Invoice", `Invoice marked paid: ${invoice.invoiceNumber}`);

    return { success: true, invoice };
  } catch (err) {
    logger.error("Invoice", "Failed to mark invoice paid", err as Error);
    return { success: false, message: "Failed to mark invoice paid" };
  }
}

// ============================================================================
// PDF GENERATION
// ============================================================================

/**
 * Generate HTML for invoice (can be converted to PDF)
 */
export async function generateInvoiceHtml(invoiceId: number): Promise<string | null> {
  // Same escaped, GST-format document everywhere.
  return renderTaxInvoiceHtml(invoiceId);
}
