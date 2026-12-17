import { Router, Request, Response } from "express";
import { requireSimLinked } from "./modules/compliance/sim-binding";
import { db } from "./db";
import { groupChats, groupChatMembers, groupChatMessages, users } from "@shared/schema";
import { eq, and, desc, inArray, sql } from "drizzle-orm";
import { ObjectStorageService } from "./ai_integrations/object_storage";
import { ObjectNotFoundError } from "./ai_integrations/object_storage/objectStorage";
import { getObjectAclPolicy, setObjectAclPolicy, ObjectAccessGroupType, ObjectPermission } from "./ai_integrations/object_storage/objectAcl";

const GROUP_ATTACHMENT_TYPES = new Set(["attachment", "file", "voice_note", "sticker"]);

/** Lets every current member of the group read a file the sender uploaded.
 * Returns an error message if the file can't be used. */
async function finalizeGroupAttachment(senderId: number, groupId: number, objectPath: string, membersCanRead = true): Promise<string | null> {
  if (!objectPath.startsWith("/objects/")) return "Invalid attachment.";
  try {
    const file = await new ObjectStorageService().getObjectEntityFile(objectPath);
    const existing = await getObjectAclPolicy(file);
    const { mayClaimUpload } = await import("./ai_integrations/object_storage/upload-owner");
    if ((existing && existing.owner !== String(senderId)) || (!existing && !(await mayClaimUpload(objectPath, senderId)))) {
      return "This attachment belongs to someone else.";
    }
    const rules = (existing?.aclRules ?? []).filter(
      (r) => !(r.group.type === ObjectAccessGroupType.GROUP_CHAT_MEMBER && r.group.id === String(groupId)),
    );
    // View once: members open it only through the one-time link, never directly.
    if (membersCanRead) rules.push({ group: { type: ObjectAccessGroupType.GROUP_CHAT_MEMBER, id: String(groupId) }, permission: ObjectPermission.READ });
    await setObjectAclPolicy(file, { owner: String(senderId), visibility: "private", aclRules: rules });
    return null;
  } catch (err) {
    if (err instanceof ObjectNotFoundError) return "The attachment was not uploaded. Please try again.";
    throw err;
  }
}

function groupMessagePreview(messageType: string, content: string, title?: string): string {
  if (messageType === "attachment") return "📷 Photo";
  if (messageType === "voice_note") return "🎤 Voice message";
  if (messageType === "location") return "📍 Location";
  if (messageType === "file") {
    const name = title || content || "File";
    return /\.(mp4|mov|webm|3gp|mkv|avi|mpeg|m4v)$/i.test(name) ? "🎥 Video" : `📄 ${name}`;
  }
  return content;
}
import { speechToText, textToSpeech } from "./ai_integrations/audio/client";
import crypto from "crypto";
import { openai } from "./ai_integrations/audio/client";
import { Readable } from "stream";
import { requireAuth } from "./role-middleware";
import { sendPushNotification } from "./firebase-admin";
import { groupChatSendLimiter } from "./rate-limit";
import { contactInputSchema, contactMetadata, extrasForViewer, extrasPreview, pollInputSchema, pollMetadata } from "./chat-extras";
import { mayPostInGroup } from "./communities";

/**
 * A member reads and hears the group in their own profile language. The
 * per-member column defaulted to "en" (the app always sent "en" when adding
 * someone), so a Telugu speaker saw every message in English.
 */
async function groupMemberLanguages(groupId: number): Promise<Array<{ userId: number; language: string }>> {
  const rows = await db.select({
    userId: groupChatMembers.userId,
    memberLanguage: groupChatMembers.preferredLanguage,
    profileLanguage: users.preferredLanguage,
  }).from(groupChatMembers)
    .leftJoin(users, eq(users.id, groupChatMembers.userId))
    .where(eq(groupChatMembers.groupChatId, groupId));
  return rows.map((r) => ({ userId: r.userId, language: r.profileLanguage || r.memberLanguage || "en" }));
}

async function profileLanguageOf(userId: number): Promise<string | null> {
  const [row] = await db.select({ language: users.preferredLanguage }).from(users).where(eq(users.id, userId));
  return row?.language || null;
}
import { isTranslationConsentDenied } from "./translation-consent";
import { translateChatText } from "./translation/chat-translate";
import { mayTranslateChatFor, recordChatTranslations } from "./ai-chat-usage";
import { isSenderBlockedInGroup } from "./group-chat-blocking";
export { isSenderBlockedInGroup } from "./group-chat-blocking";

const objectStorage = new ObjectStorageService();
const router = Router();

const ENCRYPTION_ALGORITHM = "aes-256-gcm";

function getEncryptionKey(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET required");
  return crypto.scryptSync(secret, "group-chat-salt", 32);
}

function encrypt(text: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;
}

