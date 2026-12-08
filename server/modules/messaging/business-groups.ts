/**
 * Business groups, the way WhatsApp's Groups API works
 * (developers.facebook.com/documentation/business-messaging/whatsapp/groups):
 *
 *  - A verified business (WhatsApp: Official Business Account) creates a group with a
 *    subject (up to 128 characters), an optional description (up to 2048) and a join mode:
 *    "auto_approve" (default) or "approval_required" (join requests the business approves).
 *  - Up to 8 participants besides the business, and up to 10,000 groups per business.
 *  - People join only through the invite link; the business can't add anyone by hand.
 *    It can reset the link (old links stop working), remove participants (up to 8 at a time,
 *    and they can't come back through the link), update subject/description/photo, and
 *    delete the group (everyone is removed).
 *  - The business sends text and media. No calls, polls, view once or disappearing messages.
 *  - NeuraTalk can suspend a group (WhatsApp: group_suspend); nobody can post until cleared.
 *  - Webhooks: group.lifecycle_update, group.participants_update, group.settings_update,
 *    group.status_update (same events and fields as WhatsApp's four group webhook fields).
 *
 * It is built on the existing group chats (group_chats, group_chat_members,
 * group_invite_links, group_removed_members): customers see a business group in
 * their normal group list. The business takes part through one account (role "business",
 * shown with the business's name and photo); its team works from the dashboard / app.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { groupChatMembers, groupChats, organizations, users, PERMISSIONS } from "@shared/schema";
import { requireAuth, requireCompanyAccess, requirePermission, requireSuperAdmin } from "../../role-middleware";
import { logger } from "../../observability";

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? []) as T[];

export const MAX_BUSINESS_GROUP_PARTICIPANTS = 8;
export const MAX_GROUPS_PER_BUSINESS = 10_000;
export const MAX_SUBJECT = 128;
export const MAX_DESCRIPTION = 2048;
export const BUSINESS_MEMBER_ROLE = "business";
export type JoinApprovalMode = "auto_approve" | "approval_required";

export async function ensureBusinessGroupTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_groups" (
      "group_id" integer PRIMARY KEY REFERENCES "group_chats"("id") ON DELETE CASCADE,
      "business_id" integer NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "actor_user_id" integer NOT NULL,
      "join_approval_mode" text NOT NULL DEFAULT 'auto_approve',
      "suspended" boolean NOT NULL DEFAULT false,
      "suspended_reason" text,
      "created_by" integer,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "deleted_at" timestamp
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "business_groups_business_idx" ON "business_groups" ("business_id", "deleted_at")`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "business_group_join_requests" (
      "id" serial PRIMARY KEY,
      "group_id" integer NOT NULL REFERENCES "group_chats"("id") ON DELETE CASCADE,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "status" text NOT NULL DEFAULT 'pending',
      "decided_by" integer,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "decided_at" timestamp
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "business_group_join_requests_pending" ON "business_group_join_requests" ("group_id", "user_id") WHERE status = 'pending'`);
}

export interface BusinessGroupInfo {
  groupId: number;
  businessId: number;
  actorUserId: number;
  joinApprovalMode: JoinApprovalMode;
  suspended: boolean;
  name: string;
  logoUrl: string | null;
  verified: boolean;
}

/** The business behind a group, or null for an ordinary group (or a deleted business group). */
export async function businessGroupOf(groupId: number): Promise<BusinessGroupInfo | null> {
  const [r] = rows<{ group_id: number; business_id: number; actor_user_id: number; join_approval_mode: string; suspended: boolean; name: string; logo_url: string | null; verified_at: Date | null }>(await db.execute(sql`
    SELECT bg.group_id, bg.business_id, bg.actor_user_id, bg.join_approval_mode, bg.suspended, o.name, o.logo_url, o.verified_at
    FROM business_groups bg JOIN organizations o ON o.id = bg.business_id
    WHERE bg.group_id = ${groupId} AND bg.deleted_at IS NULL`));
  if (!r) return null;
  return {
    groupId: r.group_id, businessId: r.business_id, actorUserId: r.actor_user_id,
    joinApprovalMode: r.join_approval_mode === "approval_required" ? "approval_required" : "auto_approve",
    suspended: !!r.suspended, name: r.name, logoUrl: r.logo_url, verified: !!r.verified_at,
  };
}

