/**
 * ROLE-BASED ACCESS MIDDLEWARE
 *
 * WHY THIS EXISTS:
 * Multi-tenant B2B platforms need strict role-based access control.
 * Different roles have different permissions across the platform.
 *
 * ROLES:
 * - super_admin: Platform owner, can manage all companies and settings
 * - company_admin: Company owner, can manage their company and agents
 * - agent: Company staff, can handle calls and use features
 * - consumer: B2C user, personal use only
 */

import { createHash, randomBytes } from "crypto";
import { Request, Response, NextFunction } from "express";
import { and, eq, gt, lt, inArray, type SQL } from "drizzle-orm";
import { describeDevice, isBrowserAgent } from "./device-label";
import { db } from "./db";
import {
  users,
  organizations,
  userSessions,
  orgMembers,
  PERMISSIONS,
} from "@shared/schema";
import { logger, toHumanReadableError } from "./observability";
import { setContextUserId } from "./request-context";

// ============================================================================
// TYPES
// ============================================================================

export interface AuthenticatedUser {
  id: number;
  username: string;
  /** Profile name people see; not unique. */
  displayName?: string | null;
  email: string | null;
  phone: string | null;
  avatarUrl: string | null;
  preferredLanguage?: string | null;
  /** Language spoken on calls; null = follow preferredLanguage when voice-ready. */
  callLanguage?: string | null;
  pushNotificationsEnabled?: boolean;
  translationEnabled?: boolean;
  role: string;
  organizationId: number | null;
  tenantSlug?: string | null;
  memberRole?: string | null;
  permissions?: string[];
  sessionId?: number;
  sessionScope?: string | null;
  mfaVerifiedAt?: Date | null;
  organization?: {
    id: number;
    name: string;
    slug: string;
    status: string | null;
  } | null;
}

export interface SessionCreateOptions {
  organizationId?: number | null;
  tenantSlug?: string | null;
  sessionScope?: string;
  mfaVerifiedAt?: Date | null;
}