function decrypt(encryptedText: string): string {
  const [ivHex, authTagHex, encrypted] = encryptedText.split(":");
  const key = getEncryptionKey();
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// The 23 languages people can pick, the same list as the website, the admin
// panel (supported_languages seed) and the app (flutter_app/lib/utils/languages.dart).
//
// "voice" is kept separate from text on purpose. Text (chat) translation is
// done by the chat translator, which names all 23. Odia, Italian and Dutch have
// Azure voices mapped in azure-service.ts, but spoken output for them has not
// been tested end to end, so they are not offered for voice (face-to-face) yet.
// History: Italian was once removed here because it had no voice mapped and
// silently fell back to an English voice.
export const GROUP_CHAT_LANGUAGES = [
  { code: "en", name: "English", voice: true },
  { code: "es", name: "Spanish", voice: true },
  { code: "hi", name: "Hindi", voice: true },
  { code: "te", name: "Telugu", voice: true },
  { code: "ta", name: "Tamil", voice: true },
  { code: "kn", name: "Kannada", voice: true },
  { code: "ml", name: "Malayalam", voice: true },
  { code: "mr", name: "Marathi", voice: true },
  { code: "gu", name: "Gujarati", voice: true },
  { code: "bn", name: "Bengali", voice: true },
  { code: "pa", name: "Punjabi", voice: true },
  { code: "ur", name: "Urdu", voice: true },
  { code: "fr", name: "French", voice: true },
  { code: "de", name: "German", voice: true },
  { code: "ja", name: "Japanese", voice: true },
  { code: "ko", name: "Korean", voice: true },
  { code: "zh", name: "Chinese", voice: true },
  { code: "ar", name: "Arabic", voice: true },
  { code: "pt", name: "Portuguese", voice: true },
  { code: "ru", name: "Russian", voice: true },
  { code: "or", name: "Odia", voice: false },
  { code: "it", name: "Italian", voice: false },
  { code: "nl", name: "Dutch", voice: false },
] as const;

/**
 * Default: the voice-ready languages only, in the old shape. App builds up to
 * 2.0.12 use this one list for both the profile picker and the face-to-face
 * (voice) picker, so it must not offer a language whose voice is unverified.
 * `?include=text`: all languages, with `text` and `voice` flags.
 */
export function languagesFor(include: unknown) {
  if (include === "text") {
    return GROUP_CHAT_LANGUAGES.map((l) => ({ code: l.code, name: l.name, text: true, voice: l.voice }));
  }
  return GROUP_CHAT_LANGUAGES.filter((l) => l.voice).map((l) => ({ code: l.code, name: l.name }));
}

async function translateText(text: string, fromLang: string, toLang: string): Promise<string> {
  if (fromLang === toLang) return text;
  return translateChatText(text, fromLang, toLang);
}

async function detectLanguageRaw(text: string): Promise<string> {
  // 1. Try Azure language detection first
  try {
    const { isAzureTranslatorAvailable, azureDetectLanguage } = await import("./azure-service");
    if (isAzureTranslatorAvailable()) {
      return await azureDetectLanguage(text);
    }
  } catch {
    // Azure not available
  }

  // 2. OpenAI fallback
  try {
    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "Detect language. Reply with ONLY the ISO 639-1 code (e.g., 'en', 'hi', 'te')." },
        { role: "user", content: text }
      ],
      max_tokens: 5
    });
    return (response.choices[0]?.message?.content?.trim().toLowerCase() || "en").slice(0, 2);
  } catch {
    return "en";
  }
}

// Short, casual, romanized Indian-language text is frequently misidentified
// by generic language-ID as an unrelated language (real production data from
// the 1:1 chat path showed this exact failure -- Telugu words tagged as
// Malay, Polish, Tagalog, Finnish). When the raw detection doesn't match the
// sender's own known language and the message is short, trust the sender's
// profile language instead of the wild guess.
async function detectLanguage(text: string, senderLanguage?: string): Promise<string> {
  const detected = await detectLanguageRaw(text);
  const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
  if (senderLanguage && senderLanguage !== detected && wordCount <= 5) {
    return senderLanguage;
  }
  return detected;
}

router.get("/api/group-chats/languages", (req: Request, res: Response) => {
  res.json(languagesFor(req.query.include));
});

router.post("/api/group-chats", requireAuth, async (req: Request, res: Response) => {
  try {
    const createdById = req.user!.id;
    const { name, description, organizationId, defaultLanguage } = req.body;
    
    if (!name) {
      return res.status(400).json({ error: "Name required" });
    }
    
    const group = await db.insert(groupChats).values({
      name,
      description: description || null,
      createdById,
      organizationId: organizationId || req.user?.organizationId || null,
      defaultLanguage: defaultLanguage || "en",
      isTranslationEnabled: true,
      isActive: true,
    }).returning();
    
    await db.insert(groupChatMembers).values({
      groupChatId: group[0].id,
      userId: createdById,
      preferredLanguage: (await profileLanguageOf(createdById)) || defaultLanguage || "en",
      role: "admin",
    });
    
    res.status(201).json(group[0]);
  } catch (error) {
    console.error("Error creating group chat:", error);
    res.status(500).json({ error: "Failed to create group chat" });
  }
});

router.get("/api/group-chats/my-groups", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    
    // A business account's own groups are run from Business tools, not the personal group list.
    const memberships = await db.select({
      groupChatId: groupChatMembers.groupChatId,
    }).from(groupChatMembers).where(and(eq(groupChatMembers.userId, userId), sql`coalesce(${groupChatMembers.role}, 'member') <> 'business'`));
    
    if (memberships.length === 0) {
      return res.json([]);
    }
    
    const groupIds = memberships.map(m => m.groupChatId);
    
    const groups = await db.select().from(groupChats)
      .where(and(
        inArray(groupChats.id, groupIds),
        eq(groupChats.isActive, true)
      ))
      .orderBy(desc(groupChats.updatedAt));
    
    const groupsWithMembers = await Promise.all(groups.map(async (group) => {
      const members = await db.select({
        userId: groupChatMembers.userId,
        preferredLanguage: groupChatMembers.preferredLanguage,
        role: groupChatMembers.role,
        nickname: groupChatMembers.nickname,
      }).from(groupChatMembers).where(eq(groupChatMembers.groupChatId, group.id));
      // Newest message for the chat list (in the reader's language when translated).
      const [last] = await db.select({
        senderId: groupChatMessages.senderId, content: groupChatMessages.originalContent, translations: groupChatMessages.translations,
        messageType: groupChatMessages.messageType, createdAt: groupChatMessages.createdAt,
      }).from(groupChatMessages)
        .where(and(eq(groupChatMessages.groupChatId, group.id), eq(groupChatMessages.isDeleted, false)))
        .orderBy(desc(groupChatMessages.createdAt)).limit(1);
      const lang = req.user!.preferredLanguage || "en";
      const lastText = last ? ((last.translations as Record<string, string> | null)?.[lang] ?? last.content ?? "") : null;
      const { businessGroupOf } = await import("./modules/messaging/business-groups");
      const biz = await businessGroupOf(group.id);
      return {
        ...group, members,
        // A business group: the business's name, logo and tick (like WhatsApp business groups).
        business: biz ? { id: biz.businessId, name: biz.name, logoUrl: biz.logoUrl, verified: biz.verified, suspended: biz.suspended } : null,
        lastMessage: last ? { preview: groupMessagePreview(last.messageType || "text", lastText ?? "", undefined).slice(0, 120), createdAt: last.createdAt, isMine: last.senderId === userId } : null,
      };
    }));
    
    res.json(groupsWithMembers);
  } catch (error) {
    console.error("Error fetching group chats:", error);
    res.status(500).json({ error: "Failed to fetch group chats" });
  }
});