/** Customers in the group (everyone but the business). */
export async function participantCount(groupId: number): Promise<number> {
  const [r] = rows<{ n: number }>(await db.execute(sql`
    SELECT count(*)::int AS n FROM group_chat_members WHERE group_chat_id = ${groupId} AND coalesce(role, 'member') <> ${BUSINESS_MEMBER_ROLE}`));
  return r?.n ?? 0;
}

async function emit(businessId: number, event: "group.lifecycle_update" | "group.participants_update" | "group.settings_update" | "group.status_update", payload: Record<string, unknown>) {
  try {
    const { emitBusinessEvent } = await import("../webhooks/service");
    emitBusinessEvent(businessId, event, payload);
  } catch (error) {
    logger.warn("BusinessGroups", `webhook not sent: ${String(error)}`);
  }
}

async function userSummary(userId: number) {
  const [u] = await db.select({ id: users.id, name: sql<string>`coalesce(nullif(trim(${users.displayName}), ''), ${users.username})`, phone: users.phone })
    .from(users).where(eq(users.id, userId));
  return u ? { userId: u.id, name: u.name, phone: u.phone ?? null } : { userId, name: null, phone: null };
}

// ------------------------------------------------------------- hooks for group-invites / group-chats

/**
 * Someone opened the invite link of a business group and wants in.
 * Returns what to do: join now, wait for approval, or a refusal.
 */
export async function businessGroupJoinGate(group: BusinessGroupInfo, userId: number): Promise<{ action: "join" } | { action: "pending"; requestId: number } | { action: "refuse"; status: number; error: string }> {
  if (group.suspended) return { action: "refuse", status: 403, error: "This group is suspended." };
  if ((await participantCount(group.groupId)) >= MAX_BUSINESS_GROUP_PARTICIPANTS) {
    return { action: "refuse", status: 400, error: `This group is full (${MAX_BUSINESS_GROUP_PARTICIPANTS} people).` };
  }
  if (group.joinApprovalMode !== "approval_required") return { action: "join" };
  const inserted = rows<{ id: number }>(await db.execute(sql`
    INSERT INTO business_group_join_requests (group_id, user_id) VALUES (${group.groupId}, ${userId})
    ON CONFLICT (group_id, user_id) WHERE status = 'pending' DO NOTHING RETURNING id`));
  if (inserted[0]) {
    await emit(group.businessId, "group.participants_update", {
      type: "group_join_request_created", groupId: group.groupId, joinRequestId: inserted[0].id, ...(await userSummary(userId)),
    });
    return { action: "pending", requestId: inserted[0].id };
  }
  const [existing] = rows<{ id: number }>(await db.execute(sql`
    SELECT id FROM business_group_join_requests WHERE group_id = ${group.groupId} AND user_id = ${userId} AND status = 'pending'`));
  return { action: "pending", requestId: existing?.id ?? 0 };
}

/** My pending request to join (for the invite preview). */
export async function pendingJoinRequest(groupId: number, userId: number): Promise<boolean> {
  const r = rows(await db.execute(sql`SELECT 1 FROM business_group_join_requests WHERE group_id = ${groupId} AND user_id = ${userId} AND status = 'pending'`));
  return r.length > 0;
}

/** The person cancels their own request. */
export async function revokeJoinRequest(group: BusinessGroupInfo, userId: number): Promise<boolean> {
  const done = rows<{ id: number }>(await db.execute(sql`
    UPDATE business_group_join_requests SET status = 'revoked', decided_at = now()
    WHERE group_id = ${group.groupId} AND user_id = ${userId} AND status = 'pending' RETURNING id`));
  if (done[0]) {
    await emit(group.businessId, "group.participants_update", {
      type: "group_join_request_revoked", groupId: group.groupId, joinRequestId: done[0].id, ...(await userSummary(userId)),
    });
  }
  return done.length > 0;
}

