/**
 * B2B ROUTES
 * 
 * WHY THIS EXISTS:
 * Handles all B2B-specific functionality including:
 * - Company signup and onboarding
 * - OTP authentication
 * - Super Admin controls
 * - Agent/team management
 * - Credit management
 */

import type { Express } from "express";
import { db } from "./db";
import {
  users,
  organizations,
  orgMembers,
  platformSettings,
  billingPlans,
  subscriptions,
  bridgedCalls,
  callQueues,
  queuedCalls,
  QUEUED_CALL_STATUS,
  billingLedgerEntries,
  enterpriseApiKeys,
} from "@shared/schema";
import { existingAccountSignupRefusal } from "./company-signup-guard";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { normalizePhoneForIndia } from "@shared/phone";
import { storage } from "./storage";
import {
  loadUser,
  requireAuth,
  requireSuperAdmin,
  requireCompanyAdminOrAbove,
  requireApprovedCompany,
  invalidateAllSessionsForUser,
} from "./role-middleware";
import { logger } from "./observability";
import { AuditHelpers } from "./audit";
import { parseAllowedIps } from "./api-key-auth";
import { BillingEngine } from "./billing-engine";
import { getOrganizationBillingSnapshot } from "./organization-billing";
import { requireActiveSubscription, warnLowBalance } from "./usage-enforcement";
import * as callService from "./modules/calls/service";
import { buildUnifiedSessionFromInitiateResponse } from "./modules/calls/session-view";
import { getSmartCall, routeToSkillAgent } from "./modules/calls/smart-router";
import { assignQueuedCallToAgent } from "./modules/calls/queue-service";
import {
  mapStoredStatusToOrgState,
  ORG_STATE,
  suspendOrganization,
  reactivateOrganization,
  deactivateOrganization,
} from "./modules/b2b-admin/org-lifecycle";

// ============================================================================
// SCHEMAS
// ============================================================================

const companySignupSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  phone: z.string().optional(),
  industry: z.string().optional(),
  website: z.string().optional(),
  primaryLanguage: z.string().default("en"),
  adminName: z.string().min(2),
});

const addAgentSchema = z.object({
  email: z.string().email().optional(),
  phone: z.string().optional(),
  name: z.string().min(2),
  role: z.enum(["agent", "company_admin"]).default("agent"),
});

const updateAgentStatusSchema = z.object({
  isActive: z.boolean(),
});

const createCompanySchema = z.object({
  companyName: z.string().min(2, "Company name required"),
  industry: z.string().optional(),
  website: z.string().optional(),
  companyEmail: z.string().email().optional(),
  companyPhone: z.string().optional(),
  plan: z.enum(["free", "pro", "enterprise"]).default("free"),
  adminEmail: z.string().email().optional(),
  adminPhone: z.string().optional(),
  adminName: z.string().min(2, "Admin name required"),
  autoApprove: z.boolean().default(true),
  initialWalletRupees: z.number().min(0).default(0),
  // Required for any opening balance: the UTR / invoice of the money received.
  paymentReference: z.string().trim().max(80).optional(),
}).refine(data => data.adminEmail || data.adminPhone, {
  message: "Admin email or phone required",
});

const b2bOutboundCallSchema = z.object({
  calleeIdentifier: z.string().min(3, "Callee identifier required"),
  callType: z.enum(["voice", "video"]).default("voice"),
  agentUserId: z.number().int().positive().optional(),
  myLanguage: z.string().min(2).max(16).optional().default("auto"),
  theirLanguage: z.string().min(2).max(16).optional().default("auto"),
  translationMode: z.enum(["off", "subtitles", "voice"]).optional().default("voice"),
  transportPreference: z.enum(["app_to_app", "app_to_pstn", "auto"]).optional().default("auto"),
  enableRecording: z.boolean().optional().default(false),
  enableLipsync: z.boolean().optional().default(false),
});

/** Opening balance only for money actually received (pay first): needs a payment reference. */
function toOpeningBalancePaise(input: { initialWalletRupees?: number; paymentReference?: string }): number {
  const rupees = input.initialWalletRupees ?? 0;
  if (!paymentReferenceOf(input)) return 0;
  return Math.max(0, Math.round(rupees * 100));
}

/** UTR / invoice / receipt number of a real payment; 4-80 characters. */
export function paymentReferenceOf(input: { paymentReference?: unknown } | null | undefined): string | null {
  const reference = String(input?.paymentReference ?? "").trim();
  return reference.length >= 4 && reference.length <= 80 ? reference : null;
}

async function getDefaultB2BPlan() {
  const [plan] = await db.select()
    .from(billingPlans)
    .where(and(
      eq(billingPlans.planType, "b2b"),
      eq(billingPlans.isEnabled, true),
    ))
    .orderBy(desc(billingPlans.isDefault), billingPlans.displayOrder, billingPlans.priceInPaise)
    .limit(1);

  return plan ?? null;
}

export async function ensureOrganizationBillingReady(
  organizationId: number,
  actorUserId: number,
  openingBalancePaise = 0,
  paymentNote: string | null = null,
) {
  const [existingSubscription] = await db.select()
    .from(subscriptions)
    .where(and(
      eq(subscriptions.organizationId, organizationId),
      eq(subscriptions.status, "active"),
    ))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  let activeSubscription = existingSubscription ?? null;
  const defaultPlan = activeSubscription
    ? await db.query.billingPlans.findFirst({ where: eq(billingPlans.id, activeSubscription.planId) })
    : await getDefaultB2BPlan();

  if (!activeSubscription && defaultPlan) {
    const now = new Date();
    const endDate = new Date(now);
    endDate.setDate(endDate.getDate() + Math.max(1, defaultPlan.durationDays || 30));

    [activeSubscription] = await db.insert(subscriptions).values({
      organizationId,
      planId: defaultPlan.id,
      status: "active",
      billingModel: defaultPlan.billingModel || "prepaid",
      startDate: now,
      endDate,
      // Nothing is free for companies: they use services from their paid wallet balance.
      minutesRemaining: 0,
      autoRenew: false,
      currentUsage: 0,
    }).returning();
  }

  await BillingEngine.ensureOrganizationBillingAccount(organizationId);

  if (defaultPlan) {
    await BillingEngine.assignPlanToOrganization({
      organizationId,
      assignedPlanId: defaultPlan.id,
      billingType: (defaultPlan.billingModel || "prepaid") as "prepaid" | "postpaid" | "hybrid",
    });
  }

  if (openingBalancePaise > 0) {
    await BillingEngine.adjustOrganizationBalance({
      organizationId,
      amountPaise: openingBalancePaise,
      type: "wallet_credit",
      actorUserId,
      description: paymentNote ? `Opening balance, paid: ${paymentNote}` : "Organization onboarding balance",
    });
  }

  return getOrganizationBillingSnapshot(organizationId);
}

async function getOrganizationSubscription(organizationId: number) {
  const [row] = await db.select({
    subscriptionId: subscriptions.id,
    planId: subscriptions.planId,
    status: subscriptions.status,
    billingModel: subscriptions.billingModel,
    endDate: subscriptions.endDate,
    planName: billingPlans.name,
  })
    .from(subscriptions)
    .leftJoin(billingPlans, eq(subscriptions.planId, billingPlans.id))
    .where(and(
      eq(subscriptions.organizationId, organizationId),
      eq(subscriptions.status, "active"),
    ))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  return row ?? null;
}