router.get("/api/group-chats/:groupId", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    
    const membership = await db.select().from(groupChatMembers)
      .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, userId)));
    if (membership.length === 0) {
      return res.status(403).json({ error: "Not a member of this group" });
    }
    
    const group = await db.select().from(groupChats).where(eq(groupChats.id, groupId));
    if (group.length === 0) {
      return res.status(404).json({ error: "Group not found" });
    }
    
    const members = await db.select({
      id: groupChatMembers.id,
      userId: groupChatMembers.userId,
      preferredLanguage: groupChatMembers.preferredLanguage,
      role: groupChatMembers.role,
      nickname: groupChatMembers.nickname,
      isMuted: groupChatMembers.isMuted,
      joinedAt: groupChatMembers.joinedAt,
    }).from(groupChatMembers).where(eq(groupChatMembers.groupChatId, groupId));
    
    const memberUserIds = members.map(m => m.userId);
    const memberUsers = memberUserIds.length > 0 
      ? await db.select({
          id: users.id,
          // Apps show this as the member's name: the profile name when set.
          username: sql<string>`coalesce(nullif(trim(${users.displayName}), ''), ${users.username})`,
          email: users.email,
          avatarUrl: users.avatarUrl,
        }).from(users).where(inArray(users.id, memberUserIds))
      : [];
    
    const { businessGroupOf } = await import("./modules/messaging/business-groups");
    const bizGroup = await businessGroupOf(groupId);
    const membersWithInfo = members.map(m => {
      const user = memberUsers.find(u => u.id === m.userId) || null;
      // The business takes part as itself: its name and logo, never the owner's personal profile.
      if (bizGroup && m.userId === bizGroup.actorUserId) {
        return { ...m, user: user ? { id: user.id, username: bizGroup.name, email: null, avatarUrl: bizGroup.logoUrl } : null, isBusiness: true };
      }
      // Strangers meet in business groups: members see each other's names, not emails.
      return { ...m, user: bizGroup && user ? { ...user, email: null } : user };
    });
    
    res.json({
      ...group[0], members: membersWithInfo,
      business: bizGroup ? { id: bizGroup.businessId, name: bizGroup.name, logoUrl: bizGroup.logoUrl, verified: bizGroup.verified, suspended: bizGroup.suspended } : null,
    });
  } catch (error) {
    console.error("Error fetching group chat:", error);
    res.status(500).json({ error: "Failed to fetch group chat" });
  }
});

router.post("/api/group-chats/:groupId/members", requireAuth, async (req: Request, res: Response) => {
  try {
    const requesterId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const { userId, preferredLanguage } = req.body;
    
    const requesterMember = await db.select().from(groupChatMembers)
      .where(and(
        eq(groupChatMembers.groupChatId, groupId),
        eq(groupChatMembers.userId, requesterId)
      ));
    if (requesterMember.length === 0 || !["admin", "moderator"].includes(requesterMember[0].role || "")) {
      return res.status(403).json({ error: "Only admins can add members" });
    }
    
    if (!userId) {
      return res.status(400).json({ error: "User ID required" });
    }
    const { businessGroupOf: bizOf } = await import("./modules/messaging/business-groups");
    if (await bizOf(groupId)) {
      return res.status(400).json({ error: "People join business groups only through the invite link." });
    }
    
    const existing = await db.select().from(groupChatMembers)
      .where(and(
        eq(groupChatMembers.groupChatId, groupId),
        eq(groupChatMembers.userId, userId)
      ));
    
    if (existing.length > 0) {
      return res.status(400).json({ error: "User already in group" });
    }
    
    const member = await db.insert(groupChatMembers).values({
      groupChatId: groupId,
      userId,
      preferredLanguage: (await profileLanguageOf(Number(userId))) || preferredLanguage || "en",
      role: "member",
    }).returning();
    const { clearGroupRemoval } = await import("./group-invites");
    await clearGroupRemoval(groupId, Number(userId));

    res.status(201).json(member[0]);
  } catch (error) {
    console.error("Error adding member:", error);
    res.status(500).json({ error: "Failed to add member" });
  }
});

router.patch("/api/group-chats/:groupId/members/:userId", requireAuth, async (req: Request, res: Response) => {
  try {
    const requesterId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const userId = parseInt(req.params.userId);
    const { preferredLanguage, nickname, isMuted, role } = req.body;
    
    const requesterMember = await db.select().from(groupChatMembers)
      .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, requesterId)));
    
    const isAdmin = requesterMember.length > 0 && requesterMember[0].role === "admin";
    
    if (userId !== requesterId && !isAdmin) {
      return res.status(403).json({ error: "Only admins can modify other members" });
    }
    
    const updateData: Record<string, any> = {};
    
    if (isAdmin) {
      if (preferredLanguage) updateData.preferredLanguage = preferredLanguage;
      if (nickname !== undefined) updateData.nickname = nickname;
      if (isMuted !== undefined) updateData.isMuted = isMuted;
      if (role && ["admin", "moderator", "member"].includes(role)) updateData.role = role;
    } else {
      if (preferredLanguage) updateData.preferredLanguage = preferredLanguage;
      if (nickname !== undefined) updateData.nickname = nickname;
    }
    
    await db.update(groupChatMembers)
      .set(updateData)
      .where(and(
        eq(groupChatMembers.groupChatId, groupId),
        eq(groupChatMembers.userId, userId)
      ));
    
    res.json({ success: true });
  } catch (error) {
    console.error("Error updating member:", error);
    res.status(500).json({ error: "Failed to update member" });
  }
});