export interface SessionValidationOptions {
  requestedTenantId?: number | null;
  requestedTenantSlug?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

// ============================================================================
// ROLE HIERARCHY
// ============================================================================

const ROLE_HIERARCHY: Record<string, number> = {
  super_admin: 100,
  investor: 75,
  company_admin: 50,
  agent: 25,
  consumer: 10,
};

const COMPANY_ADMIN_PERMISSIONS = [
  PERMISSIONS.CALLS_INITIATE,
  PERMISSIONS.CALLS_RECEIVE,
  PERMISSIONS.CALLS_RECORD,
  PERMISSIONS.CALLS_TRANSFER,
  PERMISSIONS.CALLS_VIEW_HISTORY,
  PERMISSIONS.CALLS_VIEW_ALL,
  PERMISSIONS.USERS_VIEW,
  PERMISSIONS.USERS_CREATE,
  PERMISSIONS.USERS_EDIT,
  PERMISSIONS.USERS_DELETE,
  PERMISSIONS.USERS_ASSIGN_ROLES,
  PERMISSIONS.ORG_VIEW_SETTINGS,
  PERMISSIONS.ORG_EDIT_SETTINGS,
  PERMISSIONS.ORG_MANAGE_BILLING,
  PERMISSIONS.ORG_VIEW_ANALYTICS,
  PERMISSIONS.ORG_MANAGE_INTEGRATIONS,
  PERMISSIONS.SECURITY_VIEW_AUDIT,
  PERMISSIONS.SECURITY_MANAGE_IP,
  PERMISSIONS.SECURITY_MANAGE_SESSIONS,
  PERMISSIONS.API_READ,
  PERMISSIONS.API_WRITE,
  PERMISSIONS.API_MANAGE_KEYS,
  PERMISSIONS.AI_CHAT,
  PERMISSIONS.AI_VOICE,
  PERMISSIONS.AI_TRANSLATION,
  PERMISSIONS.MESSAGING_VIEW,
  PERMISSIONS.MESSAGING_SEND,
  PERMISSIONS.TEMPLATES_MANAGE,
  PERMISSIONS.TEMPLATES_APPROVE,
];

const MANAGER_PERMISSIONS = [
  PERMISSIONS.CALLS_INITIATE,
  PERMISSIONS.CALLS_RECEIVE,
  PERMISSIONS.CALLS_TRANSFER,
  PERMISSIONS.CALLS_VIEW_HISTORY,
  PERMISSIONS.CALLS_VIEW_ALL,
  PERMISSIONS.USERS_VIEW,
  PERMISSIONS.ORG_VIEW_SETTINGS,
  PERMISSIONS.ORG_VIEW_ANALYTICS,
  PERMISSIONS.SECURITY_VIEW_AUDIT,
  PERMISSIONS.AI_CHAT,
  PERMISSIONS.AI_VOICE,
  PERMISSIONS.AI_TRANSLATION,
  PERMISSIONS.API_READ,
  PERMISSIONS.MESSAGING_VIEW,
  PERMISSIONS.MESSAGING_SEND,
  PERMISSIONS.TEMPLATES_MANAGE,
  // Deliberately no TEMPLATES_APPROVE -- manager is the content/author role,
  // approval stays with company_admin (or a custom role) by default. See
  // doc 27 section 8 for the full separation-of-duties reasoning.
];

const AGENT_PERMISSIONS = [
  PERMISSIONS.CALLS_INITIATE,
  PERMISSIONS.CALLS_RECEIVE,
  PERMISSIONS.CALLS_VIEW_HISTORY,
  PERMISSIONS.AI_CHAT,
  PERMISSIONS.AI_TRANSLATION,
  PERMISSIONS.MESSAGING_VIEW,
  PERMISSIONS.MESSAGING_SEND,
];

const CONSUMER_PERMISSIONS = [
  PERMISSIONS.CALLS_INITIATE,
  PERMISSIONS.CALLS_RECEIVE,
  PERMISSIONS.CALLS_VIEW_HISTORY,
  PERMISSIONS.AI_CHAT,
  PERMISSIONS.AI_VOICE,
  PERMISSIONS.AI_TRANSLATION,
];

function getRoleLevel(role: string): number {
  return ROLE_HIERARCHY[role] || 0;
}

function getDefaultPermissions(role: string, memberRole?: string | null): string[] {
  if (role === "super_admin") {
    return ["*"];
  }

  const normalizedMemberRole = (memberRole || "").toLowerCase();
  if (normalizedMemberRole === "owner" || normalizedMemberRole === "admin") {
    return COMPANY_ADMIN_PERMISSIONS;
  }
  if (normalizedMemberRole === "manager") {
    return MANAGER_PERMISSIONS;
  }

  if (role === "company_admin") {
    return COMPANY_ADMIN_PERMISSIONS;
  }
  if (role === "agent") {
    return AGENT_PERMISSIONS;
  }
  if (role === "investor") {
    return [PERMISSIONS.ORG_VIEW_ANALYTICS];
  }
  if (role === "consumer") {
    return CONSUMER_PERMISSIONS;
  }

  return [];
}

function buildPermissionSet(role: string, memberRole?: string | null, assignedPermissions?: unknown): string[] {
  const explicitPermissions = Array.isArray(assignedPermissions)
    ? assignedPermissions.filter((value): value is string => typeof value === "string")
    : [];

  return Array.from(
    new Set([
      ...getDefaultPermissions(role, memberRole),
      ...explicitPermissions,
    ]),
  );
}

function hasRequestedPermission(user: AuthenticatedUser, permission: string): boolean {
  const permissions = user.permissions || [];
  if (user.role === "super_admin" || permissions.includes("*")) {
    return true;
  }

  return permissions.includes(permission);
}

function extractRequestedTenantBinding(req: Request): SessionValidationOptions {
  const headerTenantId = req.headers["x-tenant-id"];
  const headerTenantSlug = req.headers["x-tenant-slug"];
  const queryTenantId = req.query.tenantId;
  const queryTenantSlug = req.query.tenantSlug;

  const requestedTenantId = typeof headerTenantId === "string"
    ? Number.parseInt(headerTenantId, 10)
    : typeof queryTenantId === "string"
      ? Number.parseInt(queryTenantId, 10)
      : null;

  const requestedTenantSlug = typeof headerTenantSlug === "string"
    ? headerTenantSlug.trim()
    : typeof queryTenantSlug === "string"
      ? queryTenantSlug.trim()
      : null;

  return {
    requestedTenantId: Number.isFinite(requestedTenantId) ? requestedTenantId : null,
    requestedTenantSlug: requestedTenantSlug || null,
  };
}

// ============================================================================
// SESSION MANAGEMENT (Database-backed for production)
// ============================================================================

const SESSION_EXPIRY_HOURS = 24;
// People stay signed in on their phone like any messaging app: 90 days,
// renewed on every use. Platform super-admins keep the short 24 h window.
export const LONG_SESSION_DAYS = 90;
const LONG_SESSION_MS = LONG_SESSION_DAYS * 24 * 60 * 60 * 1000;
const SHORT_SESSION_MS = SESSION_EXPIRY_HOURS * 60 * 60 * 1000;
// Web browsers (and computers linked by QR) sign out after 14 days without use, like WhatsApp Web.
export const WEB_SESSION_DAYS = 14;
const WEB_SESSION_MS = WEB_SESSION_DAYS * 24 * 60 * 60 * 1000;

/**
 * The database never stores a usable login token: only its SHA-256 fingerprint.
 * Someone who reads the sessions table cannot sign in with what they find.
 */
/**
 * Rollout switch. Step 1 ships with this false: the server ACCEPTS fingerprints but
 * still writes plain tokens, so the old server that runs side by side during a deploy
 * keeps working. Step 2 (next deploy) turns it on: new logins are stored as
 * fingerprints, old rows are converted at startup and on first use.
 */
export const STORE_HASHED_TOKENS = true;

export function sessionTokenKey(rawToken: string): string {
  return `h1:${createHash("sha256").update(rawToken).digest("hex")}`;
}

/** The stored forms that a token the client sent may match (hashed, or a not-yet-upgraded old row). */
export function sessionTokenForms(rawToken: string): string[] {
  // Only real tokens ("sess_…") may match an old plain row, so a stolen fingerprint is never accepted as a token.
  return rawToken.startsWith("sess_") ? [sessionTokenKey(rawToken), rawToken] : [sessionTokenKey(rawToken)];
}

export function sessionTokenMatches(rawToken: string): SQL {
  return inArray(userSessions.token, sessionTokenForms(rawToken));
}

/** Tell the person on their phone that a browser just signed in to their account. */
function alertNewBrowserSignIn(userId: number, userAgent: string | undefined): void {
  if (!isBrowserAgent(userAgent)) return;
  const when = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  void import("./firebase-admin")
    .then(({ sendPushNotification }) => sendPushNotification(userId, {
      title: "New sign-in to your NeuraTalk account",
      body: `${describeDevice(userAgent)}, ${when}. If this wasn't you, open NeuraTalk → Linked devices and sign it out.`,
      data: { type: "security_new_sign_in" },
    }))
    .catch((error) => logger.warn("Session", `New sign-in alert failed for user ${userId}: ${String(error)}`));
}

/**
 * Generate cryptographically secure session token
 * Using 256-bit random bytes for security
 */
function generateSecureToken(): string {
  return `sess_${randomBytes(32).toString("hex")}`;
}

async function resolveSessionCreateOptions(
  userId: number,
  options?: SessionCreateOptions,
): Promise<Required<SessionCreateOptions>> {
  if (options?.organizationId !== undefined && options?.tenantSlug !== undefined) {
    return {
      organizationId: options.organizationId ?? null,
      tenantSlug: options.tenantSlug ?? null,
      sessionScope: options.sessionScope ?? (options.organizationId ? "tenant" : "platform"),
      mfaVerifiedAt: options.mfaVerifiedAt ?? null,
    };
  }

  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    with: {
      organization: true,
    },
  });

  const organizationId = options?.organizationId ?? user?.organizationId ?? null;
  const tenantSlug = options?.tenantSlug ?? user?.organization?.slug ?? null;

  return {
    organizationId,
    tenantSlug,
    sessionScope: options?.sessionScope ?? (organizationId ? "tenant" : "platform"),
    mfaVerifiedAt: options?.mfaVerifiedAt ?? null,
  };
}

