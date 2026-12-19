import type { NextFunction, Request, Response } from "express";
import crypto from "crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { billingPlans, enterpriseApiKeys, organizations, subscriptions } from "@shared/schema";
import { getOrganizationBillingSnapshot } from "./organization-billing";
import { ipAllowed, normalizeIp } from "./api-key-ip";
export { ipAllowed, isValidIpEntry, normalizeIp, parseAllowedIps } from "./api-key-ip";
import { getRedisClient, isRedisReady } from "./redis";
import { apiIdempotency } from "./api-idempotency";

export const API_KEY_PERMISSIONS = [
  "translate",
  "tts",
  "stt",
  "languages",
  "voice-chat",
  "calls:create",
  "calls:end",
  "calls:read",
  "usage:read",
  "billing:read",
  "ws:subscribe",
  "masking:manage",
  "recording:control",
  // Business messaging from the company's own systems (utility messages, OTP).
  "messages:send",
  // The full business API (/api/v1/me/...): chats, customers, catalog, orders, templates, profile.
  "business:api",
] as const;

export type ApiKeyPermission = typeof API_KEY_PERMISSIONS[number];

interface RateLimitBucket {
  count: number;
  windowStart: number;
}

export interface AuthenticatedApiKey {
  id: number;
  organizationId: number;
  name: string;
  keyPrefix: string;
  status: string;
  permissions: string[];
  rateLimitPerMinute: number;
  dailyQuota: number | null;
  usageCount: number;
  usageToday: number;
  usageResetDate: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  billingModel: string | null;
  balanceUnits: number;
  walletBalancePaise: number;
  includedSecondsRemaining: number;
  includedCreditsRemainingPaise: number;
  subscriptionId: number | null;
  subscriptionEndsAt: Date | null;
}

export interface ApiKeyAuthResult {
  ok: boolean;
  status: number;
  apiKey?: AuthenticatedApiKey;
  body?: Record<string, unknown>;
  headers: Record<string, string>;
}

declare global {
  namespace Express {
    interface Request {
      apiKey?: AuthenticatedApiKey;
    }
  }
}

const apiKeyMinuteBuckets = new Map<number, RateLimitBucket>();
const permissionAliases: Partial<Record<ApiKeyPermission, ApiKeyPermission[]>> = {
  "calls:create": ["voice-chat"],
  "calls:end": ["voice-chat"],
  "calls:read": ["voice-chat"],
  "usage:read": ["voice-chat"],
  "billing:read": ["voice-chat"],
  "ws:subscribe": ["voice-chat"],
  "masking:manage": ["voice-chat"],
  "recording:control": ["voice-chat"],
  // Keys made for business messaging get the full business API.
  "business:api": ["messages:send"],
};

setInterval(() => {
  const now = Date.now();
  apiKeyMinuteBuckets.forEach((bucket, keyId) => {
    if (now - bucket.windowStart >= 60_000) {
      apiKeyMinuteBuckets.delete(keyId);
    }
  });
}, 30_000).unref?.();

export function normalizePermissions(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((permission): permission is string => typeof permission === "string") : [];
}

export function isValidApiKeyPermission(permission: string): permission is ApiKeyPermission {
  return (API_KEY_PERMISSIONS as readonly string[]).includes(permission);
}