async function getOrganizationWalletLedger(organizationId: number, limit = 50) {
  return db.select()
    .from(billingLedgerEntries)
    .where(eq(billingLedgerEntries.organizationId, organizationId))
    .orderBy(desc(billingLedgerEntries.createdAt))
    .limit(limit);
}

function safeAverageDuration(seconds: number, count: number): string {
  if (!count || seconds <= 0) return "0:00";
  const avg = Math.round(seconds / count);
  const mins = Math.floor(avg / 60);
  const secs = avg % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

async function getAgentStatusRows(organizationId: number) {
  const members = await db.query.orgMembers.findMany({
    where: eq(orgMembers.organizationId, organizationId),
    with: { user: true },
  });

  const activeSmartCalls = await callService.listSmartActiveCalls();
  const activeOrgCalls = activeSmartCalls.filter((call) => {
    const orgIds = [call.callerOrganizationId, call.calleeOrganizationId].filter(
      (value): value is number => typeof value === "number" && Number.isFinite(value),
    );
    return orgIds.includes(organizationId);
  });

  const recentSmartCalls = await Promise.all(
    members.map(async (member) => ({
      member,
      calls: await callService.listSmartCallsForUser(String(member.user.id)).catch(() => []),
    })),
  );

  return members.map((member) => {
    const userId = String(member.user.id);
    const currentCall = activeOrgCalls.find((call) => call.callerId === userId || call.calleeUserId === userId);
    const userRecentCalls = recentSmartCalls.find((entry) => entry.member.user.id === member.user.id)?.calls || [];
    const completedToday = userRecentCalls.filter((call) => {
      const endedAt = call.endedAt ? Date.parse(call.endedAt) : NaN;
      if (!Number.isFinite(endedAt)) return false;
      const ended = new Date(endedAt);
      const now = new Date();
      return ended.toDateString() === now.toDateString();
    });
    const totalDuration = completedToday.reduce((sum, call) => {
      if (!call.connectedAt || !call.endedAt) return sum;
      const startedAt = Date.parse(call.connectedAt);
      const endedAt = Date.parse(call.endedAt);
      if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt <= startedAt) return sum;
      return sum + Math.round((endedAt - startedAt) / 1000);
    }, 0);

    return {
      id: member.user.id,
      username: member.user.username,
      email: member.user.email,
      phone: member.user.phone,
      role: member.user.role,
      memberRole: member.memberRole,
      // Already loaded by the orgMembers query above -- was never projected
      // into the response, so the Team UI had no way to show a member's
      // current Business-platform permission grants (server/business-rbac-routes.ts).
      // Read-only exposure of existing data; no new query, no new write path.
      permissions: (member.permissions as string[] | null) ?? [],
      isActive: member.user.isActive,
      isOnline: member.user.isActive,
      isOnCall: !!currentCall,
      callsToday: completedToday.length,
      avgHandleTime: safeAverageDuration(totalDuration, completedToday.length),
      currentCall: currentCall ? {
        customer: currentCall.calleeUserId === userId ? (currentCall.callerNumber || currentCall.callerId) : currentCall.calleeIdentifier,
        language: currentCall.calleeUserId === userId ? currentCall.callerLanguage : (currentCall.calleeLanguage || "auto"),
        duration: currentCall.connectedAt
          ? Math.max(0, Math.round((Date.now() - Date.parse(currentCall.connectedAt)) / 1000))
          : 0,
      } : null,
    };
  });
}

async function endActiveCallsForUser(userId: number, actorUserId: number, reason: string) {
  const userIdString = String(userId);
  const calls = await callService.listSmartCallsForUser(userIdString).catch((error) => {
    logger.warn("B2BRoutes", "Failed to list active calls during user deactivation", {
      userId,
      actorUserId,
      error: String(error),
    });
    return [];
  });

  const activeCalls = calls.filter((call) => {
    if (!call.callId) return false;
    if (call.status === "ended" || call.status === "failed" || call.status === "cancelled") return false;
    return !call.endedAt;
  });

  if (activeCalls.length === 0) {
    return { activeCallIds: [] as string[] };
  }

  const activeCallIds = activeCalls.map((call) => call.callId);
  const teardownResults = await Promise.allSettled(
    activeCallIds.map((callId) => callService.endCallById(callId, reason)),
  );

  const failedTeardowns = teardownResults
    .map((result, index) => ({ result, callId: activeCallIds[index] }))
    .filter((entry) => entry.result.status === "rejected");

  if (failedTeardowns.length > 0) {
    logger.warn("B2BRoutes", "Failed to end one or more active calls during user deactivation", {
      userId,
      actorUserId,
      callIds: failedTeardowns.map((entry) => entry.callId),
      failures: failedTeardowns.map((entry) => String((entry.result as PromiseRejectedResult).reason)),
    });
  } else {
    logger.info("B2BRoutes", "Ended active calls during user deactivation", {
      userId,
      actorUserId,
      callIds: activeCallIds,
      reason,
    });
  }

  return { activeCallIds };
}

function buildTranslationRouteSnapshot() {
  const azureKey = process.env.AZURE_SPEECH_KEY;
  const azureRegion = process.env.AZURE_SPEECH_REGION;
  const elevenLabsKey = process.env.ELEVEN_LABS_API_KEY || process.env.ELEVENLABS_API_KEY;
  const livekitUrl = process.env.LIVEKIT_URL;
  const livekitApiKey = process.env.LIVEKIT_API_KEY;
  const msg91Key = process.env.MSG91_AUTH_KEY;

  const routes = [
    {
      id: "azure",
      name: "Azure Cognitive Services",
      sourceLanguage: "Multi",
      targetLanguage: "Multi",
      status: azureKey && azureRegion ? "active" : "offline",
      latency: azureKey && azureRegion ? 130 : 0,
      issue: azureKey && azureRegion ? null : "Missing Azure speech credentials",
    },
    {
      id: "elevenlabs",
      name: "ElevenLabs TTS",
      sourceLanguage: "Text",
      targetLanguage: "Audio",
      status: elevenLabsKey ? "active" : "offline",
      latency: elevenLabsKey ? 900 : 0,
      issue: elevenLabsKey ? null : "Missing ElevenLabs API key",
    },
    {
      id: "lingva",
      name: "Lingva Translation Fallback",
      sourceLanguage: "Multi",
      targetLanguage: "Multi",
      status: azureKey && azureRegion ? "degraded" : "active",
      latency: azureKey && azureRegion ? 2500 : 2300,
      issue: azureKey && azureRegion
        ? "Fallback-only route with higher latency"
        : "Primary translation provider offline; fallback route carrying production load",
    },
    {
      id: "webrtc",
      name: "LiveKit WebRTC Gateway",
      sourceLanguage: "Audio",
      targetLanguage: "Audio",
      status: livekitUrl && livekitApiKey ? "active" : "offline",
      latency: livekitUrl && livekitApiKey ? 50 : 0,
      issue: livekitUrl && livekitApiKey ? null : "Missing LiveKit signaling configuration",
    },
    {
      id: "pstn",
      name: "PSTN Bridge",
      sourceLanguage: "Audio",
      targetLanguage: "Phone",
      status: msg91Key ? "active" : "offline",
      latency: msg91Key ? 400 : 0,
      issue: msg91Key ? null : "Missing PSTN bridge credentials",
    },
  ] as const;

  const active = routes.filter((route) => route.status === "active").length;
  const degraded = routes.filter((route) => route.status === "degraded").length;
  const offline = routes.filter((route) => route.status === "offline").length;

  return {
    routes,
    summary: {
      total: routes.length,
      active,
      degraded,
      offline,
      status: offline > 0 ? (active > 0 ? "degraded" : "offline") : degraded > 0 ? "degraded" : "healthy",
    },
  };
}