/**
 * Create a session token for a user (database-backed)
 */
export async function createSession(
  userId: number,
  userAgent?: string,
  ipAddress?: string,
  options?: SessionCreateOptions,
): Promise<string> {
  const token = generateSecureToken();
  const [owner] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).catch(() => []);
  const expiresAt = new Date(Date.now() + (owner?.role === "super_admin" ? SHORT_SESSION_MS : isBrowserAgent(userAgent) ? WEB_SESSION_MS : LONG_SESSION_MS));

  try {
    const sessionOptions = await resolveSessionCreateOptions(userId, options);

    await db.insert(userSessions).values({
      token: STORE_HASHED_TOKENS ? sessionTokenKey(token) : token,
      userId,
      organizationId: sessionOptions.organizationId,
      tenantSlug: sessionOptions.tenantSlug,
      sessionScope: sessionOptions.sessionScope,
      userAgent: userAgent?.substring(0, 500),
      ipAddress: ipAddress?.substring(0, 45),
      mfaVerifiedAt: sessionOptions.mfaVerifiedAt,
      expiresAt,
    });

    // Every login path ends here; admins rely on this to see who is active.
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId))
      .catch((error) => logger.warn("Session", `Could not record last login for user ${userId}: ${String(error)}`));

    logger.debug("Session", `Session created for user ${userId}`);
    alertNewBrowserSignIn(userId, userAgent);
    if (isBrowserAgent(userAgent)) {
      // Before the new token is handed out, so the limit holds the moment login returns.
      await import("./modules/compliance/sim-binding").then((m) => m.enforceLinkedDeviceLimit(userId)).catch(() => undefined);
    }
    return token;
  } catch (error) {
    logger.error("Session", "Failed to create session", error as Error);
    throw new Error("Failed to create session");
  }
}