router.delete("/api/group-chats/:groupId/members/:userId", requireAuth, async (req: Request, res: Response) => {
  try {
    const requesterId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const userId = parseInt(req.params.userId);
    
    if (userId !== requesterId) {
      const requesterMember = await db.select().from(groupChatMembers)
        .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, requesterId)));
      if (requesterMember.length === 0 || requesterMember[0].role !== "admin") {
        return res.status(403).json({ error: "Only admins can remove members" });
      }
    }
    
    const { businessGroupOf: bizOf, onParticipantLeft } = await import("./modules/messaging/business-groups");
    const bizGroup = await bizOf(groupId);
    if (bizGroup && userId === bizGroup.actorUserId) {
      return res.status(400).json({ error: "The business can't leave its own group. Delete the group from Business tools instead." });
    }
    const gone = await db.delete(groupChatMembers)
      .where(and(
        eq(groupChatMembers.groupChatId, groupId),
        eq(groupChatMembers.userId, userId)
      )).returning({ id: groupChatMembers.id });
    if (bizGroup && gone.length && userId === requesterId) await onParticipantLeft(bizGroup, userId);
    // Removed by an admin: the invite link can't bring them back.
    if (userId !== requesterId) {
      const { recordGroupRemoval } = await import("./group-invites");
      await recordGroupRemoval(groupId, userId, requesterId);
    }

    res.json({ success: true });
  } catch (error) {
    console.error("Error removing member:", error);
    res.status(500).json({ error: "Failed to remove member" });
  }
});

/** The result of sending a group message: an HTTP status and the JSON body. */
const groupSendResult = (status: number, body: unknown) => ({ status, body });

/**
 * Sends a message to a group as `sender` (a member). Used by the group chat route
 * and by business groups (the business account posts; the team member is recorded).
 */