// ============================================================================
// ROUTE REGISTRATION
// ============================================================================

export function registerB2BRoutes(app: Express): void {
  // Apply auth middleware to all routes
  app.use(loadUser);

  // Auth endpoints (OTP request/verify, logout) are in server/modules/auth.


  // ========================================================================
  // COMPANY SIGNUP & ONBOARDING
  // ========================================================================

  /**
   * Company signup - creates pending company
   * Handles both new users and existing users (from OTP verification)
   */
  app.post("/api/companies/signup", async (req, res) => {
    try {
      const input = companySignupSchema.parse(req.body);
      
      // Generate slug
      const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      
      // Check if slug exists
      const existing = await db.query.organizations.findFirst({
        where: eq(organizations.slug, slug),
      });
      
      if (existing) {
        return res.status(400).json({
          success: false,
          message: "A company with this name already exists"
        });
      }

      // Checked before anything is written. Without it, anyone could submit
      // another user's email and overwrite their role, organization and
      // username (super admins included).
      const existingUser = await db.query.users.findFirst({
        where: eq(users.email, input.email),
      });
      const refusal = existingAccountSignupRefusal(existingUser, (req as any).user?.id);
      if (refusal) {
        return res.status(409).json({ success: false, message: refusal });
      }

      // Create company in pending status
      const [company] = await db.insert(organizations).values({
        name: input.name,
        slug,
        email: input.email,
        phone: input.phone,
        industry: input.industry,
        website: input.website,
        primaryLanguage: input.primaryLanguage,
        status: "pending",
        plan: "free",
      }).returning();

      let adminUser;
      
      // Use adminName for display, generate unique username for system
      const displayUsername = input.adminName || `${slug}_admin`;
      const uniqueUsername = `${displayUsername.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`;
      
      if (existingUser) {
        // Update existing user to company_admin with the submitted admin name
        const [updated] = await db.update(users)
          .set({
            role: "company_admin",
            organizationId: company.id,
            username: uniqueUsername, // Use the admin name as username
          })
          .where(eq(users.id, existingUser.id))
          .returning();
        adminUser = updated;
      } else {
        // Create new admin user with the submitted admin name
        const [created] = await db.insert(users).values({
          username: uniqueUsername,
          email: input.email,
          role: "company_admin",
          organizationId: company.id,
        }).returning();
        adminUser = created;
      }

      // Add as owner
      await db.insert(orgMembers).values({
        organizationId: company.id,
        userId: adminUser.id,
        memberRole: "owner",
      });

      logger.info("B2BRoutes", "Company signup completed", {
        companyId: company.id,
        companyName: input.name,
        existingUser: !!existingUser,
      });

      res.status(201).json({
        success: true,
        message: "Company registered! Please wait for approval.",
        company: {
          id: company.id,
          name: company.name,
          status: company.status,
        },
        user: {
          id: adminUser.id,
          username: adminUser.username,
          email: adminUser.email,
          role: adminUser.role,
          organizationId: adminUser.organizationId,
        },
      });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ success: false, message: err.errors[0].message });
      }
      logger.error("B2BRoutes", "Company signup failed", err as Error);
      res.status(500).json({ success: false, message: "Something went wrong" });
    }
  });

  // ========================================================================
  // SUPER ADMIN ROUTES
  // ========================================================================

  /**
   * Get all companies (Super Admin)
   */
  app.get("/api/admin/companies", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companies = await db.query.organizations.findMany({
        orderBy: [desc(organizations.createdAt)],
      });

      // 10 companies at a time: with hundreds of companies, firing every
      // billing lookup at once would exhaust the database connection pool.
      const companiesWithBilling: any[] = [];
      for (let i = 0; i < companies.length; i += 10) {
        companiesWithBilling.push(...await Promise.all(companies.slice(i, i + 10).map(async (company) => {
        const billing = await getOrganizationBillingSnapshot(company.id);
        const subscription = await getOrganizationSubscription(company.id);

        return {
          ...company,
          contactEmail: company.email,
          billing,
          account: billing ? {
            billingType: billing.billingType,
            walletBalancePaise: billing.walletBalancePaise,
            availableWalletPaise: billing.availableWalletPaise,
            lockedBalancePaise: billing.lockedBalancePaise,
            includedSecondsRemaining: billing.includedSecondsRemaining,
            includedCreditsRemainingPaise: billing.includedCreditsRemainingPaise,
            outstandingPostpaidPaise: billing.outstandingPostpaidPaise,
            creditLimitPaise: billing.creditLimitPaise,
            canUsePaidServices: billing.canUsePaidServices,
          } : null,
          activeSubscription: subscription,
        };
      })));
      }

      res.json({ success: true, companies: companiesWithBilling });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch companies", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch companies" });
    }
  });

  app.post("/api/admin/companies", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const validation = createCompanySchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({ 
          success: false, 
          message: validation.error.errors[0].message,
          errors: validation.error.errors 
        });
      }

      const data = validation.data;
      if (data.initialWalletRupees > 0 && !paymentReferenceOf(data)) {
        return res.status(400).json({
          success: false,
          message: "An opening balance needs the payment reference (UTR, invoice or receipt number) of the money received. Leave it at 0 otherwise.",
        });
      }
      // Same formats login uses: +91XXXXXXXXXX and lower-case email. Without
      // this, "9876543210" never matches the number the admin signs in with.
      if (data.adminPhone) {
        const normalized = normalizePhoneForIndia(data.adminPhone);
        if (!normalized || normalized.replace(/\D/g, "").length < 10) {
          return res.status(400).json({ success: false, message: "Enter a valid admin mobile number" });
        }
        data.adminPhone = normalized;
      }
      if (data.adminEmail) data.adminEmail = data.adminEmail.trim().toLowerCase();

      // Check for existing company email
      if (data.companyEmail) {
        const [existingOrg] = await db.select().from(organizations)
          .where(eq(organizations.email, data.companyEmail));
        if (existingOrg) {
          return res.status(400).json({ success: false, message: "Company email already exists" });
        }
      }

      // The admin may already use NeuraTalk as a person (same phone/email).
      // Only a super admin reaches this route, so that personal account can
      // become the company's admin -- but never an account that already
      // belongs to a company, nor a super admin.
      const byPhone = data.adminPhone ? (await db.select().from(users).where(eq(users.phone, data.adminPhone)))[0] : undefined;
      const byEmail = data.adminEmail ? (await db.select().from(users).where(eq(users.email, data.adminEmail)))[0] : undefined;
      if (byPhone && byEmail && byPhone.id !== byEmail.id) {
        return res.status(400).json({ success: false, message: "That phone and that email belong to two different NeuraTalk accounts. Use one of them." });
      }
      const existingAdmin = byPhone ?? byEmail;
      if (existingAdmin) {
        const role = String(existingAdmin.role ?? "");
        if (existingAdmin.organizationId || !["consumer", "user", ""].includes(role)) {
          return res.status(400).json({
            success: false,
            message: role === "super_admin"
              ? "That is a NeuraTalk super admin account. Use a different number for the company admin."
              : "That number/email is already the admin or staff of another company.",
          });
        }
      }

      // Generate unique slug
      const baseSlug = data.companyName.toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const uniqueSlug = `${baseSlug}-${Date.now().toString(36)}`;

      // Create organization
      const [newOrg] = await db.insert(organizations).values({
        name: data.companyName,
        slug: uniqueSlug,
        email: data.companyEmail,
        phone: data.companyPhone,
        industry: data.industry,
        website: data.website,
        plan: data.plan,
        status: data.autoApprove ? "approved" : "pending",
        isActive: data.autoApprove,
        approvedAt: data.autoApprove ? new Date() : null,
        approvedBy: data.autoApprove ? req.user!.id : null,
        // Created and checked by a super admin: verified from the start.
        verifiedAt: data.autoApprove ? new Date() : null,
        verifiedBy: data.autoApprove ? req.user!.id : null,
      }).returning();

      // Create company admin user
      const normalizedAdminName = data.adminName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      const [adminUser] = existingAdmin
        // Their personal chats, calls and contacts stay; they also run the company now.
        ? await db.update(users).set({
            role: "company_admin",
            organizationId: newOrg.id,
            ...(data.adminEmail && !existingAdmin.email ? { email: data.adminEmail } : {}),
            ...(data.adminPhone && !existingAdmin.phone ? { phone: data.adminPhone } : {}),
          }).where(eq(users.id, existingAdmin.id)).returning()
        : await db.insert(users).values({
            email: data.adminEmail,
            phone: data.adminPhone,
            username: `${normalizedAdminName || "company_admin"}_${Date.now().toString(36)}`,
            role: "company_admin",
            organizationId: newOrg.id,
          }).returning();

      // The owner gets the full Business toolset (customers, templates,
      // broadcasts, codes) -- nobody else is there to switch it on.
      const { GRANTABLE_BUSINESS_PERMISSIONS } = await import("./business-rbac-routes");
      await db.insert(orgMembers).values({
        organizationId: newOrg.id,
        userId: adminUser.id,
        memberRole: "owner",
        permissions: GRANTABLE_BUSINESS_PERMISSIONS,
      });

      const billing = data.autoApprove
        ? await ensureOrganizationBillingReady(newOrg.id, req.user!.id, toOpeningBalancePaise(data), paymentReferenceOf(data))
        : null;

      // Audit log
      await AuditHelpers.logCreate(
        req.user!.id,
        "organization",
        newOrg.id,
        { 
          companyName: data.companyName, 
          adminUserId: adminUser.id,
          autoApproved: data.autoApprove,
          plan: data.plan,
        }
      );

      logger.info("B2BRoutes", "Company created by Super Admin", {
        companyId: newOrg.id,
        companyName: data.companyName,
        adminUserId: adminUser.id,
        createdBy: req.user!.id,
      });

      res.status(201).json({ 
        success: true, 
        message: existingAdmin
          ? `Company "${data.companyName}" created. The existing NeuraTalk account is now its admin — they log in with the same number.`
          : `Company "${data.companyName}" created successfully`,
        company: newOrg,
        admin: {
          id: adminUser.id,
          email: adminUser.email,
          phone: adminUser.phone,
          role: adminUser.role,
        },
        billing,
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to create company", err as Error);
      res.status(500).json({ success: false, message: "Failed to create company" });
    }
  });

  /**
   * Approve company (Super Admin)
   */
  app.post("/api/admin/companies/:id/approve", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);

      const [existing] = await db.select().from(organizations).where(eq(organizations.id, companyId));
      if (!existing) {
        return res.status(404).json({ success: false, message: "Company not found" });
      }
      const currentState = mapStoredStatusToOrgState(existing.status, existing.isActive);
      if (currentState !== ORG_STATE.PENDING_APPROVAL) {
        return res.status(409).json({
          success: false,
          message: `Cannot approve a company in state ${currentState}. Only PENDING_APPROVAL companies can be approved.`,
        });
      }

      // Update status
      await db.update(organizations)
        .set({
          status: "approved",
          approvedAt: new Date(),
          approvedBy: req.user!.id,
          isActive: true,
          verifiedAt: new Date(),
          verifiedBy: req.user!.id,
        })
        .where(eq(organizations.id, companyId));

      const billing = await ensureOrganizationBillingReady(companyId, req.user!.id, 0);

      // Audit log
      await AuditHelpers.logCompanyApproval(req.user!.id, companyId, true);

      logger.info("B2BRoutes", "Company approved", {
        companyId,
        approvedBy: req.user!.id,
      });

      res.json({ success: true, message: "Company approved and billing activated", billing });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to approve company", err as Error);
      res.status(500).json({ success: false, message: "Failed to approve company" });
    }
  });

  /**
   * Verified badge (Super Admin): the blue tick customers see next to the
   * business name. Granted after a person has checked the business; can be
   * taken away again without touching whether the business may operate.
   */
  app.post("/api/admin/companies/:id/verify", requireAuth, requireSuperAdmin, async (req, res) => {
    const companyId = parseInt(req.params.id);
    const verified = req.body?.verified !== false;
    try {
      const [updated] = await db.update(organizations)
        .set(verified
          ? { verifiedAt: new Date(), verifiedBy: req.user!.id }
          : { verifiedAt: null, verifiedBy: null })
        .where(eq(organizations.id, companyId))
        .returning({ id: organizations.id, verifiedAt: organizations.verifiedAt });
      if (!updated) return res.status(404).json({ success: false, message: "Company not found" });
      await AuditHelpers.logSettingsChange(req.user!.id, `business_verification:${companyId}`, {}, { verified });
      res.json({ success: true, verified, verifiedAt: updated.verifiedAt });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to change verification", err as Error);
      res.status(500).json({ success: false, message: "Failed to change verification" });
    }
  });

  /**
   * Reject company (Super Admin)
   */
  app.post("/api/admin/companies/:id/reject", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);
      const { reason } = req.body;
      if (!reason || typeof reason !== "string" || !reason.trim()) {
        return res.status(400).json({ success: false, message: "A rejection reason is required" });
      }

      const [existing] = await db.select().from(organizations).where(eq(organizations.id, companyId));
      if (!existing) {
        return res.status(404).json({ success: false, message: "Company not found" });
      }
      const currentState = mapStoredStatusToOrgState(existing.status, existing.isActive);
      if (currentState !== ORG_STATE.PENDING_APPROVAL) {
        return res.status(409).json({
          success: false,
          message: `Cannot reject a company in state ${currentState}. Only PENDING_APPROVAL companies can be rejected.`,
        });
      }

      await db.update(organizations)
        .set({
          status: "rejected",
          rejectedAt: new Date(),
          rejectedBy: req.user!.id,
          rejectionReason: reason,
          isActive: false,
        })
        .where(eq(organizations.id, companyId));

      // Audit log
      await AuditHelpers.logCompanyApproval(req.user!.id, companyId, false, reason);

      logger.info("B2BRoutes", "Company rejected", {
        companyId,
        reason,
      });

      res.json({ success: true, message: "Company rejected" });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to reject company", err as Error);
      res.status(500).json({ success: false, message: "Failed to reject company" });
    }
  });

  /**
   * Suspend company (Super Admin) -- ACTIVE -> SUSPENDED. Reversible via /reactivate.
   */
  app.post("/api/admin/companies/:id/suspend", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);
      const { reason } = req.body;
      if (!reason || typeof reason !== "string" || !reason.trim()) {
        return res.status(400).json({ success: false, message: "A suspension reason is required" });
      }

      const result = await suspendOrganization(companyId, req.user!.id, reason);
      if (!result.ok) {
        if (result.reason === "NOT_FOUND") {
          return res.status(404).json({ success: false, message: "Company not found" });
        }
        return res.status(409).json({
          success: false,
          message: `Cannot suspend a company in state ${result.previousState}. Only ACTIVE companies can be suspended.`,
        });
      }

      logger.info("B2BRoutes", "Company suspended", { companyId, actorUserId: req.user!.id, reason });
      res.json({ success: true, message: "Company suspended", previousState: result.previousState, newState: result.newState });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to suspend company", err as Error);
      res.status(500).json({ success: false, message: "Failed to suspend company" });
    }
  });

  /**
   * Reactivate company (Super Admin) -- SUSPENDED -> ACTIVE.
   */
  app.post("/api/admin/companies/:id/reactivate", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);

      const result = await reactivateOrganization(companyId, req.user!.id);
      if (!result.ok) {
        if (result.reason === "NOT_FOUND") {
          return res.status(404).json({ success: false, message: "Company not found" });
        }
        return res.status(409).json({
          success: false,
          message: `Cannot reactivate a company in state ${result.previousState}. Only SUSPENDED companies can be reactivated.`,
        });
      }

      logger.info("B2BRoutes", "Company reactivated", { companyId, actorUserId: req.user!.id });
      res.json({ success: true, message: "Company reactivated", previousState: result.previousState, newState: result.newState });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to reactivate company", err as Error);
      res.status(500).json({ success: false, message: "Failed to reactivate company" });
    }
  });

  /**
   * Deactivate company (Super Admin) -- ACTIVE -> DEACTIVATED. Terminal in this
   * phase: no route moves a company out of DEACTIVATED. Preserves the row and
   * all financial/audit history -- this is not a delete.
   */
  app.post("/api/admin/companies/:id/deactivate", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);
      const { reason } = req.body;
      if (!reason || typeof reason !== "string" || !reason.trim()) {
        return res.status(400).json({ success: false, message: "A deactivation reason is required" });
      }

      const result = await deactivateOrganization(companyId, req.user!.id, reason);
      if (!result.ok) {
        if (result.reason === "NOT_FOUND") {
          return res.status(404).json({ success: false, message: "Company not found" });
        }
        return res.status(409).json({
          success: false,
          message: `Cannot deactivate a company in state ${result.previousState}. Only ACTIVE companies can be deactivated.`,
        });
      }

      logger.info("B2BRoutes", "Company deactivated", { companyId, actorUserId: req.user!.id, reason });
      res.json({ success: true, message: "Company deactivated", previousState: result.previousState, newState: result.newState });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to deactivate company", err as Error);
      res.status(500).json({ success: false, message: "Failed to deactivate company" });
    }
  });

  /**
   * Adjust company wallet balance (Super Admin)
   */
  app.post("/api/admin/companies/:id/credits", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);
      const { amount } = req.body;
      const note = String(req.body?.reason ?? req.body?.description ?? "").trim().slice(0, 200);
      const paymentReference = paymentReferenceOf(req.body);

      const amountRupees = Number(amount);
      if (!Number.isFinite(companyId) || companyId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid company ID" });
      }
      if (!Number.isFinite(amountRupees) || amountRupees === 0) {
        return res.status(400).json({ success: false, message: "A non-zero amount is required" });
      }
      // Pay first: balance is added only against money actually received.
      if (amountRupees > 0 && !paymentReference) {
        return res.status(400).json({ success: false, message: "Enter the payment reference (UTR, invoice or receipt number) of the money received." });
      }

      const updatedAccount = await BillingEngine.adjustOrganizationBalance({
        organizationId: companyId,
        amountPaise: Math.round(amountRupees * 100),
        type: "manual_adjustment",
        actorUserId: req.user!.id,
        description: amountRupees > 0
          ? `Payment received: ${paymentReference}${note ? ` - ${note}` : ""}`
          : `Deducted by super admin${note ? `: ${note}` : ""}`,
      });

      res.json({
        success: true,
        message: "Wallet balance updated",
        walletBalancePaise: updatedAccount.walletBalancePaise,
        outstandingPostpaidPaise: updatedAccount.outstandingPostpaidPaise,
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to adjust wallet", err as Error);
      res.status(500).json({ success: false, message: "Failed to adjust wallet balance" });
    }
  });

  /**
   * Get platform settings (Super Admin)
   */
  app.get("/api/admin/settings", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const settings = await db.query.platformSettings.findMany();
      // Convert array to key-value object for easy frontend consumption
      const data: Record<string, any> = {};
      for (const s of settings) {
        try { data[s.key] = JSON.parse(String(s.value)); } catch { data[s.key] = s.value; }
      }
      res.json({ success: true, data, settings });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch settings", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch settings" });
    }
  });

  app.put("/api/admin/settings", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const updates = req.body;
      for (const [key, value] of Object.entries(updates)) {
        const stringValue = typeof value === "string" ? value : JSON.stringify(value);
        const [existing] = await db.select().from(platformSettings).where(eq(platformSettings.key, key));
        if (existing) {
          await db.update(platformSettings)
            .set({ value: stringValue, updatedBy: req.user!.id, updatedAt: new Date() })
            .where(eq(platformSettings.key, key));
        } else {
          await db.insert(platformSettings)
            .values({ key, value: stringValue, description: `Setting: ${key}`, updatedBy: req.user!.id });
        }
      }
      res.json({ success: true, message: "Settings updated" });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to update settings", err as Error);
      res.status(500).json({ success: false, message: "Failed to update settings" });
    }
  });

  // ========================================================================
  // COMPANY ADMIN ROUTES
  // ========================================================================

  /**
   * Get company dashboard data
   */
  app.get("/api/company/dashboard", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const company = await db.query.organizations.findFirst({
        where: eq(organizations.id, req.user.organizationId),
      });

      const agents = await db.query.orgMembers.findMany({
        where: eq(orgMembers.organizationId, req.user.organizationId),
        with: { user: true },
      });

      const billing = await getOrganizationBillingSnapshot(req.user.organizationId);

      res.json({
        success: true,
        company,
        agents: agents.map(a => ({
          id: a.user.id,
          username: a.user.username,
          email: a.user.email,
          role: a.memberRole,
        })),
        billing,
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch dashboard", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch dashboard" });
    }
  });

  /**
   * Get company team members (agents)
   */
  app.get("/api/company/agents", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }
      const organizationId = req.user.organizationId;

      res.json({
        success: true,
        agents: await getAgentStatusRows(req.user.organizationId),
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch agents", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch team members" });
    }
  });

  // Alias route for backwards compatibility with /api/b2b prefix
  app.get("/api/b2b/company/agents", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      res.json({
        success: true,
        agents: await getAgentStatusRows(req.user.organizationId),
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch agents", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch team members" });
    }
  });

  /**
   * Add agent to company (main route)
   */
  app.post("/api/company/agents", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const input = addAgentSchema.parse(req.body);
      
      // Check if email already exists
      if (input.email) {
        const existingUser = await db.query.users.findFirst({
          where: eq(users.email, input.email),
        });
        if (existingUser) {
          return res.status(400).json({ 
            success: false, 
            message: "A user with this email already exists" 
          });
        }
      }
      
      // Create team member with specified role
      const rolePrefix = input.role === "company_admin" ? "admin" : "agent";
      const username = input.name.toLowerCase().replace(/\s+/g, '_') + '_' + Date.now().toString(36);
      
      const [teamMember] = await db.insert(users).values({
        username,
        email: input.email,
        phone: input.phone,
        role: input.role,
        organizationId: req.user.organizationId,
      }).returning();

      // Add to org members with appropriate role
      const memberRole = input.role === "company_admin" ? "admin" : "member";
      await db.insert(orgMembers).values({
        organizationId: req.user.organizationId,
        userId: teamMember.id,
        memberRole,
      });

      logger.info("B2BRoutes", "Team member added", {
        memberId: teamMember.id,
        role: input.role,
        companyId: req.user.organizationId,
      });

      res.status(201).json({
        success: true,
        message: `${input.role === "company_admin" ? "Admin" : "Agent"} added successfully`,
        agent: {
          id: teamMember.id,
          username: teamMember.username,
          email: teamMember.email,
          phone: teamMember.phone,
          role: teamMember.role,
        },
      });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ success: false, message: err.errors[0].message });
      }
      logger.error("B2BRoutes", "Failed to add agent", err as Error);
      res.status(500).json({ success: false, message: "Failed to add agent" });
    }
  });

  /**
   * Remove agent from company
   */
  app.delete("/api/company/agents/:agentId", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const agentId = parseInt(req.params.agentId);

      // Verify agent belongs to company
      const agent = await db.query.users.findFirst({
        where: eq(users.id, agentId),
      });

      if (!agent || agent.organizationId !== req.user.organizationId) {
        return res.status(404).json({ success: false, message: "Agent not found" });
      }

      // Remove from org members
      await db.delete(orgMembers).where(
        eq(orgMembers.userId, agentId)
      );

      // Deactivate user
      await db.update(users)
        .set({ isActive: false })
        .where(eq(users.id, agentId));

      const { activeCallIds } = await endActiveCallsForUser(agentId, req.user.id, "USER_DEACTIVATED");
      await invalidateAllSessionsForUser(agentId);

      await AuditHelpers.logUpdate(
        req.user.id,
        "company_agent_removed",
        agentId,
        { isActive: true },
        { isActive: false, activeCallIdsEnded: activeCallIds },
      );

      res.json({
        success: true,
        message: "Agent removed",
        activeCallIdsEnded: activeCallIds,
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to remove agent", err as Error);
      res.status(500).json({ success: false, message: "Failed to remove agent" });
    }
  });

  app.patch("/api/company/agents/:agentId/status", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const agentId = Number.parseInt(req.params.agentId, 10);
      if (!Number.isFinite(agentId)) {
        return res.status(400).json({ success: false, message: "Invalid team member" });
      }

      const parsed = updateAgentStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, message: parsed.error.errors[0]?.message || "Invalid status update" });
      }

      const agent = await db.query.users.findFirst({
        where: eq(users.id, agentId),
      });

      if (!agent || agent.organizationId !== req.user.organizationId) {
        return res.status(404).json({ success: false, message: "Team member not found" });
      }

      if (agent.id === req.user.id && parsed.data.isActive === false) {
        return res.status(400).json({ success: false, message: "You cannot deactivate your own account" });
      }

      await db.update(users)
        .set({ isActive: parsed.data.isActive })
        .where(eq(users.id, agentId));

      let activeCallIdsEnded: string[] = [];
      if (!parsed.data.isActive) {
        const cleanup = await endActiveCallsForUser(agentId, req.user.id, "USER_DEACTIVATED");
        activeCallIdsEnded = cleanup.activeCallIds;
        await invalidateAllSessionsForUser(agentId);
      }

      await AuditHelpers.logUpdate(
        req.user.id,
        "company_agent_status",
        agentId,
        { isActive: agent.isActive },
        { isActive: parsed.data.isActive, activeCallIdsEnded },
      );

      res.json({
        success: true,
        message: parsed.data.isActive ? "Team member reactivated" : "Team member deactivated",
        activeCallIdsEnded,
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to update team member status", err as Error);
      res.status(500).json({ success: false, message: "Failed to update team member status" });
    }
  });

  /**
   * Get company wallet ledger
   */
  app.get("/api/company/credits", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const billing = await getOrganizationBillingSnapshot(req.user.organizationId);
      const ledger = await getOrganizationWalletLedger(req.user.organizationId);

      res.json({
        success: true,
        billing,
        ledger,
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch wallet ledger", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch wallet ledger" });
    }
  });

  /**
   * Get company API key
   */
  app.get("/api/company/api-key", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      // Real API keys only (stored hashed; the full key is shown once, at
      // creation). The old plain-text settings.apiKey never worked anywhere.
      const keys = await db.select({
        id: enterpriseApiKeys.id,
        keyPrefix: enterpriseApiKeys.keyPrefix,
        name: enterpriseApiKeys.name,
        status: enterpriseApiKeys.status,
        permissions: enterpriseApiKeys.permissions,
        rateLimitPerMinute: enterpriseApiKeys.rateLimitPerMinute,
        dailyQuota: enterpriseApiKeys.dailyQuota,
        usageToday: enterpriseApiKeys.usageToday,
        allowedIps: enterpriseApiKeys.allowedIps,
        lastUsedAt: enterpriseApiKeys.lastUsedAt,
        createdAt: enterpriseApiKeys.createdAt,
      }).from(enterpriseApiKeys)
        .where(eq(enterpriseApiKeys.organizationId, req.user.organizationId))
        .orderBy(desc(enterpriseApiKeys.createdAt))
        .limit(20);
      res.json({ success: true, keys });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch API key", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch API key" });
    }
  });

  /**
   * Generate new API key
   */
  app.post("/api/company/api-key/generate", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      // A real, hashed messaging API key (same kind the API accepts), waiting
      // for NeuraTalk to activate it in Admin → API & Keys. Shown once.
      const rawKey = "ntk_ent_" + randomBytes(20).toString("hex");
      const keyHash = createHash("sha256").update(rawKey).digest("hex");
      const keyPrefix = rawKey.substring(0, 16);
      const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : "Messaging API key";
      const [created] = await db.insert(enterpriseApiKeys).values({
        organizationId: req.user.organizationId,
        keyHash,
        keyPrefix,
        name,
        status: "pending",
        permissions: ["messages:send"],
        // Message volume is already limited by the messaging tier and the wallet;
        // the key itself gets 300 calls a minute and no daily call cap.
        rateLimitPerMinute: 300,
        dailyQuota: null,
        usageCount: 0,
        usageToday: 0,
      } as any).returning({ id: enterpriseApiKeys.id });

      // Remove the old plain-text key that never authenticated anything.
      await db.update(organizations)
        .set({ settings: sql`coalesce(${organizations.settings}, '{}'::jsonb) - 'apiKey' - 'apiKeyCreatedAt'` })
        .where(eq(organizations.id, req.user.organizationId));

      if (req.user) {
        AuditHelpers.logCreate(req.user.id, "api_key", created.id, { action: "generated", keyPrefix });
      }

      res.status(201).json({
        success: true,
        key: rawKey,
        keyId: created.id,
        keyPrefix,
        status: "pending",
        message: "Save this key now -- it will not be shown again. NeuraTalk activates it after a quick check.",
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to generate API key", err as Error);
      res.status(500).json({ success: false, message: "Failed to generate API key" });
    }
  });

  /**
   * Business replaces its own API key (e.g. it leaked): same key row, permissions and
   * limits, new secret; the old one stops working at once. Shown once.
   */
  app.post("/api/company/api-key/:keyId/rotate", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      const keyId = Number(req.params.keyId);
      const orgId = req.user?.organizationId;
      if (!orgId || !Number.isSafeInteger(keyId)) return res.status(400).json({ success: false, message: "Invalid key" });
      const [key] = await db.select().from(enterpriseApiKeys).where(and(eq(enterpriseApiKeys.id, keyId), eq(enterpriseApiKeys.organizationId, orgId)));
      if (!key) return res.status(404).json({ success: false, message: "API key not found" });
      if (key.status === "revoked") return res.status(409).json({ success: false, message: "This key is turned off. Make a new one instead." });
      const rawKey = "ntk_ent_" + randomBytes(20).toString("hex");
      const keyHash = createHash("sha256").update(rawKey).digest("hex");
      const keyPrefix = rawKey.substring(0, 16);
      await db.update(enterpriseApiKeys).set({ keyHash, keyPrefix } as any).where(eq(enterpriseApiKeys.id, keyId));
      AuditHelpers.logUpdate(req.user!.id, "api_key", keyId, { keyPrefix: key.keyPrefix }, { action: "rotated", keyPrefix });
      res.json({ success: true, key: rawKey, keyId, keyPrefix, status: key.status,
        message: "New key made. Save it now -- it won't be shown again. The old key stopped working." });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to rotate API key", err as Error);
      res.status(500).json({ success: false, message: "Failed to rotate API key" });
    }
  });

  /**
   * Business limits one of its own keys to its own servers (IP allowlist).
   * Body: { allowedIps: ["203.0.113.10", "203.0.113.0/24"] } -- empty list = any address.
   */
  app.patch("/api/company/api-key/:keyId/ip-allowlist", requireAuth, requireCompanyAdminOrAbove, requireApprovedCompany, async (req, res) => {
    try {
      const keyId = Number(req.params.keyId);
      const orgId = req.user?.organizationId;
      if (!orgId || !Number.isSafeInteger(keyId)) return res.status(400).json({ success: false, message: "Invalid key" });
      const parsed = parseAllowedIps(req.body?.allowedIps);
      if (!parsed.ok) return res.status(400).json({ success: false, message: parsed.error });
      const [key] = await db.select().from(enterpriseApiKeys).where(and(eq(enterpriseApiKeys.id, keyId), eq(enterpriseApiKeys.organizationId, orgId)));
      if (!key) return res.status(404).json({ success: false, message: "API key not found" });
      if (key.status === "revoked") return res.status(409).json({ success: false, message: "This key is turned off." });
      await db.update(enterpriseApiKeys).set({ allowedIps: parsed.list } as any).where(eq(enterpriseApiKeys.id, keyId));
      AuditHelpers.logUpdate(req.user!.id, "api_key", keyId, { allowedIps: key.allowedIps ?? [] }, { action: "ip_allowlist", allowedIps: parsed.list ?? [] });
      res.json({ success: true, allowedIps: parsed.list ?? [],
        message: parsed.list ? `Key works only from ${parsed.list.length} address${parsed.list.length === 1 ? "" : "es"} now.` : "Key works from any address." });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to set API key IP allowlist", err as Error);
      res.status(500).json({ success: false, message: "Failed to save the IP allowlist" });
    }
  });

  /** Business turns off one of its own API keys for good. */
  app.post("/api/company/api-key/:keyId/revoke", requireAuth, requireCompanyAdminOrAbove, async (req, res) => {
    try {
      const keyId = Number(req.params.keyId);
      const orgId = req.user?.organizationId;
      if (!orgId || !Number.isSafeInteger(keyId)) return res.status(400).json({ success: false, message: "Invalid key" });
      const [updated] = await db.update(enterpriseApiKeys).set({ status: "revoked" } as any)
        .where(and(eq(enterpriseApiKeys.id, keyId), eq(enterpriseApiKeys.organizationId, orgId))).returning({ id: enterpriseApiKeys.id });
      if (!updated) return res.status(404).json({ success: false, message: "API key not found" });
      AuditHelpers.logUpdate(req.user!.id, "api_key", keyId, {}, { action: "revoked" });
      res.json({ success: true, message: "Key turned off." });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to revoke API key", err as Error);
      res.status(500).json({ success: false, message: "Failed to revoke API key" });
    }
  });

  /**
   * Get the canonical B2B ACD queue.
   *
   * bridgedCalls remains available for historical call reporting, but it is
   * no longer a source of truth for the control room.
   */
  app.get("/api/b2b/call-queue", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }
      const organizationId = req.user.organizationId;

      const queuedRows = await db.select({
        queuedCall: queuedCalls,
        queueConfig: callQueues,
      })
        .from(queuedCalls)
        .innerJoin(callQueues, eq(queuedCalls.queueId, callQueues.id))
        .where(and(
          eq(queuedCalls.organizationId, organizationId),
          eq(callQueues.organizationId, organizationId),
          eq(queuedCalls.status, QUEUED_CALL_STATUS.WAITING),
          eq(callQueues.isActive, true),
        ))
        .orderBy(asc(queuedCalls.enqueuedAt));

      const queue = await Promise.all(queuedRows.map(async ({ queuedCall }) => {
        const call = await getSmartCall(queuedCall.callId);
        const metadata = call?.metadata || {};
        const waitTime = queuedCall.enqueuedAt
          ? Math.max(0, Math.round((Date.now() - new Date(queuedCall.enqueuedAt).getTime()) / 1000))
          : 0;

        return {
          id: String(queuedCall.id),
          customer: call?.callerNumber || call?.callerId || "Unknown customer",
          language: call?.callerLanguage || "auto",
          waitTime,
          // No canonical priority field exists yet; do not infer priority from wait time.
          priority: "normal" as const,
          type: metadata.direction === "outbound" ? "outbound" as const : "inbound" as const,
        };
      }));

      res.json({ success: true, queue });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch call queue", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch call queue" });
    }
  });

  app.post("/api/b2b/outbound-call", requireAuth, requireApprovedCompany, requireActiveSubscription, warnLowBalance, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const parsed = b2bOutboundCallSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, message: parsed.error.errors[0]?.message || "Invalid request" });
      }

      const input = parsed.data;
      let actingUser = req.user;

      if (input.agentUserId && input.agentUserId !== req.user.id) {
        const delegatedUser = await storage.getUser(input.agentUserId);
        if (!delegatedUser || delegatedUser.organizationId !== req.user.organizationId) {
          return res.status(404).json({ success: false, message: "Selected agent not found in your company" });
        }
        actingUser = { ...req.user, ...delegatedUser } as any;
      }

      const result = await callService.initiateCall({
        callerId: String(actingUser.id),
        callerUsername: actingUser.username,
        callerDisplayName: actingUser.username || actingUser.email || `Agent ${actingUser.id}`,
        callerNumber: (actingUser as any).phone || "",
        calleeIdentifier: input.calleeIdentifier,
        callerLanguage: input.myLanguage,
        calleeLanguage: input.theirLanguage,
        callerTranslationMode: input.translationMode,
        calleeTranslationMode: input.transportPreference === "app_to_app" ? "subtitles" : "voice",
        callType: input.callType,
        enableLipsync: input.enableLipsync,
        enableRecording: input.enableRecording,
        transportPreference: input.transportPreference,
        organizationIdOverride: req.user.organizationId,
      });

      res.json({
        success: true,
        message: "B2B outbound call initiated",
        call: {
          ...result,
          session: buildUnifiedSessionFromInitiateResponse(result, {
            callerId: String(actingUser.id),
            callerNumber: (actingUser as any).phone || "",
            callerDisplayName: actingUser.username || actingUser.email || `Agent ${actingUser.id}`,
            calleeIdentifier: input.calleeIdentifier,
            callerLanguage: input.myLanguage,
            calleeLanguage: input.theirLanguage,
            translationMode: input.translationMode,
            translationEnabled: true,
          }),
        },
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to start B2B outbound call", err as Error);
      res.status(500).json({ success: false, message: (err as Error)?.message || "Failed to start call" });
    }
  });

  app.post("/api/b2b/call-queue/:id/assign", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const queueId = Number.parseInt(req.params.id, 10);
      const agentUserId = Number.parseInt(String(req.body?.agentUserId || ""), 10);
      if (!Number.isFinite(queueId) || !Number.isFinite(agentUserId)) {
        return res.status(400).json({ success: false, message: "Queue item and agent are required" });
      }

      const result = await assignQueuedCallToAgent({
        queuedCallId: queueId,
        organizationId: req.user.organizationId,
        agentUserId,
      });
      if (!result.assigned) {
        if (result.reason === "ALREADY_RESOLVED") {
          return res.status(409).json({ success: false, message: "Queue item is no longer waiting" });
        }
        return res.status(404).json({ success: false, message: "Queue item or agent not found" });
      }

      res.json({ success: true, message: "Queue item assigned to agent", callId: result.callId });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to assign queue item", err as Error);
      res.status(500).json({ success: false, message: "Failed to assign queue item" });
    }
  });

  app.post("/api/b2b/call-queue/:id/auto-route", requireAuth, requireApprovedCompany, async (req, res) => {
    try {
      if (!req.user?.organizationId) {
        return res.status(400).json({ success: false, message: "No company associated" });
      }

      const queueId = Number.parseInt(req.params.id, 10);
      if (!Number.isFinite(queueId)) {
        return res.status(400).json({ success: false, message: "Invalid queue item" });
      }

      const [queuedCall] = await db.select().from(queuedCalls).where(and(
        eq(queuedCalls.id, queueId),
        eq(queuedCalls.organizationId, req.user.organizationId),
        eq(queuedCalls.status, QUEUED_CALL_STATUS.WAITING),
      ));
      if (!queuedCall) {
        return res.status(404).json({ success: false, message: "Queue item not found" });
      }

      const call = await getSmartCall(queuedCall.callId);
      const requiredSkills = [call?.callerLanguage || "auto"].filter((value) => value && value !== "auto");
      const agentUserId = await routeToSkillAgent(req.user.organizationId, requiredSkills);
      if (!agentUserId) {
        return res.status(409).json({ success: false, message: "No available agent matched the call language" });
      }

      const result = await assignQueuedCallToAgent({
        queuedCallId: queueId,
        organizationId: req.user.organizationId,
        agentUserId: Number(agentUserId),
      });
      if (!result.assigned) {
        return res.status(result.reason === "ALREADY_RESOLVED" ? 409 : 404).json({
          success: false,
          message: result.reason === "ALREADY_RESOLVED"
            ? "Queue item is no longer waiting"
            : "Matched agent or queue item not found",
        });
      }

      res.json({ success: true, message: "Call auto-routed", agentUserId: Number(agentUserId), callId: result.callId });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to auto-route queue item", err as Error);
      res.status(500).json({ success: false, message: "Failed to auto-route call" });
    }
  });

  // Real translation route health — checks which services are actually reachable
  app.get("/api/b2b/translation-routes", requireAuth, async (_req, res) => {
    try {
      // Free translation (Lingva) — always available
      res.json({ success: true, ...buildTranslationRouteSnapshot() });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch routes", err as Error);
      res.status(500).json({ success: false, message: "Failed" });
    }
  });

  /**
   * Get B2C current customer (from call context)
   */
  app.get("/api/b2c/current-customer", requireAuth, async (req, res) => {
    try {
      const userId = (req as any).user?.id;
      if (!userId) return res.json({ success: true, customer: null });

      // Return the current user's profile as customer context
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      if (!user) return res.json({ success: true, customer: null });

      // Get call history count
      const callHistory = await db.select().from(bridgedCalls)
        .where(eq(bridgedCalls.callerUserId, userId));

      res.json({
        success: true,
        customer: {
          id: String(user.id),
          name: user.username || user.email?.split("@")[0] || "Customer",
          email: user.email || "",
          phone: user.phone || "",
          language: (user as any).preferredLanguage || "en",
          tier: (user as any).subscriptionTier || "free",
          totalCalls: callHistory.length,
          lastContact: callHistory.length > 0
            ? callHistory[callHistory.length - 1].createdAt?.toISOString() || "Never"
            : "Never",
          notes: "",
          tags: [],
        },
      });
    } catch (err) {
      logger.error("B2BRoutes", "Failed to fetch customer", err as Error);
      res.status(500).json({ success: false, message: "Failed to fetch customer" });
    }
  });

  logger.info("B2BRoutes", "B2B routes registered");
}