export async function getSessionDetails(
  token: string,
  options?: SessionValidationOptions,
) {
  try {
    const { isTokenRevoked } = await import("./session-management");
    if (sessionTokenForms(token).some((form) => isTokenRevoked(form))) {
      return null;
    }

    const session = await db.query.userSessions.findFirst({
      where: and(
        sessionTokenMatches(token),
        gt(userSessions.expiresAt, new Date()),
      ),
    });

    if (!session) {
      return null;
    }

    if (
      options?.requestedTenantId &&
      session.organizationId &&
      session.organizationId !== options.requestedTenantId
    ) {
      logger.warn("Session", "Tenant binding mismatch by organization ID", {
        sessionId: session.id,
        sessionOrganizationId: session.organizationId,
        requestedTenantId: options.requestedTenantId,
      });
      return null;
    }

    if (
      options?.requestedTenantSlug &&
      session.tenantSlug &&
      session.tenantSlug !== options.requestedTenantSlug
    ) {
      logger.warn("Session", "Tenant binding mismatch by tenant slug", {
        sessionId: session.id,
        sessionTenantSlug: session.tenantSlug,
        requestedTenantSlug: options.requestedTenantSlug,
      });
      return null;
    }

    // Risk-based logout (DoT directions): linked browser logins can be given a maximum age.
    if (isBrowserAgent(session.userAgent)) {
      const { expireOldLinkedSession } = await import("./modules/compliance/sim-binding");
      if (await expireOldLinkedSession(session.id, session.userAgent).catch(() => false)) return null;
    }

    // Keep the window this session was created with (long for app users,
    // short for super-admins): renew by the same length.
    const lastSeen = (session.lastActivityAt ?? session.createdAt ?? new Date()).getTime();
    const longWindow = session.expiresAt.getTime() - lastSeen > 2 * SHORT_SESSION_MS;
    const windowMs = !longWindow ? SHORT_SESSION_MS : isBrowserAgent(session.userAgent) ? WEB_SESSION_MS : LONG_SESSION_MS;
    const newExpiresAt = new Date(Date.now() + windowMs);
    await db.update(userSessions)
      .set({
        lastActivityAt: new Date(),
        expiresAt: newExpiresAt,
        // An old row that still held the plain token is upgraded to the fingerprint on first use.
        ...(STORE_HASHED_TOKENS && session.token === token ? { token: sessionTokenKey(token) } : {}),
      })
      .where(eq(userSessions.id, session.id));

    return {
      ...session,
      expiresAt: newExpiresAt,
    };
  } catch (error) {
    logger.error("Session", "Failed to validate session", error as Error);
    return null;
  }
}