/** Someone joined (link, or a request the business approved). */
export async function onParticipantJoined(group: BusinessGroupInfo, userId: number, joinRequestId?: number): Promise<void> {
  await emit(group.businessId, "group.participants_update", {
    type: "group_participants_add", reason: joinRequestId ? "join_request_approved" : "invite_link", groupId: group.groupId,
    addedParticipants: [await userSummary(userId)], ...(joinRequestId ? { joinRequestId } : {}),
  });
}

/** A participant left on their own. */
export async function onParticipantLeft(group: BusinessGroupInfo, userId: number): Promise<void> {
  await emit(group.businessId, "group.participants_update", {
    type: "group_participants_remove", initiatedBy: "participant", groupId: group.groupId, removedParticipants: [await userSummary(userId)],
  });
}

/** Who sent it, as customers see it: the business's own name and photo for the business account. */
export function presentSender<T extends { id: number; username?: string | null; avatarUrl?: string | null }>(group: BusinessGroupInfo | null, sender: T | null) {
  if (!group || !sender || sender.id !== group.actorUserId) return sender;
  return { ...sender, username: group.name, avatarUrl: group.logoUrl, isBusiness: true, verified: group.verified };
}

// ------------------------------------------------------------- the business's routes

const createSchema = z.object({
  subject: z.string().trim().min(1, "Give the group a name").max(MAX_SUBJECT, `The name is up to ${MAX_SUBJECT} characters`),
  description: z.string().trim().max(MAX_DESCRIPTION, `The description is up to ${MAX_DESCRIPTION} characters`).optional(),
  joinApprovalMode: z.enum(["auto_approve", "approval_required"]).default("auto_approve"),
});
const updateSchema = z.object({
  subject: z.string().trim().min(1, "The name can't be empty").max(MAX_SUBJECT).optional(),
  description: z.string().trim().max(MAX_DESCRIPTION).optional(),
  joinApprovalMode: z.enum(["auto_approve", "approval_required"]).optional(),
  /** An uploaded /objects/ photo (JPEG or PNG). */
  iconUrl: z.string().trim().regex(/^\/objects\/[A-Za-z0-9/_.-]+$/).refine((v) => !v.includes(".."), "Invalid photo").nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, "Nothing to change");
const sendSchema = z.object({
  content: z.string().trim().max(4096).optional(),
  attachmentUrl: z.string().trim().optional(),
  attachmentTitle: z.string().trim().max(240).optional(),
  attachmentSize: z.number().int().nonnegative().optional(),
  attachmentMime: z.string().trim().max(120).optional(),
  replyToId: z.number().int().positive().optional(),
}).refine((v) => !!v.content || !!v.attachmentUrl, "Write a message or attach a file");

const newCode = () => crypto.randomBytes(12).toString("base64url");

/** A group photo (WhatsApp: JPEG up to 5 MB) is public like any profile picture: people see it before joining. */
async function publishGroupIcon(actorUserId: number, objectPath: string): Promise<string | null> {
  const { ObjectStorageService, ObjectNotFoundError } = await import("../../ai_integrations/object_storage/objectStorage");
  const { getObjectAclPolicy, setObjectAclPolicy } = await import("../../ai_integrations/object_storage/objectAcl");
  try {
    const file = await new ObjectStorageService().getObjectEntityFile(objectPath);
    const [meta] = await file.getMetadata();
    if (!meta.contentType || !["image/jpeg", "image/png"].includes(meta.contentType)) return "The group photo must be a JPEG or PNG image";
    if (typeof meta.size === "number" && meta.size > 5 * 1024 * 1024) return "The group photo must be 5 MB or smaller";
    const existing = await getObjectAclPolicy(file);
    if (existing?.visibility === "public" && existing.owner === String(actorUserId)) return null;
    const { mayClaimUpload } = await import("../../ai_integrations/object_storage/upload-owner");
    if ((existing && existing.owner !== String(actorUserId)) || (!existing && !(await mayClaimUpload(objectPath, actorUserId)))) return "This photo belongs to someone else";
    await setObjectAclPolicy(file, { owner: String(actorUserId), visibility: "public" });
    return null;
  } catch (error) {
    if (error instanceof ObjectNotFoundError) return "The photo was not uploaded. Try again.";
    throw error;
  }
}

async function ownGroup(businessId: number, groupId: number) {
  const g = await businessGroupOf(groupId);
  return g && g.businessId === businessId ? g : null;
}

async function inviteLinkOf(groupId: number) {
  const { inviteUrl } = await import("../../group-invites");
  const [l] = rows<{ code: string; join_count: number; created_at: string }>(await db.execute(sql`SELECT code, join_count, created_at FROM group_invite_links WHERE group_id = ${groupId}`));
  return l ? { url: inviteUrl(l.code), code: l.code, joins: Number(l.join_count), createdAt: l.created_at } : null;
}

async function resetLink(groupId: number, by: number) {
  await db.execute(sql`
    INSERT INTO group_invite_links (group_id, code, created_by) VALUES (${groupId}, ${newCode()}, ${by})
    ON CONFLICT (group_id) DO UPDATE SET code = EXCLUDED.code, created_by = EXCLUDED.created_by, join_count = 0, created_at = now()`);
  return inviteLinkOf(groupId);
}

async function groupDetails(g: BusinessGroupInfo) {
  const [row] = await db.select().from(groupChats).where(eq(groupChats.id, g.groupId));
  const participants = rows<{ user_id: number; name: string; phone: string | null; avatar_url: string | null; joined_at: string }>(await db.execute(sql`
    SELECT m.user_id, coalesce(nullif(trim(u.display_name), ''), u.username) AS name, u.phone, u.avatar_url, m.joined_at
    FROM group_chat_members m JOIN users u ON u.id = m.user_id
    WHERE m.group_chat_id = ${g.groupId} AND coalesce(m.role, 'member') <> ${BUSINESS_MEMBER_ROLE} ORDER BY m.joined_at`));
  const requests = rows<{ id: number; user_id: number; name: string; phone: string | null; created_at: string }>(await db.execute(sql`
    SELECT r.id, r.user_id, coalesce(nullif(trim(u.display_name), ''), u.username) AS name, u.phone, r.created_at
    FROM business_group_join_requests r JOIN users u ON u.id = r.user_id
    WHERE r.group_id = ${g.groupId} AND r.status = 'pending' ORDER BY r.created_at`));
  return {
    id: g.groupId, subject: row?.name ?? "", description: row?.description ?? null, iconUrl: row?.avatarUrl ?? null,
    joinApprovalMode: g.joinApprovalMode, suspended: g.suspended, createdAt: row?.createdAt ?? null,
    totalParticipantCount: participants.length, maxParticipants: MAX_BUSINESS_GROUP_PARTICIPANTS,
    participants: participants.map((p) => ({ userId: p.user_id, name: p.name, phone: p.phone, avatarUrl: p.avatar_url, joinedAt: p.joined_at })),
    joinRequests: requests.map((r) => ({ id: r.id, userId: r.user_id, name: r.name, phone: r.phone, createdAt: r.created_at })),
    inviteLink: await inviteLinkOf(g.groupId),
  };
}

async function removeParticipants(g: BusinessGroupInfo, userIds: number[], by: number) {
  const { recordGroupRemoval } = await import("../../group-invites");
  const removed: Array<Awaited<ReturnType<typeof userSummary>>> = [];
  const failed: Array<{ userId: number; error: string }> = [];
  for (const userId of userIds) {
    if (userId === g.actorUserId) { failed.push({ userId, error: "The business can't be removed" }); continue; }
    const gone = await db.delete(groupChatMembers)
      .where(and(eq(groupChatMembers.groupChatId, g.groupId), eq(groupChatMembers.userId, userId))).returning({ id: groupChatMembers.id });
    if (!gone.length) { failed.push({ userId, error: "Not in this group" }); continue; }
    await recordGroupRemoval(g.groupId, userId, by);
    removed.push(await userSummary(userId));
  }
  if (removed.length || failed.length) {
    await emit(g.businessId, "group.participants_update", {
      type: "group_participants_remove", initiatedBy: "business", groupId: g.groupId, removedParticipants: removed,
      ...(failed.length ? { failedParticipants: failed } : {}),
    });
  }
  return { removed, failed };
}

async function decideRequests(g: BusinessGroupInfo, requestIds: number[], approve: boolean, by: number) {
  const done: number[] = [];
  const failed: Array<{ id: number; error: string }> = [];
  for (const id of requestIds) {
    const [r] = rows<{ user_id: number }>(await db.execute(sql`
      SELECT user_id FROM business_group_join_requests WHERE id = ${id} AND group_id = ${g.groupId} AND status = 'pending'`));
    if (!r) { failed.push({ id, error: "Request not found or already decided" }); continue; }
    if (approve) {
      if ((await participantCount(g.groupId)) >= MAX_BUSINESS_GROUP_PARTICIPANTS) { failed.push({ id, error: `The group is full (${MAX_BUSINESS_GROUP_PARTICIPANTS} people)` }); continue; }
      const [u] = await db.select({ l: users.preferredLanguage }).from(users).where(eq(users.id, r.user_id));
      await db.insert(groupChatMembers).values({ groupChatId: g.groupId, userId: r.user_id, preferredLanguage: u?.l || "en", role: "member" }).onConflictDoNothing();
    }
    await db.execute(sql`UPDATE business_group_join_requests SET status = ${approve ? "approved" : "rejected"}, decided_by = ${by}, decided_at = now() WHERE id = ${id}`);
    done.push(id);
    if (approve) await onParticipantJoined(g, r.user_id, id);
  }
  return { done, failed };
}

export function registerBusinessGroupRoutes(app: Express): void {
  const team = [requireAuth, requireCompanyAccess("businessId"), requirePermission(PERMISSIONS.MESSAGING_SEND)];
  const bad = (res: Response, error: string, status = 400) => res.status(status).json({ success: false, error });
  const ids = (req: Request) => {
    const businessId = Number(req.params.businessId);
    const groupId = req.params.groupId === undefined ? 0 : Number(req.params.groupId);
    return Number.isSafeInteger(businessId) && businessId > 0 && Number.isSafeInteger(groupId) && groupId >= 0 ? { businessId, groupId } : null;
  };
  const load = async (req: Request, res: Response) => {
    const i = ids(req);
    if (!i || !i.groupId) { bad(res, "Invalid id"); return null; }
    const g = await ownGroup(i.businessId, i.groupId);
    if (!g) { bad(res, "Group not found", 404); return null; }
    return g;
  };

  app.get("/api/business/:businessId/groups", ...team, async (req: Request, res: Response) => {
    const i = ids(req);
    if (!i) return bad(res, "Invalid id");
    const list = rows<{ group_id: number; name: string; avatar_url: string | null; created_at: string; suspended: boolean; join_approval_mode: string; participants: number; requests: number; last_message_at: string | null }>(await db.execute(sql`
      SELECT bg.group_id, g.name, g.avatar_url, bg.created_at, bg.suspended, bg.join_approval_mode,
        (SELECT count(*)::int FROM group_chat_members m WHERE m.group_chat_id = bg.group_id AND coalesce(m.role, 'member') <> ${BUSINESS_MEMBER_ROLE}) AS participants,
        (SELECT count(*)::int FROM business_group_join_requests r WHERE r.group_id = bg.group_id AND r.status = 'pending') AS requests,
        (SELECT max(created_at) FROM group_chat_messages gm WHERE gm.group_chat_id = bg.group_id) AS last_message_at
      FROM business_groups bg JOIN group_chats g ON g.id = bg.group_id
      WHERE bg.business_id = ${i.businessId} AND bg.deleted_at IS NULL
      ORDER BY coalesce((SELECT max(created_at) FROM group_chat_messages gm WHERE gm.group_chat_id = bg.group_id), bg.created_at) DESC
      LIMIT 1024`));
    const [org] = await db.select({ verifiedAt: organizations.verifiedAt }).from(organizations).where(eq(organizations.id, i.businessId));
    res.json({
      success: true, canCreate: !!org?.verifiedAt, maxParticipants: MAX_BUSINESS_GROUP_PARTICIPANTS,
      groups: list.map((g) => ({
        id: g.group_id, subject: g.name, iconUrl: g.avatar_url, createdAt: g.created_at, suspended: g.suspended, joinApprovalMode: g.join_approval_mode,
        totalParticipantCount: g.participants, pendingJoinRequests: g.requests, lastMessageAt: g.last_message_at,
      })),
    });
  });

  app.post("/api/business/:businessId/groups", ...team, async (req: Request, res: Response) => {
    const i = ids(req);
    if (!i) return bad(res, "Invalid id");
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Check the details");
    const [org] = await db.select({ verifiedAt: organizations.verifiedAt, name: organizations.name }).from(organizations).where(eq(organizations.id, i.businessId));
    // WhatsApp: groups are for Official Business Accounts only.
    if (!org?.verifiedAt) return res.status(403).json({ success: false, code: "NOT_VERIFIED", error: "Get your business verified (blue tick) to create groups." });
    const [count] = rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM business_groups WHERE business_id = ${i.businessId} AND deleted_at IS NULL`));
    if ((count?.n ?? 0) >= MAX_GROUPS_PER_BUSINESS) return bad(res, `You can have up to ${MAX_GROUPS_PER_BUSINESS.toLocaleString("en-IN")} groups.`);
    const { businessActorUserId } = await import("./api-routes");
    const actor = await businessActorUserId(i.businessId);
    const [group] = await db.insert(groupChats).values({
      name: parsed.data.subject, description: parsed.data.description || null, createdById: actor,
      organizationId: i.businessId, defaultLanguage: "en", isTranslationEnabled: true, isActive: true,
    }).returning();
    const [actorLang] = await db.select({ l: users.preferredLanguage }).from(users).where(eq(users.id, actor));
    await db.insert(groupChatMembers).values({ groupChatId: group.id, userId: actor, preferredLanguage: actorLang?.l || "en", role: BUSINESS_MEMBER_ROLE, nickname: org.name });
    await db.execute(sql`
      INSERT INTO business_groups (group_id, business_id, actor_user_id, join_approval_mode, created_by)
      VALUES (${group.id}, ${i.businessId}, ${actor}, ${parsed.data.joinApprovalMode}, ${req.user!.id})`);
    const link = await resetLink(group.id, req.user!.id);
    await emit(i.businessId, "group.lifecycle_update", {
      type: "group_create", groupId: group.id, subject: group.name, description: group.description, inviteLink: link?.url, joinApprovalMode: parsed.data.joinApprovalMode,
    });
    const g = await businessGroupOf(group.id);
    res.status(201).json({ success: true, group: await groupDetails(g!) });
  });

  app.get("/api/business/:businessId/groups/:groupId", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    res.json({ success: true, group: await groupDetails(g) });
  });

  app.patch("/api/business/:businessId/groups/:groupId", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    const parsed = updateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Check the details");
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.subject !== undefined) set.name = parsed.data.subject;
    if (parsed.data.description !== undefined) set.description = parsed.data.description || null;
    if (parsed.data.iconUrl !== undefined) {
      if (parsed.data.iconUrl) {
        const problem = await publishGroupIcon(req.user!.id, parsed.data.iconUrl);
        if (problem) return bad(res, problem);
      }
      set.avatarUrl = parsed.data.iconUrl;
    }
    await db.update(groupChats).set(set).where(eq(groupChats.id, g.groupId));
    if (parsed.data.joinApprovalMode) {
      await db.execute(sql`UPDATE business_groups SET join_approval_mode = ${parsed.data.joinApprovalMode} WHERE group_id = ${g.groupId}`);
    }
    await emit(g.businessId, "group.settings_update", {
      groupId: g.groupId,
      ...(parsed.data.subject !== undefined ? { groupSubject: { text: parsed.data.subject, updateSuccessful: true } } : {}),
      ...(parsed.data.description !== undefined ? { groupDescription: { text: parsed.data.description, updateSuccessful: true } } : {}),
      ...(parsed.data.iconUrl !== undefined ? { profilePicture: { updateSuccessful: true } } : {}),
      ...(parsed.data.joinApprovalMode ? { joinApprovalMode: parsed.data.joinApprovalMode } : {}),
    });
    res.json({ success: true, group: await groupDetails((await businessGroupOf(g.groupId))!) });
  });

  app.delete("/api/business/:businessId/groups/:groupId", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    // WhatsApp: deleting a group removes every participant, the business included.
    await db.update(groupChats).set({ isActive: false, updatedAt: new Date() }).where(eq(groupChats.id, g.groupId));
    await db.delete(groupChatMembers).where(eq(groupChatMembers.groupChatId, g.groupId));
    await db.execute(sql`DELETE FROM group_invite_links WHERE group_id = ${g.groupId}`);
    await db.execute(sql`UPDATE business_group_join_requests SET status = 'rejected', decided_at = now() WHERE group_id = ${g.groupId} AND status = 'pending'`);
    await db.execute(sql`UPDATE business_groups SET deleted_at = now() WHERE group_id = ${g.groupId}`);
    await emit(g.businessId, "group.lifecycle_update", { type: "group_delete", groupId: g.groupId });
    res.json({ success: true });
  });

  app.get("/api/business/:businessId/groups/:groupId/invite-link", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    res.json({ success: true, inviteLink: await inviteLinkOf(g.groupId) });
  });

  // Reset: a new link; every older link stops working.
  app.post("/api/business/:businessId/groups/:groupId/invite-link", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    res.status(201).json({ success: true, inviteLink: await resetLink(g.groupId, req.user!.id) });
  });

  // Remove participants (up to 8 a time). They can't come back through the link.
  app.delete("/api/business/:businessId/groups/:groupId/participants", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    const parsed = z.object({ userIds: z.array(z.number().int().positive()).min(1, "Pick who to remove").max(MAX_BUSINESS_GROUP_PARTICIPANTS, `Remove up to ${MAX_BUSINESS_GROUP_PARTICIPANTS} people at a time`) }).safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Pick who to remove");
    const result = await removeParticipants(g, Array.from(new Set(parsed.data.userIds)), req.user!.id);
    res.status(result.removed.length ? 200 : 400).json({ success: result.removed.length > 0, ...result, ...(result.removed.length ? {} : { error: result.failed[0]?.error ?? "Nobody removed" }) });
  });

  app.get("/api/business/:businessId/groups/:groupId/join-requests", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    res.json({ success: true, joinRequests: (await groupDetails(g)).joinRequests });
  });

  const decide = (approve: boolean) => async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    const parsed = z.object({ requestIds: z.array(z.number().int().positive()).min(1).max(100) }).safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, "Pick the requests");
    const { done, failed } = await decideRequests(g, Array.from(new Set(parsed.data.requestIds)), approve, req.user!.id);
    res.status(done.length ? 200 : 400).json({
      success: done.length > 0, [approve ? "approvedJoinRequests" : "rejectedJoinRequests"]: done,
      ...(failed.length ? { failedJoinRequests: failed } : {}), ...(done.length ? {} : { error: failed[0]?.error ?? "Nothing changed" }),
    });
  };
  app.post("/api/business/:businessId/groups/:groupId/join-requests", ...team, decide(true));
  app.delete("/api/business/:businessId/groups/:groupId/join-requests", ...team, decide(false));

  // Messages: the business posts as itself (business name and photo); the team member is recorded.
  app.get("/api/business/:businessId/groups/:groupId/messages", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    const { listGroupMessages } = await import("../../group-chats");
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const [actor] = await db.select({ id: users.id, preferredLanguage: users.preferredLanguage }).from(users).where(eq(users.id, g.actorUserId));
    const list = await listGroupMessages({ id: g.actorUserId, preferredLanguage: req.user!.preferredLanguage || actor?.preferredLanguage || "en" }, g.groupId, limit, 0, { markRead: false, forBusiness: true });
    res.json({ success: true, messages: list });
  });

  app.post("/api/business/:businessId/groups/:groupId/messages", ...team, async (req: Request, res: Response) => {
    const g = await load(req, res);
    if (!g) return;
    const parsed = sendSchema.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Write a message");
    const { sendGroupMessage } = await import("../../group-chats");
    const [actor] = await db.select({ preferredLanguage: users.preferredLanguage }).from(users).where(eq(users.id, g.actorUserId));
    const [agent] = await db.select({ name: sql<string>`coalesce(nullif(trim(${users.displayName}), ''), ${users.username})` }).from(users).where(eq(users.id, req.user!.id));
    const body = parsed.data.attachmentUrl
      ? { messageType: "attachment", ...parsed.data, content: parsed.data.content || undefined }
      : { messageType: "text", content: parsed.data.content, replyToId: parsed.data.replyToId };
    const out = await sendGroupMessage({ id: g.actorUserId, preferredLanguage: actor?.preferredLanguage ?? null }, g.groupId, body, {
      sentByAgent: { id: req.user!.id, name: agent?.name ?? null },
      // The team member uploaded the file; the business account posts it.
      attachmentOwnerId: req.user!.id,
    });
    res.status(out.status).json(out.status < 300 ? { success: true, message: out.body } : { success: false, ...(out.body as object) });
  });

  // ------------------------------------------------------------- NeuraTalk (super admin)
  app.get("/api/admin/business-groups", requireAuth, requireSuperAdmin, async (req: Request, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
    const list = rows<{ group_id: number; subject: string; business_id: number; business: string; suspended: boolean; suspended_reason: string | null; created_at: string; participants: number; messages: number; reports: number }>(await db.execute(sql`
      SELECT bg.group_id, g.name AS subject, bg.business_id, o.name AS business, bg.suspended, bg.suspended_reason, bg.created_at,
        (SELECT count(*)::int FROM group_chat_members m WHERE m.group_chat_id = bg.group_id AND coalesce(m.role, 'member') <> ${BUSINESS_MEMBER_ROLE}) AS participants,
        (SELECT count(*)::int FROM group_chat_messages gm WHERE gm.group_chat_id = bg.group_id) AS messages,
        0 AS reports
      FROM business_groups bg JOIN group_chats g ON g.id = bg.group_id JOIN organizations o ON o.id = bg.business_id
      WHERE bg.deleted_at IS NULL ${q ? sql`AND (g.name ILIKE ${"%" + q + "%"} OR o.name ILIKE ${"%" + q + "%"})` : sql``}
      ORDER BY bg.suspended DESC, bg.created_at DESC LIMIT 200`));
    res.json({
      success: true,
      groups: list.map((r) => ({
        id: r.group_id, subject: r.subject, businessId: r.business_id, business: r.business, suspended: r.suspended,
        suspendedReason: r.suspended_reason, createdAt: r.created_at, participants: r.participants, messages: r.messages,
      })),
    });
  });

  const setSuspended = (suspend: boolean) => async (req: Request, res: Response) => {
    const groupId = Number(req.params.groupId);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return bad(res, "Invalid id");
    const parsed = z.object({ reason: z.string().trim().max(500).optional() }).safeParse(req.body ?? {});
    if (suspend && !parsed.data?.reason) return bad(res, "Give a reason (the business sees it)");
    const [row] = rows<{ business_id: number }>(await db.execute(sql`
      UPDATE business_groups SET suspended = ${suspend}, suspended_reason = ${suspend ? parsed.data!.reason! : null}
      WHERE group_id = ${groupId} AND deleted_at IS NULL RETURNING business_id`));
    if (!row) return bad(res, "Group not found", 404);
    await emit(row.business_id, "group.status_update", { type: suspend ? "group_suspend" : "group_suspend_cleared", groupId, ...(suspend ? { reason: parsed.data!.reason } : {}) });
    logger.info("BusinessGroups", suspend ? "Suspended" : "Suspension cleared", { groupId, by: req.user!.id });
    res.json({ success: true });
  };
  app.post("/api/admin/business-groups/:groupId/suspend", requireAuth, requireSuperAdmin, setSuspended(true));
  app.post("/api/admin/business-groups/:groupId/unsuspend", requireAuth, requireSuperAdmin, setSuspended(false));
}