export async function sendGroupMessage(
  sender: { id: number; preferredLanguage?: string | null },
  groupId: number,
  body: any,
  opts: { sentByAgent?: { id: number; name: string | null }; attachmentOwnerId?: number; extraMetadata?: Record<string, unknown> } = {},
): Promise<{ status: number; body: unknown }> {
    const senderId = sender.id;
    const { messageType, originalLanguage, replyToId, attachmentUrl, attachmentTitle, attachmentSize, attachmentMime } = body;
    const isAttachment = GROUP_ATTACHMENT_TYPES.has(messageType) && typeof attachmentUrl === "string";
    const extraMeta: Record<string, unknown> = {};
    let extraContent: string | null = null;
    if (messageType === "poll") {
      const poll = pollInputSchema.safeParse(body?.poll);
      if (!poll.success) return groupSendResult(400, { error: poll.error.issues[0]?.message || "Add a question and at least two options." });
      Object.assign(extraMeta, pollMetadata(poll.data));
      extraContent = poll.data.question;
    } else if (messageType === "contact") {
      const contact = contactInputSchema.safeParse(body?.contact);
      if (!contact.success) return groupSendResult(400, { error: "Pick a contact to share." });
      Object.assign(extraMeta, await contactMetadata(contact.data));
      extraContent = contact.data.name;
    }
    const viewOnce = body?.viewOnce === true;
    if (viewOnce) {
      const mime = typeof attachmentMime === "string" ? attachmentMime : (messageType === "attachment" ? "image/" : "");
      if (!isAttachment || messageType === "voice_note" || messageType === "sticker" || !/^(image|video)\//.test(mime)) {
        return groupSendResult(400, { error: "Only photos and videos can be sent as view once." });
      }
      extraMeta.viewOnce = true;
    }
    // A shared location is just coordinates ("geo:lat,lng"), never a stored file.
    const isLocation = messageType === "location" && typeof attachmentUrl === "string"
      && /^geo:-?\d{1,2}(\.\d{1,10})?,-?\d{1,3}(\.\d{1,10})?$/.test(attachmentUrl);
    const content: string = extraContent ?? (typeof body.content === "string" && body.content.trim()
      ? body.content
      : (isAttachment || isLocation ? (typeof attachmentTitle === "string" && attachmentTitle.trim() ? attachmentTitle : "Location") : ""));
    
    if (!content) {
      return groupSendResult(400, { error: "Content required" });
    }
    if (messageType && messageType !== "text" && messageType !== "poll" && messageType !== "contact" && !isAttachment && !isLocation) {
      return groupSendResult(400, { error: "Unsupported message type" });
    }
    
    const senderMember = await db.select().from(groupChatMembers)
      .where(and(
        eq(groupChatMembers.groupChatId, groupId),
        eq(groupChatMembers.userId, senderId)
      ));
    
    if (senderMember.length === 0) {
      return groupSendResult(403, { error: "Not a member of this group" });
    }

    if (await isSenderBlockedInGroup(groupId, senderId)) {
      return groupSendResult(403, { error: "You can't message this group.", code: "BLOCKED" });
    }
    if (!(await mayPostInGroup(groupId, senderId))) {
      return groupSendResult(403, { error: "Only admins can send messages in this group.", code: "ADMINS_ONLY" });
    }
    // A business group (WhatsApp Groups API): suspended groups are read-only; no view once;
    // the business itself sends only text, photos, videos, documents and voice.
    const { businessGroupOf } = await import("./modules/messaging/business-groups");
    const bizGroup = await businessGroupOf(groupId);
    if (bizGroup?.suspended) return groupSendResult(403, { error: "This group is suspended.", code: "GROUP_SUSPENDED" });
    if (bizGroup && senderId === bizGroup.actorUserId) {
      const { getEnforcement } = await import("./modules/messaging/policy");
      const enforcement = await getEnforcement(bizGroup.businessId);
      if (enforcement.level === "locked" || enforcement.level === "disabled") {
        return groupSendResult(403, { error: `NeuraTalk ${enforcement.level} this business account: ${enforcement.action!.reason}`, code: enforcement.level === "locked" ? "ACCOUNT_LOCKED" : "ACCOUNT_DISABLED" });
      }
    }
    if (bizGroup && viewOnce) return groupSendResult(400, { error: "View once isn't available in business groups." });
    if (bizGroup && senderId === bizGroup.actorUserId && messageType && !["text", "attachment", "voice_note"].includes(messageType)) {
      return groupSendResult(400, { error: "A business can send text, photos, videos, documents and voice messages to a group." });
    }

    if (isAttachment) {
      const problem = await finalizeGroupAttachment(opts.attachmentOwnerId ?? senderId, groupId, attachmentUrl, !viewOnce);
      if (problem) return groupSendResult(problem.startsWith("This attachment") ? 403 : 400, { error: problem });
    }

    const detectedLang = originalLanguage || await detectLanguage(content, sender.preferredLanguage || senderMember[0]?.preferredLanguage || undefined);
    
    const members = await groupMemberLanguages(groupId);
    
    const targetLanguages = Array.from(new Set(members.map(m => m.language)));

    // P0-4: same consentTranslation gate as personal chat -- without this,
    // a user with consent explicitly revoked in personal chat could bypass
    // it simply by sending the same content through a group instead. No
    // metadata column exists on groupChatMessages to record a "not
    // translated -- no consent" reason (unlike personal chat's jsonb
    // metadata field), so this intentionally does not add one -- adding it
    // would require a schema migration, which this fix avoids per scope.
    const [groupSenderRow] = await db.select({ consentTranslation: users.consentTranslation, consentTimestamp: users.consentTimestamp }).from(users).where(eq(users.id, senderId));
    const groupTranslationConsentDenied = isTranslationConsentDenied(groupSenderRow?.consentTranslation, groupSenderRow?.consentTimestamp);

    const translations: Record<string, string> = {};
    // File names and captions of photos/videos/files are not translated.
    const groupTargets = targetLanguages.filter((lang) => lang !== detectedLang);
    if (!groupTranslationConsentDenied && !isAttachment && !isLocation && messageType !== "contact"
      && groupTargets.length > 0 && await mayTranslateChatFor(senderId)) {
      for (const targetLang of groupTargets) {
        translations[targetLang] = await translateText(content, detectedLang, targetLang);
      }
      void recordChatTranslations(senderId, 1);
    }
    
    // @mentions: only real members of this group (never the sender).
    const memberIds = new Set(members.map((m) => m.userId));
    const mentions: number[] = Array.isArray(body.mentions)
      ? Array.from(new Set((body.mentions as unknown[]).map(Number)))
          .filter((id) => Number.isSafeInteger(id) && id !== senderId && memberIds.has(id))
          .slice(0, 50)
      : [];

    const message = await db.insert(groupChatMessages).values({
      groupChatId: groupId,
      senderId,
      messageType: messageType || "text",
      originalContent: content,
      originalLanguage: detectedLang,
      translations,
      replyToId: replyToId || null,
      metadata: {
        ...(isLocation
          ? { attachmentUrl, attachmentTitle: typeof attachmentTitle === "string" ? attachmentTitle.slice(0, 240) : null }
          : isAttachment
          ? {
              attachmentUrl,
              attachmentTitle: typeof attachmentTitle === "string" ? attachmentTitle.slice(0, 240) : null,
              attachmentSize: Number.isFinite(attachmentSize) ? attachmentSize : null,
              attachmentMime: typeof attachmentMime === "string" ? attachmentMime.slice(0, 120) : null,
            }
          : {}),
        ...(mentions.length > 0 ? { mentions } : {}),
        ...extraMeta,
        ...(opts.extraMetadata ?? {}),
        // Which team member wrote it (shown to the business only).
        ...(opts.sentByAgent ? { sentByAgent: opts.sentByAgent } : {}),
      },
    }).returning();
    
    await db.update(groupChats)
      .set({ updatedAt: new Date() })
      .where(eq(groupChats.id, groupId));

    // Background/terminated-app push to every other member -- best-effort.
    const [senderRowRaw] = await db.select({ username: sql<string>`coalesce(nullif(trim(${users.displayName}), ''), ${users.username})` }).from(users).where(eq(users.id, senderId));
    const senderRow = bizGroup && senderId === bizGroup.actorUserId ? { username: bizGroup.name } : senderRowRaw;
    const recipients = members.map((m) => m.userId).filter((id) => id !== senderId);
    const [groupRow] = mentions.length > 0
      ? await db.select({ name: groupChats.name }).from(groupChats).where(eq(groupChats.id, groupId))
      : [];
    for (const recipientId of recipients) {
      const mentioned = mentions.includes(recipientId);
      sendPushNotification(recipientId, {
        title: mentioned
          ? `${senderRow?.username || "Someone"} mentioned you${groupRow?.name ? ` in ${groupRow.name}` : ""}`
          : senderRow?.username || "New group message",
        body: extrasPreview(messageType || "text", extraMeta, content) ?? groupMessagePreview(messageType || "text", content, attachmentTitle),
        data: { type: "group_chat_message", groupId: String(groupId), ...(mentioned ? { mentioned: "1" } : {}) },
      }).catch(() => {});
    }

    const saved = message[0];
    // A customer's message in a business group reaches the business's webhook
    // like any incoming message, with the group id (WhatsApp: messages webhook + group_id).
    if (bizGroup && senderId !== bizGroup.actorUserId) {
      void import("./modules/webhooks/service").then(({ emitBusinessEvent }) => emitBusinessEvent(bizGroup.businessId, "message.received", {
        groupId, messageId: saved.id, type: saved.messageType,
        from: { userId: senderId, name: senderRowRaw?.username ?? null },
        content: saved.originalContent, language: saved.originalLanguage,
        ...(isAttachment ? { attachment: { url: attachmentUrl, mime: attachmentMime ?? null, title: attachmentTitle ?? null } } : {}),
      })).catch(() => undefined);
    }
    const extras = extrasForViewer(saved.metadata, senderId, senderId);
    const meta = extras.metadata;
    return groupSendResult(201, {
      ...saved, ...meta, metadata: meta, mentions, reactions: {}, editedAt: null, displayContent: saved.originalContent,
      viewOnce: extras.viewOnce, viewOnceOpened: false, poll: extras.poll, contact: extras.contact,
      ...(extras.viewOnce ? { attachmentUrl: null } : {}),
    });
}