/**
 * A login session that is not a browser guest chat (guest-chat.ts). For code
 * that checks tokens itself instead of through loadUser (e.g. the AI voice
 * server): guests may only use their one business chat.
 */
export async function getMemberSessionDetails(token: string) {
  const session = await getSessionDetails(token);
  if (!session) return null;
  const [owner] = await db.select({ role: users.role }).from(users).where(eq(users.id, session.userId)).catch(() => []);
  return owner && owner.role !== "guest" ? session : null;
}

/**
 * Validate and get user ID from session token (database-backed)
 * Implements rolling 24-hour expiration: extends expiresAt on each activity
 */
export async function validateSession(
  token: string,
  options?: SessionValidationOptions,
): Promise<number | null> {
  const session = await getSessionDetails(token, options);
  return session?.userId ?? null;
}

/**
 * Invalidate a session (logout) - soft delete by removing from DB
 */
export async function invalidateSession(token: string): Promise<void> {
  try {
    await db.delete(userSessions).where(sessionTokenMatches(token));
    logger.debug("Session", "Session invalidated");
  } catch (error) {
    logger.error("Session", "Failed to invalidate session", error as Error);
  }
}

export async function invalidateAllSessionsForUser(userId: number): Promise<void> {
  try {
    await db.delete(userSessions).where(eq(userSessions.userId, userId));
    logger.warn("Session", "All sessions invalidated for user", { userId });
  } catch (error) {
    logger.error("Session", "Failed to invalidate all user sessions", error as Error, { userId });
  }
}

/**
 * Cleanup expired sessions (call periodically)
 */
export async function cleanupExpiredSessions(): Promise<number> {
  try {
    const result = await db.delete(userSessions)
      .where(lt(userSessions.expiresAt, new Date()))
      .returning({ id: userSessions.id });
    logger.info("Session", "Cleaned up expired sessions");
    return result.length;
  } catch (error) {
    logger.error("Session", "Failed to cleanup sessions", error as Error);
    return 0;
  }
}

/**
 * The login session behind a stream ticket. The ticket is used up here
 * (single use); the session must still exist, be unexpired, belong to the
 * same user, not be revoked and match the requested tenant.
 * The ticket value is never logged.
 */
async function sessionFromSseTicket(
  ticket: string,
  streamPath: string,
  options?: SessionValidationOptions,
): Promise<Awaited<ReturnType<typeof getSessionDetails>>> {
  try {
    const { consumeSseTicket } = await import("./modules/calls/sse-ticket");
    const claim = await consumeSseTicket(ticket, streamPath);
    if (!claim) return null;
    const session = await db.query.userSessions.findFirst({
      where: and(
        eq(userSessions.id, claim.sessionId),
        eq(userSessions.userId, claim.userId),
        gt(userSessions.expiresAt, new Date()),
      ),
    });
    if (!session) return null;
    const { isTokenRevoked } = await import("./session-management");
    if (session.token && isTokenRevoked(session.token)) return null;
    if (options?.requestedTenantId && session.organizationId && session.organizationId !== options.requestedTenantId) return null;
    if (options?.requestedTenantSlug && session.tenantSlug && session.tenantSlug !== options.requestedTenantSlug) return null;
    return session;
  } catch (error) {
    logger.error("Session", "Failed to check stream ticket", error as Error);
    return null;
  }
}

