/**
 * Passkeys (like WhatsApp passkeys): sign in with your fingerprint, face or
 * screen lock instead of waiting for an SMS code. The phone or browser keeps
 * a private key; NeuraTalk keeps only the matching public key, so there is
 * nothing on our side that could be stolen and reused.
 *
 * - A signed-in person adds a passkey (Settings → Passkeys). They get a push
 *   alert and it is written to the audit log.
 * - Sign in: the login page asks the phone/browser for any NeuraTalk passkey;
 *   it unlocks with the screen lock and proves itself. A two-step PIN, if set,
 *   is still asked afterwards (same as SMS sign-in).
 * - People remove passkeys themselves; the super admin can remove all of a
 *   person's passkeys (account taken over).
 * Super admin accounts don't use passkeys (they sign in through /sys).
 */
import type { Express, Request, Response } from "express";
import crypto from "crypto";
import { sql } from "drizzle-orm";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { db } from "../../db";
import { createSession, requireAuth, requireRole } from "../../role-middleware";
import { createAuditLog, AuditHelpers } from "../../audit";
import { describeDevice } from "../../device-label";
import { logger } from "../../observability";
import { rateLimit } from "../../rate-limit";
import { MAX_PASSKEYS_PER_USER, PASSKEY_CHALLENGE_MINUTES, defaultPasskeyName, passkeyConfig } from "./passkey-rules";

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? []) as T[];

type PasskeyRow = {
  id: number; user_id: number; credential_id: string; public_key: string; counter: number;
  transports: string[] | null; name: string; device_type: string | null; backed_up: boolean;
  created_at: string; last_used_at: string | null;
};