router.post("/api/group-chats/:groupId/messages", requireAuth, requireSimLinked, groupChatSendLimiter, async (req: Request, res: Response) => {
  try {
    const groupId = parseInt(req.params.groupId);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid group" });
    const out = await sendGroupMessage({ id: req.user!.id, preferredLanguage: req.user!.preferredLanguage }, groupId, req.body ?? {});
    res.status(out.status).json(out.body);
  } catch (error) {
    console.error("Error sending message:", error);
    res.status(500).json({ error: "Failed to send message" });
  }
});

// --- Reactions and edits (same rules as 1:1 chats) ---------------------------

// Letters, digits, spaces or markup -- anything that is not an emoji.
const NOT_AN_EMOJI = new RegExp("[\\p{L}\\p{N}\\s<>]", "u");
const GROUP_EDIT_WINDOW_MS = 15 * 60 * 1000;

async function memberOf(groupId: number, userId: number) {
  const [member] = await db.select().from(groupChatMembers)
    .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, userId)));
  return member ?? null;
}

function reactionsOf(metadata: unknown): Record<string, string> {
  const raw = (metadata as { reactions?: unknown } | null)?.reactions;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 0));
}

// One reaction per member per message; { emoji: null } removes mine.
router.post("/api/group-chats/:groupId/messages/:messageId/reaction", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const messageId = parseInt(req.params.messageId);
    const emoji = req.body?.emoji;
    if (emoji !== null && (typeof emoji !== "string" || !emoji.trim() || emoji.length > 16 || NOT_AN_EMOJI.test(emoji))) {
      return res.status(400).json({ error: "Pick an emoji." });
    }
    if (!(await memberOf(groupId, userId))) return res.status(403).json({ error: "Not a member of this group" });
    const [message] = await db.select().from(groupChatMessages).where(eq(groupChatMessages.id, messageId));
    if (!message || message.groupChatId !== groupId || message.isDeleted) return res.status(404).json({ error: "Message not found" });

    const key = String(userId);
    const reactions = emoji
      ? sql`coalesce(${groupChatMessages.metadata}->'reactions', '{}'::jsonb) || jsonb_build_object(${key}::text, ${emoji}::text)`
      : sql`coalesce(${groupChatMessages.metadata}->'reactions', '{}'::jsonb) - ${key}::text`;
    const [updated] = await db.update(groupChatMessages)
      .set({ metadata: sql`jsonb_set(coalesce(${groupChatMessages.metadata}, '{}'::jsonb), '{reactions}', ${reactions})` })
      .where(eq(groupChatMessages.id, messageId))
      .returning();

    if (emoji && message.senderId !== userId) {
      const [me] = await db.select({ name: sql<string>`coalesce(nullif(trim(${users.displayName}), ''), ${users.username})` }).from(users).where(eq(users.id, userId));
      sendPushNotification(message.senderId, {
        title: me?.name || "NeuraTalk",
        body: `Reacted ${emoji} to your message`,
        data: { type: "group_chat_message", groupId: String(groupId) },
      }).catch(() => {});
    }
    res.json({ id: messageId, reactions: reactionsOf(updated.metadata) });
  } catch (error) {
    console.error("Error reacting to group message:", error);
    res.status(500).json({ error: "Failed to react" });
  }
});

// Edit my own text message within 15 minutes; translated again for everyone.
router.patch("/api/group-chats/:groupId/messages/:messageId", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const messageId = parseInt(req.params.messageId);
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!content || content.length > 4000) return res.status(400).json({ error: "Message can't be empty." });
    if (!(await memberOf(groupId, userId))) return res.status(403).json({ error: "Not a member of this group" });
    const [message] = await db.select().from(groupChatMessages).where(eq(groupChatMessages.id, messageId));
    if (!message || message.groupChatId !== groupId || message.isDeleted) return res.status(404).json({ error: "Message not found" });
    if (message.senderId !== userId) return res.status(403).json({ error: "You can only edit your own messages." });
    if ((message.messageType || "text") !== "text") return res.status(400).json({ error: "Only text messages can be edited." });
    if (Date.now() - new Date(message.createdAt ?? 0).getTime() > GROUP_EDIT_WINDOW_MS) {
      return res.status(400).json({ error: "Messages can only be edited for 15 minutes after sending.", code: "EDIT_WINDOW_PASSED" });
    }

    const detectedLang = await detectLanguage(content, req.user!.preferredLanguage || message.originalLanguage || undefined);
    const [senderRow] = await db.select({ consentTranslation: users.consentTranslation, consentTimestamp: users.consentTimestamp }).from(users).where(eq(users.id, userId));
    const translations: Record<string, string> = {};
    if (!isTranslationConsentDenied(senderRow?.consentTranslation, senderRow?.consentTimestamp) && await mayTranslateChatFor(userId)) {
      const targets = Array.from(new Set((await groupMemberLanguages(groupId)).map((m) => m.language)));
      for (const lang of targets) {
        if (lang !== detectedLang) translations[lang] = await translateText(content, detectedLang, lang);
      }
    }
    const editedAt = new Date().toISOString();
    const [updated] = await db.update(groupChatMessages)
      .set({
        originalContent: content,
        originalLanguage: detectedLang,
        translations,
        voiceTranslations: {},
        isEdited: true,
        updatedAt: new Date(),
        metadata: sql`coalesce(${groupChatMessages.metadata}, '{}'::jsonb) || ${JSON.stringify({ editedAt })}::jsonb`,
      })
      .where(eq(groupChatMessages.id, messageId))
      .returning();
    res.json({ ...updated, displayContent: updated.originalContent, editedAt, reactions: reactionsOf(updated.metadata) });
  } catch (error) {
    console.error("Error editing group message:", error);
    res.status(500).json({ error: "Failed to edit message" });
  }
});