/**
 * Load user from session/token into request
 * This is the base authentication middleware
 *
 * SECURITY: Only trusts properly signed session tokens, not raw user IDs
 */
export async function loadUser(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (req.user) {
      next();
      return;
    }

    // Support ?auth= query param ONLY for the specific SSE routes that need it
    // (EventSource can't set headers). Scoped narrowly — accepting it on every
    // route would let a session token leak via access logs/history/Referer
    // headers on any endpoint, not just the two that actually require it.
    const SSE_QUERY_AUTH_PATHS = new Set([
      "/api/calls/incoming/stream",
      "/api/personal-chats/stream",
    ]);
    // P2: the two new business-messaging streams carry a :businessId URL
    // param, so req.path (the actual resolved request path, e.g.
    // "/api/business/7/conversations/stream") can never exact-match a Set
    // entry the way the two fixed paths above do -- matched by pattern
    // instead, same narrow "exactly these routes, nothing else" intent as
    // the fixed-path Set (see the comment above SSE_QUERY_AUTH_PATHS's
    // original two entries for why this stays narrowly scoped).
    const SSE_QUERY_AUTH_PATTERNS = [
      /^\/api\/messaging\/business\/\d+\/stream$/,
      /^\/api\/business\/\d+\/conversations\/stream$/,
    ];
    const matchesSseQueryAuthPath = SSE_QUERY_AUTH_PATHS.has(req.path) || SSE_QUERY_AUTH_PATTERNS.some((pattern) => pattern.test(req.path));
    // These streams open with a short single-use ticket bound to the stream
    // (POST /api/realtime/stream-ticket), not the login token. The old
    // ?auth=<login token> form is refused unless SSE_LEGACY_QUERY_TOKEN=allow
    // (an emergency rollback lever only: it puts login tokens back in URLs).
    const requestedBinding = extractRequestedTenantBinding(req);
    let session: Awaited<ReturnType<typeof getSessionDetails>> = null;
    if (matchesSseQueryAuthPath && typeof req.query?.ticket === "string") {
      session = await sessionFromSseTicket(req.query.ticket, req.path, requestedBinding);
    } else {
      const allowQueryToken = matchesSseQueryAuthPath && process.env.SSE_LEGACY_QUERY_TOKEN === "allow";
      const queryAuth = allowQueryToken && typeof req.query?.auth === "string"
        ? req.query.auth
        : null;
      const authHeader = queryAuth
        ? `Bearer ${queryAuth}`
        : req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        next();
        return;
      }
      session = await getSessionDetails(authHeader.slice(7), requestedBinding);
    }

    if (!session) {
      next();
      return;
    }
    // Which login this request came on (SIM re-linking needs a fresh one).
    (req as Request & { authSession?: { id: number; createdAt: Date | null } }).authSession = { id: session.id, createdAt: session.createdAt ?? null };

    const user = await db.query.users.findFirst({
      where: eq(users.id, session.userId),
      with: {
        organization: true,
      },
    });

    if (!user || !user.isActive) {
      next();
      return;
    }

    // A browser (guest) chat account may only use its one business's chat;
    // to everything else it is signed out (modules/messaging/guest-chat.ts).
    if (user.role === "guest") {
      const { guestBusinessId, guestMayUse } = await import("./modules/messaging/guest-chat");
      // baseUrl + path: the full path even inside a mounted router.
      if (!guestMayUse(req.method, (req.baseUrl || "") + req.path, guestBusinessId(user.username))) {
        next();
        return;
      }
    }

    const membership = user.organizationId
      ? (await db.select().from(orgMembers).where(and(
        eq(orgMembers.organizationId, user.organizationId),
        eq(orgMembers.userId, user.id),
      )).limit(1))[0] ?? null
      : null;

    const permissions = buildPermissionSet(
      user.role,
      membership?.memberRole ?? null,
      membership?.permissions,
    );

    req.user = {
      id: user.id,
      username: user.username,
      displayName: (user as { displayName?: string | null }).displayName ?? null,
      email: user.email,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      preferredLanguage: user.preferredLanguage,
      callLanguage: (user as { callLanguage?: string | null }).callLanguage ?? null,
      pushNotificationsEnabled: user.pushNotificationsEnabled,
      translationEnabled: user.translationEnabled,
      role: user.role,
      organizationId: user.organizationId,
      tenantSlug: session.tenantSlug ?? user.organization?.slug ?? null,
      memberRole: membership?.memberRole ?? null,
      permissions,
      sessionId: session.id,
      sessionScope: session.sessionScope,
      mfaVerifiedAt: session.mfaVerifiedAt,
      organization: user.organization ? {
        id: user.organization.id,
        name: user.organization.name,
        slug: user.organization.slug,
        status: user.organization.status,
      } : null,
    };

    setContextUserId(user.id);
    next();
  } catch (error) {
    logger.error("RoleMiddleware", "Failed to load user", error as Error);
    next();
  }
}