export function parseExpiryDateInput(value?: string | null): Date | null {
  if (!value) return null;

  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T23:59:59.999Z`
    : value;
  const parsed = new Date(normalized);

  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid expiry date");
  }

  return parsed;
}

function getTodayDateString(): string {
  return new Date().toISOString().split("T")[0];
}

function hasRequiredPermission(effectivePermissions: string[], requiredPermission?: ApiKeyPermission): boolean {
  if (!requiredPermission) return true;
  if (effectivePermissions.includes(requiredPermission)) return true;

  const aliases = permissionAliases[requiredPermission] ?? [];
  return aliases.some((alias) => effectivePermissions.includes(alias));
}

/** Keys that only do business messaging. Money is checked per message (wallet, free replies, plan), like the dashboard. */
const MESSAGING_ONLY = new Set(["messages:send", "business:api"]);
export function isMessagingOnlyKey(permissions: string[]): boolean {
  return permissions.length > 0 && permissions.every((p) => MESSAGING_ONLY.has(p));
}

/** The per-minute count is shared by all servers (Redis); one server's own count if Redis is down. */
async function countThisMinute(keyId: number, now: number): Promise<{ count: number; windowStart: number }> {
  const windowStart = Math.floor(now / 60_000) * 60_000;
  if (isRedisReady()) {
    try {
      const redisKey = `apikey:rl:${keyId}:${windowStart}`;
      const redis = getRedisClient();
      const count = await redis.incr(redisKey);
      if (count === 1) await redis.expire(redisKey, 70);
      return { count, windowStart };
    } catch {
      // fall through to this server's own count
    }
  }
  const existing = apiKeyMinuteBuckets.get(keyId);
  const bucket = !existing || existing.windowStart !== windowStart ? { count: 0, windowStart } : existing;
  bucket.count += 1;
  apiKeyMinuteBuckets.set(keyId, bucket);
  return bucket;
}

async function enforceMinuteRateLimit(
  keyId: number,
  limitPerMinute: number,
): Promise<{ allowed: boolean; headers: Record<string, string> }> {
  const now = Date.now();
  const normalizedLimit = Math.max(1, limitPerMinute || 60);
  const bucket = await countThisMinute(keyId, now);

  const remaining = Math.max(0, normalizedLimit - bucket.count);
  const resetAt = bucket.windowStart + 60_000;
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(normalizedLimit),
    "X-RateLimit-Remaining": String(remaining),
    "X-RateLimit-Reset": String(Math.ceil(resetAt / 1000)),
  };

  if (bucket.count > normalizedLimit) {
    headers["Retry-After"] = String(Math.max(1, Math.ceil((resetAt - now) / 1000)));
    return { allowed: false, headers };
  }

  return { allowed: true, headers };
}

export async function authenticateApiKey(
  rawApiKey: string | undefined,
  requiredPermission?: ApiKeyPermission,
  clientIp?: string,
): Promise<ApiKeyAuthResult> {
  if (!rawApiKey) {
    return {
      ok: false,
      status: 401,
      body: { error: "Missing X-API-Key header" },
      headers: {},
    };
  }

  try {
    const keyHash = crypto.createHash("sha256").update(rawApiKey).digest("hex");

    const keyRecord = await db.query.enterpriseApiKeys.findFirst({
      where: eq(enterpriseApiKeys.keyHash, keyHash),
    });

    if (!keyRecord) {
      return {
        ok: false,
        status: 401,
        body: { error: "Invalid API key" },
        headers: {},
      };
    }

    if (keyRecord.status !== "active") {
      return {
        ok: false,
        status: 403,
        body: { error: `API key is ${keyRecord.status}` },
        headers: {},
      };
    }

    if (keyRecord.expiresAt && new Date(keyRecord.expiresAt) < new Date()) {
      return {
        ok: false,
        status: 403,
        body: { error: "API key has expired" },
        headers: {},
      };
    }

    // IP allowlist (set by the company or NeuraTalk): only its own servers may use the key.
    const allowedIps = (keyRecord as { allowedIps?: string[] | null }).allowedIps ?? null;
    if (allowedIps && allowedIps.length > 0 && !ipAllowed(allowedIps, clientIp)) {
      return {
        ok: false,
        status: 403,
        body: {
          error: `This API key can't be used from ${normalizeIp(clientIp) || "this address"}. Add the address to the key's IP allowlist.`,
          code: "IP_NOT_ALLOWED",
        },
        headers: {},
      };
    }

    const permissions = normalizePermissions(keyRecord.permissions);
    const effectivePermissions = permissions.length > 0 ? permissions : [...API_KEY_PERMISSIONS];
    if (!hasRequiredPermission(effectivePermissions, requiredPermission)) {
      return {
        ok: false,
        status: 403,
        body: {
          error: "API key does not have permission for this endpoint",
          requiredPermission,
        },
        headers: {},
      };
    }

    const [organization] = await db
      .select({
        id: organizations.id,
        status: organizations.status,
        isActive: organizations.isActive,
      })
      .from(organizations)
      .where(eq(organizations.id, keyRecord.organizationId));

    if (!organization || !organization.isActive || organization.status !== "approved") {
      return {
        ok: false,
        status: 403,
        body: { error: "Organization is not active for SDK access" },
        headers: {},
      };
    }

    // Messaging keys follow the dashboard's money rules: each paid message is
    // charged from the wallet (and refused with 402 when there is no credit),
    // free replies stay free. Reading the inbox never needs a plan.
    const messagingOnly = isMessagingOnlyKey(effectivePermissions);

    const [subscription] = messagingOnly ? [] : await db
      .select({
        id: subscriptions.id,
        status: subscriptions.status,
        billingModel: subscriptions.billingModel,
        endDate: subscriptions.endDate,
        planName: billingPlans.name,
      })
      .from(subscriptions)
      .leftJoin(billingPlans, eq(subscriptions.planId, billingPlans.id))
      .where(and(
        eq(subscriptions.organizationId, keyRecord.organizationId),
        eq(subscriptions.status, "active"),
      ))
      .orderBy(desc(subscriptions.createdAt))
      .limit(1);

    if (!subscription && !messagingOnly) {
      return {
        ok: false,
        status: 402,
        body: {
          error: "Organization does not have an active subscription",
          code: "SUBSCRIPTION_REQUIRED",
        },
        headers: {},
      };
    }

    if (subscription?.endDate && new Date(subscription.endDate) <= new Date()) {
      return {
        ok: false,
        status: 402,
        body: {
          error: "Organization subscription has expired",
          code: "SUBSCRIPTION_EXPIRED",
        },
        headers: {},
      };
    }

    const billingSnapshot = await getOrganizationBillingSnapshot(keyRecord.organizationId);
    const billingModel = billingSnapshot?.billingType || subscription?.billingModel || "prepaid";
    const balanceUnits = Math.ceil((billingSnapshot?.availableWalletPaise ?? 0) / 100);
    const hasPaidCapacity = billingSnapshot?.canUsePaidServices ?? false;

    if (!hasPaidCapacity && !messagingOnly) {
      return {
        ok: false,
        status: 402,
        body: {
          error: billingModel === "postpaid"
            ? "Organization credit limit has been exhausted"
            : "Organization has no prepaid balance remaining",
          code: "PAYMENT_REQUIRED",
        },
        headers: {},
      };
    }

    const rateLimitPerMinute = Math.max(1, keyRecord.rateLimitPerMinute ?? 60);
    const rateLimit = await enforceMinuteRateLimit(keyRecord.id, rateLimitPerMinute);
    if (!rateLimit.allowed) {
      return {
        ok: false,
        status: 429,
        body: {
          error: "Per-minute API rate limit exceeded",
          limit: rateLimitPerMinute,
        },
        headers: rateLimit.headers,
      };
    }

    const today = getTodayDateString();
    const usageToday = keyRecord.usageResetDate === today ? keyRecord.usageToday ?? 0 : 0;
    const dailyQuota = keyRecord.dailyQuota ?? null;
    if (dailyQuota && usageToday >= dailyQuota) {
      return {
        ok: false,
        status: 429,
        body: {
          error: "Daily quota exceeded",
          quota: dailyQuota,
          used: usageToday,
        },
        headers: rateLimit.headers,
      };
    }

    // Counted in the database itself, so calls at the same moment are all counted.
    const [counted] = await db.update(enterpriseApiKeys)
      .set({
        usageCount: sql<number>`COALESCE(${enterpriseApiKeys.usageCount}, 0) + 1`,
        usageToday: sql<number>`CASE WHEN ${enterpriseApiKeys.usageResetDate} = ${today} THEN COALESCE(${enterpriseApiKeys.usageToday}, 0) + 1 ELSE 1 END`,
        usageResetDate: today,
        lastUsedAt: new Date(),
      })
      .where(eq(enterpriseApiKeys.id, keyRecord.id))
      .returning({ usageToday: enterpriseApiKeys.usageToday });
    const nextUsageToday = counted?.usageToday ?? usageToday + 1;

    return {
      ok: true,
      status: 200,
      headers: rateLimit.headers,
      apiKey: {
        id: keyRecord.id,
        organizationId: keyRecord.organizationId,
        name: keyRecord.name,
        keyPrefix: keyRecord.keyPrefix,
        status: keyRecord.status,
        permissions: effectivePermissions,
        rateLimitPerMinute,
        dailyQuota,
        usageCount: (keyRecord.usageCount ?? 0) + 1,
        usageToday: nextUsageToday,
        usageResetDate: today,
        lastUsedAt: new Date(),
        expiresAt: keyRecord.expiresAt,
        billingModel,
        balanceUnits,
        walletBalancePaise: billingSnapshot?.walletBalancePaise ?? 0,
        includedSecondsRemaining: billingSnapshot?.includedSecondsRemaining ?? 0,
        includedCreditsRemainingPaise: billingSnapshot?.includedCreditsRemainingPaise ?? 0,
        subscriptionId: subscription?.id ?? null,
        subscriptionEndsAt: subscription?.endDate ?? null,
      },
    };
  } catch (error) {
    console.error("API key validation error:", error);
    return {
      ok: false,
      status: 500,
      body: { error: "Internal server error" },
      headers: {},
    };
  }
}

export function createApiKeyMiddleware(requiredPermission?: ApiKeyPermission) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const result = await authenticateApiKey(req.headers["x-api-key"] as string | undefined, requiredPermission, req.ip);
    Object.entries(result.headers).forEach(([key, value]) => res.setHeader(key, value));

    if (!result.ok || !result.apiKey) {
      res.status(result.status).json(result.body);
      return;
    }

    req.apiKey = result.apiKey;
    // Safe retries: the same Idempotency-Key never sends twice.
    apiIdempotency(req, res, next);
  };
}