export async function ensurePasskeyTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "user_passkeys" (
      "id" serial PRIMARY KEY,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "credential_id" text NOT NULL,
      "public_key" text NOT NULL,
      "counter" bigint NOT NULL DEFAULT 0,
      "transports" text[],
      "name" text NOT NULL,
      "device_type" text,
      "backed_up" boolean NOT NULL DEFAULT false,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "last_used_at" timestamptz
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "user_passkeys_credential" ON "user_passkeys" ("credential_id")`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "user_passkeys_user" ON "user_passkeys" ("user_id")`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "passkey_challenges" (
      "id" text PRIMARY KEY,
      "user_id" integer,
      "kind" text NOT NULL,
      "challenge" text NOT NULL,
      "expires_at" timestamptz NOT NULL
    )`);
}

const config = () => passkeyConfig(process.env);

async function saveChallenge(kind: "register" | "login", challenge: string, userId: number | null): Promise<string> {
  const id = crypto.randomBytes(18).toString("base64url");
  await db.execute(sql`DELETE FROM passkey_challenges WHERE expires_at < now()`).catch(() => undefined);
  await db.execute(sql`
    INSERT INTO passkey_challenges (id, user_id, kind, challenge, expires_at)
    VALUES (${id}, ${userId}, ${kind}, ${challenge}, now() + make_interval(mins => ${PASSKEY_CHALLENGE_MINUTES}))`);
  return id;
}

/** Takes a challenge once: it is deleted whether or not it's still valid. */
async function takeChallenge(id: unknown, kind: "register" | "login", userId: number | null): Promise<string | null> {
  if (typeof id !== "string" || id.length > 64) return null;
  const [r] = rows<{ challenge: string; user_id: number | null; live: boolean }>(await db.execute(sql`
    DELETE FROM passkey_challenges WHERE id = ${id} AND kind = ${kind}
    RETURNING challenge, user_id, (expires_at > now()) AS live`));
  if (!r || !r.live) return null;
  if (userId !== null && Number(r.user_id) !== userId) return null;
  return r.challenge;
}

const view = (p: PasskeyRow) => ({
  id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at,
  syncs: p.backed_up, deviceType: p.device_type,
});

async function myPasskeys(userId: number): Promise<PasskeyRow[]> {
  return rows<PasskeyRow>(await db.execute(sql`SELECT * FROM user_passkeys WHERE user_id = ${userId} ORDER BY created_at DESC`));
}

function alertUser(userId: number, title: string, body: string): void {
  void import("../../firebase-admin")
    .then(({ sendPushNotification }) => sendPushNotification(userId, { title, body, data: { type: "security_passkey" } }))
    .catch((error) => logger.warn("Passkeys", `alert failed for user ${userId}: ${String(error)}`));
}

export function registerPasskeyRoutes(app: Express): void {
  const signInLimiter = rateLimit({ windowMs: 60_000, max: 20, message: "Too many passkey sign-in tries. Wait a minute." });
  // ------------------------------------------------------------ signed in: add / list / rename / remove
  app.get("/api/passkeys", requireAuth, async (req: Request, res: Response) => {
    res.json({ success: true, passkeys: (await myPasskeys(req.user!.id)).map(view), max: MAX_PASSKEYS_PER_USER });
  });

  app.post("/api/passkeys/register/options", requireAuth, async (req: Request, res: Response) => {
    const user = req.user!;
    if (user.role === "super_admin") return res.status(403).json({ error: "Super admin accounts sign in through /sys, not passkeys." });
    const existing = await myPasskeys(user.id);
    if (existing.length >= MAX_PASSKEYS_PER_USER) {
      return res.status(400).json({ error: `You can have up to ${MAX_PASSKEYS_PER_USER} passkeys. Remove an old one first.` });
    }
    const { rpID, rpName } = config();
    const label = (user.displayName?.trim() || user.phone || user.username || `user-${user.id}`).slice(0, 64);
    const options = await generateRegistrationOptions({
      rpName, rpID,
      userName: user.phone || user.username || String(user.id),
      userDisplayName: label,
      userID: new TextEncoder().encode(`nt-${user.id}`),
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: (p.transports ?? undefined) as never })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    const flowId = await saveChallenge("register", options.challenge, user.id);
    res.json({ success: true, flowId, options });
  });

  app.post("/api/passkeys/register/verify", requireAuth, async (req: Request, res: Response) => {
    const user = req.user!;
    const expectedChallenge = await takeChallenge(req.body?.flowId, "register", user.id);
    if (!expectedChallenge) return res.status(400).json({ error: "That took too long. Try adding the passkey again." });
    const { rpID, origins } = config();
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: req.body?.response, expectedChallenge, expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true,
      });
    } catch (e) {
      logger.warn("Passkeys", `register verify failed for user ${user.id}: ${String((e as Error)?.message ?? e)}`);
      return res.status(400).json({ error: "This passkey couldn't be checked. Try again." });
    }
    if (!verification.verified || !verification.registrationInfo) return res.status(400).json({ error: "This passkey couldn't be checked. Try again." });
    const info = verification.registrationInfo;
    const count = (await myPasskeys(user.id)).length;
    if (count >= MAX_PASSKEYS_PER_USER) return res.status(400).json({ error: `You can have up to ${MAX_PASSKEYS_PER_USER} passkeys.` });
    const name = typeof req.body?.name === "string" && req.body.name.trim()
      ? req.body.name.trim().slice(0, 60)
      : defaultPasskeyName(describeDevice(req.headers["user-agent"]), count);
    const inserted = rows<PasskeyRow>(await db.execute(sql`
      INSERT INTO user_passkeys (user_id, credential_id, public_key, counter, transports, name, device_type, backed_up)
      VALUES (${user.id}, ${info.credential.id}, ${Buffer.from(info.credential.publicKey).toString("base64url")}, ${info.credential.counter},
        ${info.credential.transports?.length ? sql`ARRAY[${sql.join(info.credential.transports.map((t) => sql`${t}`), sql`, `)}]::text[]` : null},
        ${name}, ${info.credentialDeviceType}, ${info.credentialBackedUp})
      ON CONFLICT (credential_id) DO NOTHING
      RETURNING *`));
    if (!inserted[0]) return res.status(409).json({ error: "This passkey is already saved." });
    await createAuditLog({ userId: user.id, action: "passkey_added" as never, entityType: "user", entityId: user.id, newValue: { name, device: describeDevice(req.headers["user-agent"]) } }).catch(() => undefined);
    alertUser(user.id, "Passkey added to your NeuraTalk account", `${name}. If this wasn't you, open NeuraTalk → Settings → Passkeys and remove it.`);
    res.status(201).json({ success: true, passkey: view(inserted[0]) });
  });

  app.patch("/api/passkeys/:id", requireAuth, async (req: Request, res: Response) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 60) : "";
    if (!name) return res.status(400).json({ error: "Give the passkey a name." });
    const r = rows<PasskeyRow>(await db.execute(sql`UPDATE user_passkeys SET name = ${name} WHERE id = ${Number(req.params.id) || 0} AND user_id = ${req.user!.id} RETURNING *`));
    if (!r[0]) return res.status(404).json({ error: "Passkey not found." });
    res.json({ success: true, passkey: view(r[0]) });
  });

  app.delete("/api/passkeys/:id", requireAuth, async (req: Request, res: Response) => {
    const r = rows<PasskeyRow>(await db.execute(sql`DELETE FROM user_passkeys WHERE id = ${Number(req.params.id) || 0} AND user_id = ${req.user!.id} RETURNING *`));
    if (!r[0]) return res.status(404).json({ error: "Passkey not found." });
    await createAuditLog({ userId: req.user!.id, action: "passkey_removed" as never, entityType: "user", entityId: req.user!.id, newValue: { name: r[0].name } }).catch(() => undefined);
    res.json({ success: true });
  });

  // ------------------------------------------------------------ sign in (no login yet)
  app.post("/api/auth/passkey/options", signInLimiter, async (_req: Request, res: Response) => {
    const { rpID } = config();
    // No account named: the phone/browser offers whichever NeuraTalk passkey it holds.
    const options = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: [] });
    const flowId = await saveChallenge("login", options.challenge, null);
    res.json({ success: true, flowId, options });
  });

  app.post("/api/auth/passkey/verify", signInLimiter, async (req: Request, res: Response) => {
    const fail = (status = 400, error = "This passkey didn't work. Sign in with your phone number instead.") => res.status(status).json({ success: false, error });
    const expectedChallenge = await takeChallenge(req.body?.flowId, "login", null);
    if (!expectedChallenge) return fail(400, "That took too long. Try again.");
    const credentialId = String(req.body?.response?.id ?? "");
    if (!credentialId || credentialId.length > 1024) return fail();
    const [pk] = rows<PasskeyRow>(await db.execute(sql`SELECT * FROM user_passkeys WHERE credential_id = ${credentialId}`));
    if (!pk) return fail(404, "This passkey isn't linked to a NeuraTalk account any more. Sign in with your phone number.");
    const [owner] = rows<{ id: number; is_active: boolean; role: string; organization_id: number | null; slug: string | null }>(await db.execute(sql`
      SELECT u.id, u.is_active, u.role, u.organization_id, o.slug FROM users u LEFT JOIN organizations o ON o.id = u.organization_id WHERE u.id = ${pk.user_id}`));
    if (!owner?.is_active) return fail(403, "This account is inactive. Please contact support.");
    if (owner.role === "super_admin") return fail(403, "Super admin accounts sign in through /sys.");
    const { rpID, origins } = config();
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: req.body.response, expectedChallenge, expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: pk.credential_id, publicKey: Buffer.from(pk.public_key, "base64url"), counter: Number(pk.counter), transports: (pk.transports ?? undefined) as never },
      });
    } catch (e) {
      logger.warn("Passkeys", `login verify failed for passkey ${pk.id}: ${String((e as Error)?.message ?? e)}`);
      return fail();
    }
    if (!verification.verified) return fail();
    await db.execute(sql`UPDATE user_passkeys SET counter = ${verification.authenticationInfo.newCounter}, last_used_at = now() WHERE id = ${pk.id}`);

    const userAgent = req.headers["user-agent"];
    const ipAddress = req.ip;
    const { twoStepGate } = await import("../../two-step");
    const gate = await twoStepGate(owner.id, { userAgent, ipAddress });
    if (gate) return res.json({ success: true, twoStepRequired: true, ticket: gate.ticket, resetAvailableAt: gate.resetAvailableAt });
    const { buildSessionBinding } = await import("./service");
    const token = await createSession(owner.id, userAgent, ipAddress, buildSessionBinding(owner.organization_id && owner.slug ? { id: owner.organization_id, slug: owner.slug } : null));
    await AuditHelpers.logLogin(owner.id, ipAddress, userAgent, owner.organization_id ?? undefined).catch(() => undefined);
    await createAuditLog({ userId: owner.id, action: "passkey_sign_in" as never, entityType: "user", entityId: owner.id, newValue: { passkey: pk.name } }).catch(() => undefined);
    const { storage } = await import("../../storage");
    const user = await storage.getUser(owner.id);
    res.json({
      success: true, token, userId: owner.id,
      user: user ? { id: user.id, username: user.username, email: user.email, phone: user.phone, role: user.role, displayName: user.displayName, organizationId: user.organizationId } : null,
    });
  });

  // ------------------------------------------------------------ super admin
  app.get("/api/admin/users/:userId/passkeys", requireAuth, requireRole("super_admin"), async (req: Request, res: Response) => {
    res.json({ success: true, passkeys: (await myPasskeys(Number(req.params.userId) || 0)).map(view) });
  });
  app.delete("/api/admin/users/:userId/passkeys", requireAuth, requireRole("super_admin"), async (req: Request, res: Response) => {
    const userId = Number(req.params.userId) || 0;
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) : "";
    const gone = rows<{ id: number }>(await db.execute(sql`DELETE FROM user_passkeys WHERE user_id = ${userId} RETURNING id`));
    await createAuditLog({ userId: req.user!.id, action: "passkeys_removed_by_admin" as never, entityType: "user", entityId: userId, newValue: { count: gone.length, reason: reason || null } }).catch(() => undefined);
    res.json({ success: true, removed: gone.length });
  });
}