/**
 * The request user for a business API key: the business's admin, with the
 * same role and permissions the dashboard gives them (no session).
 * Used only by the business API bridge (modules/messaging/business-api.ts).
 */
export async function buildApiActorUser(userId: number): Promise<Request["user"] | null> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId), with: { organization: true } });
  if (!user || !user.isActive || !user.organizationId) return null;
  const membership = (await db.select().from(orgMembers).where(and(
    eq(orgMembers.organizationId, user.organizationId),
    eq(orgMembers.userId, user.id),
  )).limit(1))[0] ?? null;
  return {
    id: user.id,
    username: user.username,
    displayName: (user as { displayName?: string | null }).displayName ?? null,
    email: user.email,
    phone: user.phone,
    avatarUrl: user.avatarUrl,
    preferredLanguage: user.preferredLanguage,
    callLanguage: (user as { callLanguage?: string | null }).callLanguage ?? null,
    pushNotificationsEnabled: user.pushNotificationsEnabled,
    translationEnabled: user.translationEnabled,
    role: user.role,
    organizationId: user.organizationId,
    tenantSlug: user.organization?.slug ?? null,
    memberRole: membership?.memberRole ?? null,
    permissions: buildPermissionSet(user.role, membership?.memberRole ?? null, membership?.permissions),
    sessionId: null,
    sessionScope: "api_key",
    mfaVerifiedAt: null,
    organization: user.organization ? { id: user.organization.id, name: user.organization.name, slug: user.organization.slug, status: user.organization.status } : null,
  } as unknown as Request["user"];
}

/**
 * Require authentication - user must be logged in
 */
export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({
      success: false,
      message: "Please log in to continue",
    });
    return;
  }
  next();
}

/**
 * Require specific role(s)
 */
export function requireRole(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Please log in to continue",
      });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      logger.warn("RoleMiddleware", "Access denied - insufficient role", {
        userId: req.user.id,
        role: req.user.role,
        requiredRoles: allowedRoles,
      });
      res.status(403).json({
        success: false,
        message: "You don't have permission to access this feature",
      });
      return;
    }

    next();
  };
}

/**
 * Require one or more fine-grained permissions.
 */
export function requirePermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Please log in to continue",
      });
      return;
    }

    if (!hasRequestedPermission(req.user, permission)) {
      logger.warn("RoleMiddleware", "Access denied - missing permission", {
        userId: req.user.id,
        permission,
        permissions: req.user.permissions || [],
      });
      res.status(403).json({
        success: false,
        message: "You don't have permission to perform this action",
      });
      return;
    }

    next();
  };
}

export function requireAnyPermission(...permissions: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Please log in to continue",
      });
      return;
    }

    if (!permissions.some((permission) => hasRequestedPermission(req.user!, permission))) {
      res.status(403).json({
        success: false,
        message: "You don't have permission to perform this action",
      });
      return;
    }

    next();
  };
}

/**
 * Require minimum role level
 */