// Delete for everyone -- the sender, or a group admin, may delete a message.
router.delete("/api/group-chats/:groupId/messages/:messageId", requireAuth, async (req: Request, res: Response) => {
  try {
    const requesterId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const messageId = parseInt(req.params.messageId);

    const [message] = await db.select().from(groupChatMessages).where(eq(groupChatMessages.id, messageId));
    if (!message || message.groupChatId !== groupId) {
      return res.status(404).json({ error: "Message not found" });
    }

    if (message.senderId !== requesterId) {
      const [requesterMember] = await db.select().from(groupChatMembers)
        .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, requesterId)));
      if (!requesterMember || requesterMember.role !== "admin") {
        return res.status(403).json({ error: "Only the sender or a group admin can delete this message" });
      }
    }

    await db.update(groupChatMessages)
      .set({ isDeleted: true, originalContent: "", translations: {}, updatedAt: new Date() })
      .where(eq(groupChatMessages.id, messageId));

    res.json({ success: true });
  } catch (error) {
    console.error("Error deleting message:", error);
    res.status(500).json({ error: "Failed to delete message" });
  }
});

router.post("/api/group-chats/:groupId/voice-messages", requireAuth, groupChatSendLimiter, async (req: Request, res: Response) => {
  try {
    const senderId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const { audioPath, duration } = req.body;
    
    if (!audioPath) {
      return res.status(400).json({ error: "Audio path required" });
    }
    
    try {
      decrypt(audioPath);
    } catch {
      return res.status(400).json({ error: "Invalid audio path" });
    }
    
    const senderMember = await db.select().from(groupChatMembers)
      .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, senderId)));
    if (senderMember.length === 0) {
      return res.status(403).json({ error: "Not a member of this group" });
    }

    if (await isSenderBlockedInGroup(groupId, senderId)) {
      return res.status(403).json({ error: "You can't message this group.", code: "BLOCKED" });
    }
    if (!(await mayPostInGroup(groupId, senderId))) {
      return res.status(403).json({ error: "Only admins can send messages in this group.", code: "ADMINS_ONLY" });
    }

    const message = await db.insert(groupChatMessages).values({
      groupChatId: groupId,
      senderId,
      messageType: "voice",
      audioPath,
      duration: duration || 0,
      originalLanguage: "en",
      originalContent: null,
    }).returning();
    
    processVoiceMessage(message[0].id);
    
    res.status(201).json({ 
      ...message[0], 
      status: "processing" 
    });
  } catch (error) {
    console.error("Error sending voice message:", error);
    res.status(500).json({ error: "Failed to send voice message" });
  }
});

async function processVoiceMessage(messageId: number) {
  try {
    const message = await db.select().from(groupChatMessages)
      .where(eq(groupChatMessages.id, messageId));
    if (message.length === 0 || !message[0].audioPath) return;
    
    const decryptedPath = decrypt(message[0].audioPath);
    const file = await objectStorage.getObjectEntityFile(decryptedPath);
    const readStream = file.createReadStream();
    const audioBuffer = await streamToBuffer(readStream);
    
    const transcript = await speechToText(audioBuffer, "webm");
    const language = await detectLanguage(transcript);
    
    const members = await groupMemberLanguages(message[0].groupChatId);
    
    const targetLanguages = Array.from(new Set(members.map(m => m.language)));

    // P0-4: same consent gate as the text-message route above -- voice is
    // another route into the same translation providers for the same
    // sender, so it must be checked independently, not inherited.
    const [voiceSenderRow] = await db.select({ consentTranslation: users.consentTranslation, consentTimestamp: users.consentTimestamp }).from(users).where(eq(users.id, message[0].senderId));
    const voiceTranslationConsentDenied = isTranslationConsentDenied(voiceSenderRow?.consentTranslation, voiceSenderRow?.consentTimestamp);

    const translations: Record<string, string> = {};
    const voiceTranslations: Record<string, { audioPath: string }> = {};

    if (!voiceTranslationConsentDenied && await mayTranslateChatFor(message[0].senderId)) {
      if (targetLanguages.some((lang) => lang !== language)) void recordChatTranslations(message[0].senderId, 1);
      for (const targetLang of targetLanguages) {
        if (targetLang !== language) {
          const translatedText = await translateText(transcript, language, targetLang);
          translations[targetLang] = translatedText;

          try {
            const audioBuffer = await textToSpeech(translatedText, "alloy", "wav", targetLang);
            const uploadURL = await objectStorage.getObjectEntityUploadURL();
            const translatedPath = objectStorage.normalizeObjectEntityPath(uploadURL);

            await fetch(uploadURL, {
              method: "PUT",
              body: audioBuffer,
              headers: { "Content-Type": "audio/mpeg" }
            });

            voiceTranslations[targetLang] = { audioPath: encrypt(translatedPath) };
          } catch (err) {
            console.error(`Voice translation failed for ${targetLang}:`, err);
          }
        }
      }
    }
    
    await db.update(groupChatMessages)
      .set({
        originalContent: transcript,
        originalLanguage: language,
        translations,
        voiceTranslations,
      })
      .where(eq(groupChatMessages.id, messageId));
      
  } catch (error) {
    console.error("Error processing voice message:", error);
  }
}