export function requireMinRole(minRole: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Please log in to continue",
      });
      return;
    }

    const userLevel = getRoleLevel(req.user.role);
    const requiredLevel = getRoleLevel(minRole);

    if (userLevel < requiredLevel) {
      res.status(403).json({
        success: false,
        message: "You don't have permission to access this feature",
      });
      return;
    }

    next();
  };
}

/**
 * Super Admin only access
 */
export function requireSuperAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({
      success: false,
      message: "Please log in to continue",
    });
    return;
  }

  if (req.user.role !== "super_admin") {
    res.status(403).json({
      success: false,
      message: "This feature is only available to platform administrators",
    });
    return;
  }

  next();
}

/**
 * Company Admin or Super Admin access
 */
export function requireCompanyAdminOrAbove(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({
      success: false,
      message: "Please log in to continue",
    });
    return;
  }

  if (
    req.user.role !== "super_admin" &&
    req.user.role !== "company_admin" &&
    req.user.role !== "business"
  ) {
    res.status(403).json({
      success: false,
      message: "This feature requires company administrator access",
    });
    return;
  }

  if (req.user.role === "business" && !req.user.organizationId) {
    res.status(403).json({
      success: false,
      message: "This feature requires an associated organization",
    });
    return;
  }

  next();
}

/**
 * Require user to belong to an approved company
 */
export function requireApprovedCompany(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({
      success: false,
      message: "Please log in to continue",
    });
    return;
  }

  if (req.user.role === "super_admin") {
    next();
    return;
  }

  if (req.user.role === "consumer") {
    next();
    return;
  }

  if (!req.user.organization || req.user.organization.status !== "approved") {
    res.status(403).json({
      success: false,
      message: "Your company is pending approval. Please wait for activation.",
    });
    return;
  }

  next();
}

/**
 * Require access to a specific company (own company or super admin)
 */
export function requireCompanyAccess(companyIdParam: string = "companyId") {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Please log in to continue",
      });
      return;
    }

    const targetCompanyId = Number.parseInt(req.params[companyIdParam], 10);
    if (!Number.isFinite(targetCompanyId)) {
      res.status(400).json({
        success: false,
        message: "Invalid company identifier",
      });
      return;
    }

    if (req.user.role === "super_admin") {
      next();
      return;
    }

    if (req.user.organizationId !== targetCompanyId) {
      res.status(403).json({
        success: false,
        message: "You can only access your own company's data",
      });
      return;
    }

    next();
  };
}

// ============================================================================
// PERMISSION CHECKING HELPERS
// ============================================================================

export function hasPermission(user: AuthenticatedUser | undefined, permission: string): boolean {
  return !!user && hasRequestedPermission(user, permission);
}

export function isSuperAdmin(user: AuthenticatedUser | undefined): boolean {
  return user?.role === "super_admin";
}

export function isCompanyAdmin(user: AuthenticatedUser | undefined): boolean {
  return user?.role === "company_admin";
}

export function isAgent(user: AuthenticatedUser | undefined): boolean {
  return user?.role === "agent";
}

export function isConsumer(user: AuthenticatedUser | undefined): boolean {
  return user?.role === "consumer";
}

export function canManageCompany(user: AuthenticatedUser | undefined, companyId: number): boolean {
  if (!user) {
    return false;
  }
  if (user.role === "super_admin") {
    return true;
  }
  if (user.role === "company_admin" && user.organizationId === companyId) {
    return true;
  }
  return false;
}

export function canAccessCompany(user: AuthenticatedUser | undefined, companyId: number): boolean {
  if (!user) {
    return false;
  }
  if (user.role === "super_admin") {
    return true;
  }
  return user.organizationId === companyId;
}

export async function resolveTenantSlugForOrganization(
  organizationId: number | null | undefined,
): Promise<string | null> {
  if (!organizationId) {
    return null;
  }

  try {
    const organization = await db.query.organizations.findFirst({
      where: eq(organizations.id, organizationId),
    });
    return organization?.slug ?? null;
  } catch (error) {
    logger.warn("RoleMiddleware", "Failed to resolve tenant slug", {
      organizationId,
      error: toHumanReadableError(error instanceof Error ? error.message : String(error)),
    });
    return null;
  }
}