/** A group's messages as `viewer` (a member) sees them, oldest first; null when not a member. */
export async function listGroupMessages(
  viewer: { id: number; preferredLanguage?: string | null },
  groupId: number,
  limit: number,
  offset: number,
  opts: { markRead?: boolean; forBusiness?: boolean } = {},
) {
    const userId = viewer.id;
    
    const memberInfo = await db.select().from(groupChatMembers)
      .where(and(
        eq(groupChatMembers.groupChatId, groupId),
        eq(groupChatMembers.userId, userId)
      ));
    
    if (memberInfo.length === 0) return null;
    const { businessGroupOf, presentSender } = await import("./modules/messaging/business-groups");
    const bizGroup = await businessGroupOf(groupId);
    
    const userLanguage = viewer.preferredLanguage || memberInfo[0].preferredLanguage || "en";
    
    const messages = await db.select().from(groupChatMessages)
      .where(and(
        eq(groupChatMessages.groupChatId, groupId),
        eq(groupChatMessages.isDeleted, false)
      ))
      .orderBy(desc(groupChatMessages.createdAt))
      .limit(limit)
      .offset(offset);
    
    const senderIds = Array.from(new Set(messages.map(m => m.senderId)));
    const senders = senderIds.length > 0
      ? await db.select({
          id: users.id,
          username: sql<string>`coalesce(nullif(trim(${users.displayName}), ''), ${users.username})`,
          avatarUrl: users.avatarUrl,
        }).from(users).where(inArray(users.id, senderIds))
      : [];
    
    const messagesForUser = messages.map(msg => {
      const translations = msg.translations as Record<string, string> || {};
      const voiceTranslations = msg.voiceTranslations as Record<string, { audioPath: string }> || {};
      
      let displayContent = msg.originalContent;
      let hasVoiceTranslation = false;
      
      if (msg.originalLanguage !== userLanguage && translations[userLanguage]) {
        displayContent = translations[userLanguage];
        hasVoiceTranslation = !!voiceTranslations[userLanguage];
      }
      
      const extras = extrasForViewer(msg.metadata, userId, msg.senderId);
      const meta = extras.metadata;
      return {
        ...msg,
        // Customers don't see which team member wrote a business message.
        metadata: opts.forBusiness ? meta : Object.fromEntries(Object.entries(meta).filter(([key]) => key !== "sentByAgent")),
        viewOnce: extras.viewOnce,
        viewOnceOpened: extras.viewOnceOpened,
        poll: extras.poll,
        contact: extras.contact,
        reactions: reactionsOf(meta),
        editedAt: typeof meta.editedAt === "string" ? meta.editedAt : null,
        mentions: Array.isArray(meta.mentions) ? meta.mentions : [],
        mentionsMe: Array.isArray(meta.mentions) && (meta.mentions as unknown[]).includes(userId),
        attachmentUrl: typeof meta.attachmentUrl === "string" ? meta.attachmentUrl : null,
        attachmentTitle: typeof meta.attachmentTitle === "string" ? meta.attachmentTitle : null,
        attachmentSize: typeof meta.attachmentSize === "number" ? meta.attachmentSize : null,
        attachmentMime: typeof meta.attachmentMime === "string" ? meta.attachmentMime : null,
        displayContent,
        hasVoiceTranslation,
        sender: presentSender(bizGroup, senders.find(s => s.id === msg.senderId) || null),
        // Which team member sent a business message: for the business's own view only.
        sentByAgent: opts.forBusiness ? (meta as { sentByAgent?: unknown }).sentByAgent ?? null : undefined,
      };
    });
    
    if (memberInfo.length > 0 && opts.markRead !== false) {
      await db.update(groupChatMembers)
        .set({ lastReadAt: new Date() })
        .where(eq(groupChatMembers.id, memberInfo[0].id));
    }
    
    return messagesForUser.reverse();
}

router.get("/api/group-chats/:groupId/messages", requireAuth, async (req: Request, res: Response) => {
  try {
    const groupId = parseInt(req.params.groupId);
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 1000);
    const offset = parseInt(req.query.offset as string) || 0;
    const list = await listGroupMessages({ id: req.user!.id, preferredLanguage: req.user!.preferredLanguage }, groupId, limit, offset);
    if (!list) return res.status(403).json({ error: "Not a member of this group" });
    res.json(list);
  } catch (error) {
    console.error("Error fetching messages:", error);
    res.status(500).json({ error: "Failed to fetch messages" });
  }
});

router.get("/api/group-chats/:groupId/messages/:messageId/audio/:language", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const groupId = parseInt(req.params.groupId);
    const messageId = parseInt(req.params.messageId);
    const language = req.params.language;
    
    const membership = await db.select().from(groupChatMembers)
      .where(and(eq(groupChatMembers.groupChatId, groupId), eq(groupChatMembers.userId, userId)));
    if (membership.length === 0) {
      return res.status(403).json({ error: "Not a member of this group" });
    }
    
    const message = await db.select().from(groupChatMessages)
      .where(eq(groupChatMessages.id, messageId));
    
    if (message.length === 0) {
      return res.status(404).json({ error: "Message not found" });
    }
    
    let audioPath: string;
    
    if (language === message[0].originalLanguage || language === "original") {
      if (!message[0].audioPath) {
        return res.status(404).json({ error: "No audio for this message" });
      }
      audioPath = decrypt(message[0].audioPath);
    } else {
      const voiceTranslations = message[0].voiceTranslations as Record<string, { audioPath: string }>;
      if (!voiceTranslations[language]?.audioPath) {
        return res.status(404).json({ error: "Translation not available" });
      }
      audioPath = decrypt(voiceTranslations[language].audioPath);
    }
    
    const file = await objectStorage.getObjectEntityFile(audioPath);
    const readStream = file.createReadStream();
    const buffer = await streamToBuffer(readStream);
    
    res.set("Content-Type", "audio/mpeg");
    res.send(buffer);
  } catch (error) {
    console.error("Error fetching audio:", error);
    res.status(500).json({ error: "Failed to fetch audio" });
  }
});

export default router;
