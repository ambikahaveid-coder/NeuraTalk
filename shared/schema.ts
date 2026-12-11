import { pgTable, text, serial, integer, boolean, timestamp, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// === ROLE DEFINITIONS ===
export const USER_ROLES = {
  SUPER_ADMIN: "super_admin",     // Platform owner (NeuraTalk team)
  COMPANY_ADMIN: "company_admin", // B2B company admin
  AGENT: "agent",                 // B2B agent/staff
  CONSUMER: "consumer",           // B2C user (individual)
  INVESTOR: "investor",           // Investor with platform analytics access
  // Legacy mappings for backward compatibility
  ADMIN: "super_admin",
  BUSINESS: "company_admin",
} as const;

export type UserRole = "super_admin" | "company_admin" | "agent" | "consumer" | "investor";

// === COMPANY STATUS ===
export const COMPANY_STATUS = {
  PENDING: "pending",       // Waiting for Super Admin approval
  APPROVED: "approved",     // Approved and active
  REJECTED: "rejected",     // Rejected by Super Admin
  SUSPENDED: "suspended",   // Temporarily suspended
} as const;

export type CompanyStatus = typeof COMPANY_STATUS[keyof typeof COMPANY_STATUS];

// === OTP CHANNEL ===
export const OTP_CHANNEL = {
  EMAIL: "email",
  MOBILE: "mobile",
} as const;

export type OtpChannel = typeof OTP_CHANNEL[keyof typeof OTP_CHANNEL];

// === TABLE DEFINITIONS ===

// Companies (for B2B) - Extended organizations with approval workflow
export const organizations = pgTable("organizations", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(), // URL-friendly identifier
  logoUrl: text("logo_url"),
  plan: text("plan").default("free"), // free, pro, enterprise
  settings: jsonb("settings").default({}), // Custom org settings
  isActive: boolean("is_active").default(true),
  dataRetentionDays: integer("data_retention_days").default(30), // Founder's Roadmap: Privacy compliance
  // B2B Onboarding fields
  status: text("status").default("pending"), // pending, approved, rejected, suspended
  email: text("email"), // Company contact email
  phone: text("phone"), // Company phone
  industry: text("industry"), // Industry type -- reused as "business category" for Business Profile
  website: text("website"),
  address: text("address"), // street-line; city/state/country/postalCode are separate columns below
  // Business Profile fields (Phase 1, 2026-08-23). See
  // docs/neura-ecosystem/26_BUSINESS_PROFILE_BRANDING_IMPLEMENTATION.md section 2
  // for the full existing-field-reuse mapping -- these are the only genuinely
  // new columns; display name/logo/contact/website/industry/address/status all
  // reuse fields that already existed above. Branding (colors etc.) intentionally
  // has NO new columns -- it lives in the existing `settings` jsonb (see the
  // BRANDING_SETTINGS_KEY constant near the bottom of this section).
  legalBusinessName: text("legal_business_name"), // distinct from `name` (display name) -- the registered legal entity name
  description: text("description"), // company description, no prior field existed for this
  addressCity: text("address_city"),
  addressState: text("address_state"),
  addressCountry: text("address_country"),
  addressPostalCode: text("address_postal_code"),
  // Approval workflow
  approvedAt: timestamp("approved_at"),
  approvedBy: integer("approved_by"), // Super Admin user ID
  rejectedAt: timestamp("rejected_at"),
  rejectedBy: integer("rejected_by"), // Super Admin user ID
  rejectionReason: text("rejection_reason"),
  // Verified badge (blue tick) customers see. Separate from approval: a
  // business that signs up in the NeuraTalk Business app can chat straight
  // away, but only a super admin who has checked it grants the tick.
  verifiedAt: timestamp("verified_at"),
  verifiedBy: integer("verified_by"),
  verificationRequestedAt: timestamp("verification_requested_at"),
  // Lifecycle governance (P1 foundation hardening, 2026-08-23): suspend/reactivate/deactivate.
  // status remains free-text for backward compatibility with existing `=== "approved"` gates
  // across the codebase (auth, billing, API-key middleware) -- "approved" continues to mean
  // operationally ACTIVE. "suspended" and "deactivated" are the two non-operational values
  // these new columns support. See server/modules/b2b-admin/org-lifecycle.ts for the
  // canonical 7-state model and legal transition table built on top of this storage.
  suspendedAt: timestamp("suspended_at"),
  suspendedBy: integer("suspended_by"),
  suspensionReason: text("suspension_reason"),
  reactivatedAt: timestamp("reactivated_at"),
  reactivatedBy: integer("reactivated_by"),
  deactivatedAt: timestamp("deactivated_at"),
  deactivatedBy: integer("deactivated_by"),
  deactivationReason: text("deactivation_reason"),
  // Language configuration
  primaryLanguage: text("primary_language").default("en"),
  supportedLanguages: jsonb("supported_languages").default(["en"]),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("organizations_status_idx").on(table.status),
  uniqueIndex("organizations_email_unique_idx").on(table.email).where(sql`email IS NOT NULL`),
]);

/**
 * Business Branding (Phase 1, 2026-08-23) -- stored under this key inside
 * `organizations.settings` (existing jsonb column), NOT as new table columns.
 * See docs/neura-ecosystem/26_BUSINESS_PROFILE_BRANDING_IMPLEMENTATION.md
 * section 6. Deliberately minimal for this phase -- full white-label
 * (custom domain, favicon, email-sender identity, etc.) is a later phase.
 */
export const BRANDING_SETTINGS_KEY = "branding";

export interface BusinessBranding {
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a hex color like #1a2b3c");
export const businessBrandingSchema = z.object({
  primaryColor: hexColor.optional(),
  secondaryColor: hexColor.optional(),
  accentColor: hexColor.optional(),
}).strict();

// OTP Challenges for authentication
export const otpChallenges = pgTable("otp_challenges", {
  id: serial("id").primaryKey(),
  identifier: text("identifier").notNull(), // Email or phone number
  channel: text("channel").notNull(), // "email" or "mobile"
  codeHash: text("code_hash").notNull(), // Hashed OTP code
  isDummy: boolean("is_dummy").default(false), // For testing mode
  attempts: integer("attempts").default(0),
  maxAttempts: integer("max_attempts").default(3),
  expiresAt: timestamp("expires_at").notNull(),
  verifiedAt: timestamp("verified_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("otp_identifier_channel_idx").on(table.identifier, table.channel),
  index("otp_expires_idx").on(table.expiresAt),
]);

// Platform Settings (Super Admin configurable)
export const platformSettings = pgTable("platform_settings", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  value: jsonb("value").default({}),
  description: text("description"),
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// User Sessions (database-backed for production)
export const userSessions = pgTable("user_sessions", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: integer("user_id").notNull(),
  organizationId: integer("organization_id"),
  tenantSlug: text("tenant_slug"),
  sessionScope: text("session_scope").default("platform"), // platform, tenant
  userAgent: text("user_agent"),
  ipAddress: text("ip_address"),
  mfaVerifiedAt: timestamp("mfa_verified_at"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  lastActivityAt: timestamp("last_activity_at").defaultNow(),
}, (table) => [
  index("sessions_user_idx").on(table.userId),
  index("sessions_org_idx").on(table.organizationId),
  index("sessions_tenant_idx").on(table.tenantSlug),
  index("sessions_expires_idx").on(table.expiresAt),
]);

// Feature Flags (persisted for production)
export const featureFlagsDb = pgTable("feature_flags", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  enabled: boolean("enabled").default(false),
  description: text("description"),
  rolloutPercentage: integer("rollout_percentage").default(100),
  enabledForUsers: jsonb("enabled_for_users").default([]),
  disabledForUsers: jsonb("disabled_for_users").default([]),
  killSwitch: boolean("kill_switch").default(false),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

// Users with roles
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  // The name people see (profile name). Not unique: two people can both be "Ravi".
  displayName: text("display_name"),
  password: text("password"), // Optional - OTP users may not have password
  email: text("email"),
  phone: text("phone"), // For OTP auth
  avatarUrl: text("avatar_url"),
  role: text("role").notNull().default("consumer"), // super_admin, company_admin, agent, consumer
  organizationId: integer("organization_id"), // For B2B users
  isActive: boolean("is_active").default(true),
  // OTP auth fields
  emailVerified: boolean("email_verified").default(false),
  phoneVerified: boolean("phone_verified").default(false),
  callerIdVerified: boolean("caller_id_verified").default(false),
  callerIdVerifiedAt: timestamp("caller_id_verified_at"),
  lastLoginAt: timestamp("last_login_at"),
  // Compliance & Legal (Founder's Roadmap)
  consentTerms: boolean("consent_terms").default(false),
  consentTranslation: boolean("consent_translation").default(false),
  consentRecording: boolean("consent_recording").default(false),
  consentTimestamp: timestamp("consent_timestamp"),
  // Global Routing & Latency
  preferredRegion: text("preferred_region").default("ap-south-1"), // Default to Mumbai for India presence
  // Default language for new chats/calls (Settings > Language Preferences)
  // and a message-notification opt-out (Settings > Notifications). Call
  // alerts (sendVoIPPush) are never gated by this -- only chat message
  // pushes (sendPushNotification) are.
  preferredLanguage: text("preferred_language").default("en"),
  pushNotificationsEnabled: boolean("push_notifications_enabled").notNull().default(true),
  // Real per-user override for the "Translation Settings" screen -- when
  // false, both chat and call translation are skipped for this user (their
  // messages stay in their own language, their calls run without the
  // translator bot pipeline) even if the other participant's language
  // differs. Defaults on since that's the whole point of the app.
  translationEnabled: boolean("translation_enabled").notNull().default(true),
  // When set, the person allowed NeuraTalk to learn their voice from their
  // own call speech (server/voice-learning.ts) so translations sound like
  // them. Null = not allowed (the default).
  voiceLearningConsentAt: timestamp("voice_learning_consent_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("users_email_unique_idx").on(table.email).where(sql`email IS NOT NULL`),
  uniqueIndex("users_phone_unique_idx").on(table.phone).where(sql`phone IS NOT NULL`),
  index("users_org_idx").on(table.organizationId),
  index("users_role_idx").on(table.role),
]);

// Organization Members (for team management in B2B)
export const orgMembers = pgTable("org_members", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull(),
  userId: integer("user_id").notNull(),
  memberRole: text("member_role").notNull().default("member"), // owner, admin, member
  permissions: jsonb("permissions").default([]), // Specific permissions
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("org_members_user_org_unique_idx").on(table.userId, table.organizationId),
  index("org_members_org_idx").on(table.organizationId),
]);

// Custom Roles (for enterprise granular permissions)
export const customRoles = pgTable("custom_roles", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  permissions: jsonb("permissions").default([]), // List of permission strings
  isDefault: boolean("is_default").default(false), // Default role for new users
  priority: integer("priority").default(0), // Role priority for conflicts
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("custom_roles_org_idx").on(table.organizationId),
  uniqueIndex("custom_roles_org_name_idx").on(table.organizationId, table.name),
]);

export const insertCustomRoleSchema = createInsertSchema(customRoles).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertCustomRole = z.infer<typeof insertCustomRoleSchema>;
export type CustomRole = typeof customRoles.$inferSelect;

// Permission definitions (reference table)
export const PERMISSIONS = {
  // Call management
  CALLS_INITIATE: "calls:initiate",
  CALLS_RECEIVE: "calls:receive",
  CALLS_RECORD: "calls:record",
  CALLS_TRANSFER: "calls:transfer",
  CALLS_VIEW_HISTORY: "calls:view_history",
  CALLS_VIEW_ALL: "calls:view_all",
  
  // User management
  USERS_VIEW: "users:view",
  USERS_CREATE: "users:create",
  USERS_EDIT: "users:edit",
  USERS_DELETE: "users:delete",
  USERS_ASSIGN_ROLES: "users:assign_roles",
  
  // Organization settings
  ORG_VIEW_SETTINGS: "org:view_settings",
  ORG_EDIT_SETTINGS: "org:edit_settings",
  ORG_MANAGE_BILLING: "org:manage_billing",
  ORG_VIEW_ANALYTICS: "org:view_analytics",
  ORG_MANAGE_INTEGRATIONS: "org:manage_integrations",
  
  // AI features
  AI_CHAT: "ai:chat",
  AI_VOICE: "ai:voice",
  AI_IMAGE: "ai:image",
  AI_TRANSLATION: "ai:translation",
  
  // Security
  SECURITY_VIEW_AUDIT: "security:view_audit",
  SECURITY_MANAGE_IP: "security:manage_ip",
  SECURITY_MANAGE_SESSIONS: "security:manage_sessions",
  
  // API access
  API_READ: "api:read",
  API_WRITE: "api:write",
  API_MANAGE_KEYS: "api:manage_keys",

  // Canonical business messaging (Phase 0 foundation)
  MESSAGING_VIEW: "messaging:view",
  MESSAGING_SEND: "messaging:send",

  // Business message templates (Phase 2). Deliberately 2 permissions, not the
  // 6 a naive per-action mapping would suggest -- TEMPLATES_MANAGE covers the
  // author side (create/view/edit/submit/archive), TEMPLATES_APPROVE is kept
  // separate specifically to support separation of duties (see doc 27 section 8).
  TEMPLATES_MANAGE: "templates:manage",
  TEMPLATES_APPROVE: "templates:approve",

  // Business customers/audiences (Phase 4). VIEW/MANAGE split per business
  // customer vs. audience since an agent may need read access to customers
  // without being able to create/rename audiences, and vice versa -- see
  // doc 29 section 12.
  CUSTOMERS_VIEW: "customers:view",
  CUSTOMERS_MANAGE: "customers:manage",
  AUDIENCES_VIEW: "audiences:view",
  AUDIENCES_MANAGE: "audiences:manage",

  // Business campaign engine (Phase 5). EXECUTE is separate from MANAGE so
  // editing a draft campaign never implies the authority to actually run
  // it -- the same separation-of-duties reasoning as Phase 2's
  // TEMPLATES_MANAGE/TEMPLATES_APPROVE split. EXECUTE also doubles as the
  // Approval Center's decidePermission for the "campaign" resource type
  // (see doc 30 section 13) -- no separate CAMPAIGNS_APPROVE permission
  // was added, since the authority to run a campaign and the authority to
  // approve it going live are the same authority in this model.
  CAMPAIGNS_VIEW: "campaigns:view",
  CAMPAIGNS_MANAGE: "campaigns:manage",
  CAMPAIGNS_EXECUTE: "campaigns:execute",

  // Business OTP / authentication messaging (Phase 6). Deliberately 2
  // permissions, not 3 -- OTP_EXECUTE was evaluated and not added because,
  // unlike a marketing campaign (which needs separation between "can
  // draft" and "can pull the trigger on thousands of recipients"), a
  // single OTP challenge is a routine, low-blast-radius, per-customer
  // action with no separate later "go live" step to gate -- OTP_MANAGE's
  // "execute" IS the creation, and every send it can produce is already
  // template-locked, category-locked to AUTHENTICATION, and rate-limited,
  // so the permission can never be used for arbitrary message sending
  // (doc 31 section 19).
  OTP_MANAGE: "otp:manage",
  OTP_VIEW: "otp:view",

  // Business utility messaging (Phase 7). Deliberately ONLY a view
  // permission -- utility messages are never manually triggered by a
  // human via any permission-gated action (doc 32 section 18 explicitly
  // prohibits a permission that means "can send any utility message");
  // template authoring/approval for category=UTILITY templates already
  // reuses TEMPLATES_MANAGE/TEMPLATES_APPROVE unchanged.
  UTILITY_VIEW: "utility:view",
} as const;

export type Permission = typeof PERMISSIONS[keyof typeof PERMISSIONS];

// Voice Profiles (for "Cloning" configuration)
export const voiceProfiles = pgTable("voice_profiles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  organizationId: integer("organization_id"), // Org-level voice profiles for B2B
  name: text("name").notNull(),
  voiceId: text("voice_id").notNull(),
  settings: jsonb("settings").default({}),
  isCustom: boolean("is_custom").default(false),
  isShared: boolean("is_shared").default(false), // Share across org
  isEnabled: boolean("is_enabled").default(true), // User can enable/disable
  trainingStatus: text("training_status").default("pending"), // pending, processing, ready, failed
  consentGiven: boolean("consent_given").default(false),
  consentTimestamp: timestamp("consent_timestamp"),
  consentIpAddress: text("consent_ip_address"),
  moderationStatus: text("moderation_status").default("pending"), // pending, approved, rejected
  moderationReviewedBy: integer("moderation_reviewed_by").references(() => users.id),
  moderationReviewedAt: timestamp("moderation_reviewed_at"),
  moderationNotes: text("moderation_notes"),
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Voice Samples (for voice training)
export const voiceSamples = pgTable("voice_samples", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  voiceProfileId: integer("voice_profile_id"),
  objectPath: text("object_path").notNull(), // Encrypted path in object storage (see server/voice-training.ts)
  duration: integer("duration"), // Duration in seconds
  transcript: text("transcript"), // What was spoken in the sample
  status: text("status").default("pending"), // pending, processed, failed
  consentGiven: boolean("consent_given").default(false),
  consentTimestamp: timestamp("consent_timestamp"),
  metadata: jsonb("metadata").default({}), // Audio format, quality, etc.
  createdAt: timestamp("created_at").defaultNow(),
});

// Conversations
export const conversations = pgTable("conversations", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  organizationId: integer("organization_id"), // For B2B context
  title: text("title").notNull(),
  createdAt: timestamp("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});

// Messages
export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  content: text("content").notNull(),
  audioUrl: text("audio_url"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("messages_conversation_idx").on(table.conversationId),
]);

// === USER BLOCKING ===
// One-directional: A blocking B does not imply B blocked A. Enforcement
// (server/blocking.ts) checks both directions so either party's block
// stops chat/calls between them.
export const blockedUsers = pgTable("blocked_users", {
  id: serial("id").primaryKey(),
  blockerUserId: integer("blocker_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  blockedUserId: integer("blocked_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("blocked_users_pair_idx").on(table.blockerUserId, table.blockedUserId),
  index("blocked_users_blocker_idx").on(table.blockerUserId),
  index("blocked_users_blocked_idx").on(table.blockedUserId),
]);

// === PERSONAL 1:1 MULTILINGUAL CHAT ===
// Messages a person starred (1:1 or group). chat_type: "personal" | "group".
export const starredMessages = pgTable("starred_messages", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  chatType: text("chat_type").notNull(),
  chatId: integer("chat_id").notNull(),
  messageId: integer("message_id").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("starred_messages_unique").on(table.userId, table.chatType, table.messageId),
  index("starred_messages_user_idx").on(table.userId, table.createdAt),
]);

// Communities: groups under one roof with an admins-only announcement group.
export const communities = pgTable("communities", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  createdBy: integer("created_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  announcementGroupId: integer("announcement_group_id"),
  inviteCode: text("invite_code").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("communities_invite_code").on(table.inviteCode),
]);

export const communityMembers = pgTable("community_members", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  joinedAt: timestamp("joined_at").defaultNow(),
}, (table) => [
  uniqueIndex("community_members_unique").on(table.communityId, table.userId),
]);

export const communityGroups = pgTable("community_groups", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull().references(() => communities.id, { onDelete: "cascade" }),
  groupId: integer("group_id").notNull().references(() => groupChats.id, { onDelete: "cascade" }),
  addedAt: timestamp("added_at").defaultNow(),
}, (table) => [
  uniqueIndex("community_groups_unique").on(table.communityId, table.groupId),
]);

// Channels: one-way updates to private followers, read in each follower's language.
export const channels = pgTable("channels", {
  id: serial("id").primaryKey(),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  businessId: integer("business_id"),
  name: text("name").notNull(),
  description: text("description"),
  avatarUrl: text("avatar_url"),
  language: text("language").notNull().default("en"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const channelFollowers = pgTable("channel_followers", {
  id: serial("id").primaryKey(),
  channelId: integer("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  muted: boolean("muted").notNull().default(false),
  lastReadAt: timestamp("last_read_at").defaultNow(),
  followedAt: timestamp("followed_at").defaultNow(),
}, (table) => [
  uniqueIndex("channel_followers_unique").on(table.channelId, table.userId),
  index("channel_followers_user_idx").on(table.userId),
]);

export const channelUpdates = pgTable("channel_updates", {
  id: serial("id").primaryKey(),
  channelId: integer("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  authorUserId: integer("author_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  textContent: text("text_content"),
  mediaUrl: text("media_url"),
  mediaMime: text("media_mime"),
  originalLanguage: text("original_language").notNull().default("en"),
  translations: jsonb("translations").default({}),
  reactions: jsonb("reactions").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  deletedAt: timestamp("deleted_at"),
}, (table) => [
  index("channel_updates_channel_idx").on(table.channelId, table.createdAt),
]);

// "My stickers": up to 100 sticker pictures per person.
export const userStickers = pgTable("user_stickers", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  objectPath: text("object_path").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("user_stickers_unique").on(table.userId, table.objectPath),
]);

// Privacy: who sees my last seen/online, and read receipts (both must have them on).
export const userPrivacySettings = pgTable("user_privacy_settings", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  lastSeen: text("last_seen").notNull().default("everyone"),
  readReceipts: boolean("read_receipts").notNull().default(true),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const personalChatThreads = pgTable("personal_chat_threads", {
  id: serial("id").primaryKey(),
  participantAUserId: integer("participant_a_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  participantBUserId: integer("participant_b_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  participantALanguage: text("participant_a_language").notNull().default("en"),
  participantBLanguage: text("participant_b_language").notNull().default("en"),
  createdByUserId: integer("created_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  lastMessagePreview: text("last_message_preview"),
  lastMessageAt: timestamp("last_message_at").defaultNow(),
  // "Clear chat" is per-viewer: messages created at/before this timestamp
  // are hidden from that participant's message list, without touching the
  // other participant's view or deleting any row.
  participantAClearedAt: timestamp("participant_a_cleared_at"),
  participantBClearedAt: timestamp("participant_b_cleared_at"),
  // Pin/archive/mute are per-viewer, same reasoning as clearedAt above.
  participantAPinned: boolean("participant_a_pinned").notNull().default(false),
  participantBPinned: boolean("participant_b_pinned").notNull().default(false),
  participantAArchived: boolean("participant_a_archived").notNull().default(false),
  participantBArchived: boolean("participant_b_archived").notNull().default(false),
  participantAMuted: boolean("participant_a_muted").notNull().default(false),
  participantBMuted: boolean("participant_b_muted").notNull().default(false),
  // Disappearing messages -- shared per-thread (not per-viewer, unlike the
  // fields above): null/0 = off, otherwise seconds until a new message
  // auto-expires. Applied at send time to compute each message's expiresAt.
  disappearingSeconds: integer("disappearing_seconds"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  uniqueIndex("personal_chat_threads_unique_pair_idx").on(table.participantAUserId, table.participantBUserId),
  index("personal_chat_threads_participant_a_idx").on(table.participantAUserId),
  index("personal_chat_threads_participant_b_idx").on(table.participantBUserId),
  index("personal_chat_threads_last_message_idx").on(table.lastMessageAt),
]);

export const personalChatMessages = pgTable("personal_chat_messages", {
  id: serial("id").primaryKey(),
  threadId: integer("thread_id").notNull().references(() => personalChatThreads.id, { onDelete: "cascade" }),
  senderUserId: integer("sender_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  messageType: text("message_type").notNull().default("text"),
  originalContent: text("original_content").notNull(),
  originalLanguage: text("original_language").notNull().default("en"),
  translations: jsonb("translations").default({}),
  metadata: jsonb("metadata").default({}),
  clientMessageId: text("client_message_id"),
  deliveryStatus: text("delivery_status").notNull().default("sent"),
  deliveredAt: timestamp("delivered_at"),
  seenAt: timestamp("seen_at"),
  replyToId: integer("reply_to_id"),
  isDeleted: boolean("is_deleted").notNull().default(false),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("personal_chat_messages_thread_idx").on(table.threadId),
  index("personal_chat_messages_sender_idx").on(table.senderUserId),
  index("personal_chat_messages_status_idx").on(table.deliveryStatus),
  uniqueIndex("personal_chat_messages_client_message_idx").on(table.threadId, table.clientMessageId).where(sql`client_message_id IS NOT NULL`),
]);

// === VOICE MEMOS (Translated Voice Messages) ===
export const voiceMemos = pgTable("voice_memos", {
  id: serial("id").primaryKey(),
  senderId: integer("sender_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  recipientId: integer("recipient_id").references(() => users.id, { onDelete: "set null" }),
  groupChatId: integer("group_chat_id"), // For group messages
  
  // Original audio
  originalAudioPath: text("original_audio_path").notNull(), // Encrypted path in object storage
  originalLanguage: text("original_language").notNull().default("en"),
  originalTranscript: text("original_transcript"),
  
  // Translated versions (stored as JSON: { "es": { audioPath, transcript }, "hi": {...} })
  translations: jsonb("translations").default({}),
  
  // Voice cloning settings
  useVoiceCloning: boolean("use_voice_cloning").default(false),
  voiceProfileId: integer("voice_profile_id"),
  
  // Metadata
  duration: integer("duration"), // Duration in seconds
  status: text("status").default("pending"), // pending, transcribing, translating, ready, failed
  emotionTags: text("emotion_tags").array(), // ['happy', 'excited']
  
  isRead: boolean("is_read").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

// === GROUP CHATS (Multi-Language Groups) ===
export const groupChats = pgTable("group_chats", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  createdById: integer("created_by_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organizationId: integer("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  
  // Settings
  avatarUrl: text("avatar_url"),
  isTranslationEnabled: boolean("is_translation_enabled").default(true),
  defaultLanguage: text("default_language").default("en"),
  
  isActive: boolean("is_active").default(true),
  // "Only admins can send messages" (announcement groups use it).
  onlyAdminsSend: boolean("only_admins_send").notNull().default(false),
  communityId: integer("community_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Group Chat Members
export const groupChatMembers = pgTable("group_chat_members", {
  id: serial("id").primaryKey(),
  groupChatId: integer("group_chat_id").notNull().references(() => groupChats.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  
  // Member settings
  preferredLanguage: text("preferred_language").notNull().default("en"), // User's language in this group
  nickname: text("nickname"), // Optional display name in group
  role: text("role").default("member"), // admin, moderator, member
  
  // Notifications
  isMuted: boolean("is_muted").default(false),
  lastReadAt: timestamp("last_read_at"),
  
  joinedAt: timestamp("joined_at").defaultNow(),
}, (table) => ({
  uniqueMember: uniqueIndex("group_chat_members_unique").on(table.groupChatId, table.userId),
}));

// Group Chat Messages (text + voice)
export const groupChatMessages = pgTable("group_chat_messages", {
  id: serial("id").primaryKey(),
  groupChatId: integer("group_chat_id").notNull().references(() => groupChats.id, { onDelete: "cascade" }),
  senderId: integer("sender_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  
  // Message content
  messageType: text("message_type").notNull().default("text"), // text, voice, image
  originalContent: text("original_content"), // Original text or transcript
  originalLanguage: text("original_language").notNull().default("en"),
  
  // Voice message specific
  audioPath: text("audio_path"), // For voice messages
  duration: integer("duration"), // For voice messages
  
  // Translations cache: { "es": "Hola", "hi": "नमस्ते" }
  translations: jsonb("translations").default({}),
  
  // Voice translations: { "es": { audioPath, voiceId }, "hi": {...} }
  voiceTranslations: jsonb("voice_translations").default({}),
  
  // Metadata
  emotionTags: text("emotion_tags").array(),
  replyToId: integer("reply_to_id"), // For reply threads
  // Photo / video / file messages: { attachmentUrl, attachmentTitle, attachmentSize, attachmentMime }
  metadata: jsonb("metadata").default({}),
  
  isEdited: boolean("is_edited").default(false),
  isDeleted: boolean("is_deleted").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// === MEETING ROOMS (Video Conferencing) ===

// Meeting room status
export const MEETING_STATUS = {
  SCHEDULED: "scheduled",
  ACTIVE: "active",
  ENDED: "ended",
  CANCELLED: "cancelled",
} as const;

export type MeetingStatus = typeof MEETING_STATUS[keyof typeof MEETING_STATUS];

// Meeting Rooms - Multi-party video/audio calls
export const meetingRooms = pgTable("meeting_rooms", {
  id: serial("id").primaryKey(),
  roomCode: text("room_code").notNull().unique(), // 6-char invite code
  name: text("name").notNull(),
  hostUserId: integer("host_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organizationId: integer("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  status: text("status").notNull().default("scheduled"),
  // Meeting settings
  maxParticipants: integer("max_participants").default(10),
  isVideoEnabled: boolean("is_video_enabled").default(true),
  isTranslationEnabled: boolean("is_translation_enabled").default(true),
  defaultLanguage: text("default_language").default("en"),
  isRecordingEnabled: boolean("is_recording_enabled").default(false),
  isWaitingRoomEnabled: boolean("is_waiting_room_enabled").default(true),
  // Timing
  scheduledAt: timestamp("scheduled_at"),
  startedAt: timestamp("started_at"),
  endedAt: timestamp("ended_at"),
  duration: integer("duration"), // Duration in seconds
  createdAt: timestamp("created_at").defaultNow(),
});

// Meeting Participants
export const meetingParticipants = pgTable("meeting_participants", {
  id: serial("id").primaryKey(),
  meetingId: integer("meeting_id").notNull().references(() => meetingRooms.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id),
  displayName: text("display_name").notNull(),
  language: text("language").default("en"),
  role: text("role").notNull().default("participant"), // host, co-host, participant
  isVideoOn: boolean("is_video_on").default(true),
  isAudioOn: boolean("is_audio_on").default(true),
  isScreenSharing: boolean("is_screen_sharing").default(false),
  joinedAt: timestamp("joined_at").defaultNow(),
  leftAt: timestamp("left_at"),
}, (t) => [
  // POST /meetings/:roomCode/join (server/advanced-features-routes.ts) had
  // no prior existence check before inserting -- a double-click/retry/
  // rejoin produced duplicate active rows for the same user, which
  // downstream roster logic (WHERE leftAt IS NULL) would then double-count.
  // Scoped to currently-active so a genuine leave-then-rejoin still works.
  uniqueIndex("meeting_participants_meeting_user_active_idx").on(t.meetingId, t.userId).where(sql`user_id IS NOT NULL AND left_at IS NULL`),
]);

// === CALL BRIDGING TABLES ===

// Call status enum-like values
export const CALL_STATUS = {
  PENDING: "pending",       // Call initiated, waiting for connection
  RINGING: "ringing",       // Outbound call ringing
  ACTIVE: "active",         // Call in progress
  ON_HOLD: "on_hold",       // Call on hold
  COMPLETED: "completed",   // Call ended normally
  FAILED: "failed",         // Call failed to connect
  MISSED: "missed",         // Call not answered
  BUSY: "busy",             // Recipient busy
} as const;

export type CallStatus = typeof CALL_STATUS[keyof typeof CALL_STATUS];

// Bridged Calls - Self-hosted proprietary call system (NO third-party telecom)
// NOTE: Field names (callSid, outboundCallSid) are kept for backward compatibility
// but now represent internal session IDs, NOT third-party service identifiers.
// New code should use the type aliases: signalingSessionId, mediaSessionId
export const bridgedCalls = pgTable("bridged_calls", {
  id: serial("id").primaryKey(),
  callSid: text("call_sid").unique(),                       // Signaling session ID (internal)
  outboundCallSid: text("outbound_call_sid"),               // Media session ID (internal)
  callerNumber: text("caller_number").notNull(),            // User A phone/identifier
  callerUserId: integer("caller_user_id"),                  // Optional linked user
  receiverNumber: text("receiver_number").notNull(),        // User B phone/identifier
  receiverUserId: integer("receiver_user_id"),              // Optional linked user
  gatewayNumber: text("gateway_number").notNull(),          // Self-hosted gateway identifier
  providerId: text("provider_id").default("primary"),       // msg91, twilio, backup
  status: text("status").notNull().default("pending"),      // CallStatus
  callerLanguage: text("caller_language").default("auto"),  // Detected/set language
  receiverLanguage: text("receiver_language").default("auto"),
  translationEnabled: boolean("translation_enabled").default(true),
  emotionPreservation: boolean("emotion_preservation").default(true),
  startedAt: timestamp("started_at"),
  connectedAt: timestamp("connected_at"),                   // When both parties connected
  endedAt: timestamp("ended_at"),
  duration: integer("duration"),                            // Call duration in seconds
  metadata: jsonb("metadata").default({}),                  // Quality metrics, signaling info
  createdAt: timestamp("created_at").defaultNow(),
});

// Call Translations (stores translation segments for a call)
export const callTranslations = pgTable("call_translations", {
  id: serial("id").primaryKey(),
  // Legacy bridged-call FK (server/modules/calls/gateway.ts audio-chunk path).
  // Nullable because the current LiveKit/smart-router call path (the
  // primary product path — server/translator-bot.ts) doesn't have an
  // integer bridgedCalls.id until persistCompletedCall runs at call-end,
  // long after transcript segments need to be written in real time.
  callId: integer("call_id"),
  // Current call model's string id (e.g. "call_<uuid>") — set for every
  // segment persisted from the live LiveKit pipeline. One of callId /
  // smartCallId is always set; both may be set after end-of-call backfill.
  smartCallId: text("smart_call_id"),
  direction: text("direction").notNull(),                   // "caller_to_receiver" or "receiver_to_caller"
  // LiveKit participant identity of the speaker — this is what makes
  // per-speaker diarization free: LiveKit tracks are already per-participant,
  // there's no blind-audio speaker-separation problem to solve.
  speakerIdentity: text("speaker_identity"),
  targetIdentity: text("target_identity"),
  originalText: text("original_text").notNull(),
  originalLanguage: text("original_language").notNull(),
  translatedText: text("translated_text").notNull(),
  translatedLanguage: text("translated_language").notNull(),
  emotionDetected: text("emotion_detected"),                // happy, calm, stressed, etc.
  emotionIntensity: integer("emotion_intensity"),           // 0-100
  latencyMs: integer("latency_ms"),                         // Translation latency
  timestamp: timestamp("timestamp").defaultNow(),
});

// Call Participants (for potential multi-party calls)
export const callParticipants = pgTable("call_participants", {
  id: serial("id").primaryKey(),
  callId: integer("call_id").notNull(),
  phoneNumber: text("phone_number").notNull(),
  userId: integer("user_id"),                               // Optional linked user
  role: text("role").notNull().default("participant"),      // caller, receiver, participant
  language: text("language").default("auto"),
  joinedAt: timestamp("joined_at").defaultNow(),
  leftAt: timestamp("left_at"),
  isMuted: boolean("is_muted").default(false),
  metadata: jsonb("metadata").default({}),
}, (t) => [
  // addParticipant (server/modules/calls/gateway.ts) does a bare insert
  // with no prior existence check at all -- worse than a TOCTOU race,
  // duplication was previously guaranteed on any retry. Scoped to
  // currently-active (leftAt IS NULL) so a genuine leave-then-rejoin still
  // gets its own row.
  uniqueIndex("call_participants_call_phone_active_idx").on(t.callId, t.phoneNumber).where(sql`left_at IS NULL`),
]);

// Call Consent (privacy and compliance)
export const callConsents = pgTable("call_consents", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  translationProcessing: boolean("translation_processing").default(true),
  audioRecording: boolean("audio_recording").default(false),
  emotionAnalysis: boolean("emotion_analysis").default(true),
  dataRetention: text("data_retention").default("none"),    // none, session, 7days, 30days
  consentVersion: text("consent_version").notNull(),
  consentTimestamp: timestamp("consent_timestamp").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

// IP Whitelist (for enterprise security)
export const ipWhitelists = pgTable("ip_whitelists", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull(),
  ipAddress: text("ip_address").notNull(),        // Single IP or CIDR range (e.g., 192.168.1.0/24)
  description: text("description"),                // Human-readable description
  isActive: boolean("is_active").default(true),
  createdBy: integer("created_by"),               // User who added this IP
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("ip_whitelist_org_idx").on(table.organizationId),
  index("ip_whitelist_ip_idx").on(table.ipAddress),
]);

export const insertIpWhitelistSchema = createInsertSchema(ipWhitelists).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertIpWhitelist = z.infer<typeof insertIpWhitelistSchema>;
export type IpWhitelist = typeof ipWhitelists.$inferSelect;

// Registered Devices (for mobile app push notifications and call routing)
export const registeredDevices = pgTable("registered_devices", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  deviceId: text("device_id").notNull(),                  // Unique device identifier
  platform: text("platform").notNull(),                   // android, ios, web
  pushToken: text("push_token"),                          // FCM/APNs token for push notifications
  voipToken: text("voip_token"),                          // iOS VoIP push token (for CallKit)
  deviceName: text("device_name"),                        // Human-readable device name
  appVersion: text("app_version"),                        // App version for compatibility
  osVersion: text("os_version"),                          // OS version
  capabilities: jsonb("capabilities").default({}),        // Device capabilities (SIM, WebRTC, etc.)
  isActive: boolean("is_active").default(true),           // Whether device is active
  lastSeenAt: timestamp("last_seen_at").defaultNow(),     // Last activity timestamp
  registeredAt: timestamp("registered_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  userDeviceIdx: uniqueIndex("user_device_idx").on(table.userId, table.deviceId),
  platformIdx: index("device_platform_idx").on(table.platform),
}));

// Call Telemetry (for monitoring and debugging call quality)
export const callTelemetry = pgTable("call_telemetry", {
  id: serial("id").primaryKey(),
  callId: integer("call_id").notNull(),
  userId: integer("user_id"),                             // Optional: which user's perspective
  deviceId: text("device_id"),                            // Which device reported this
  timestamp: timestamp("timestamp").defaultNow(),
  // Audio quality metrics
  audioJitter: integer("audio_jitter"),                   // Jitter in ms
  audioPacketLoss: integer("audio_packet_loss"),          // Packet loss percentage * 100
  audioRtt: integer("audio_rtt"),                         // Round-trip time in ms
  audioCodec: text("audio_codec"),                        // Codec used (opus, etc.)
  // Translation metrics
  translationLatency: integer("translation_latency"),     // Translation latency in ms
  speechToTextLatency: integer("stt_latency"),            // STT latency in ms
  textToSpeechLatency: integer("tts_latency"),            // TTS latency in ms
  // Connection metrics
  connectionType: text("connection_type"),                // wifi, cellular, ethernet
  signalStrength: integer("signal_strength"),             // Signal quality 0-100
  // Error tracking
  errorType: text("error_type"),                          // Type of error if any
  errorMessage: text("error_message"),                    // Error details
  // Metadata
  metadata: jsonb("metadata").default({}),                // Additional metrics
}, (table) => ({
  callIdIdx: index("telemetry_call_idx").on(table.callId),
  userIdIdx: index("telemetry_user_idx").on(table.userId),
  timestampIdx: index("telemetry_timestamp_idx").on(table.timestamp),
}));

// === RELATIONS ===
export const organizationsRelations = relations(organizations, ({ many }) => ({
  members: many(orgMembers),
  users: many(users),
  voiceProfiles: many(voiceProfiles),
  conversations: many(conversations),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [users.organizationId],
    references: [organizations.id],
  }),
  voiceProfiles: many(voiceProfiles),
  conversations: many(conversations),
  memberships: many(orgMembers),
}));

export const orgMembersRelations = relations(orgMembers, ({ one }) => ({
  organization: one(organizations, {
    fields: [orgMembers.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [orgMembers.userId],
    references: [users.id],
  }),
}));

export const voiceProfilesRelations = relations(voiceProfiles, ({ one, many }) => ({
  user: one(users, {
    fields: [voiceProfiles.userId],
    references: [users.id],
  }),
  organization: one(organizations, {
    fields: [voiceProfiles.organizationId],
    references: [organizations.id],
  }),
  samples: many(voiceSamples),
}));

export const voiceSamplesRelations = relations(voiceSamples, ({ one }) => ({
  user: one(users, {
    fields: [voiceSamples.userId],
    references: [users.id],
  }),
  voiceProfile: one(voiceProfiles, {
    fields: [voiceSamples.voiceProfileId],
    references: [voiceProfiles.id],
  }),
}));

export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  user: one(users, {
    fields: [conversations.userId],
    references: [users.id],
  }),
  organization: one(organizations, {
    fields: [conversations.organizationId],
    references: [organizations.id],
  }),
  messages: many(messages),
}));

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
}));

// Voice Memos Relations
export const voiceMemosRelations = relations(voiceMemos, ({ one }) => ({
  sender: one(users, {
    fields: [voiceMemos.senderId],
    references: [users.id],
  }),
  recipient: one(users, {
    fields: [voiceMemos.recipientId],
    references: [users.id],
  }),
  groupChat: one(groupChats, {
    fields: [voiceMemos.groupChatId],
    references: [groupChats.id],
  }),
  voiceProfile: one(voiceProfiles, {
    fields: [voiceMemos.voiceProfileId],
    references: [voiceProfiles.id],
  }),
}));

// Group Chats Relations
export const groupChatsRelations = relations(groupChats, ({ one, many }) => ({
  creator: one(users, {
    fields: [groupChats.createdById],
    references: [users.id],
  }),
  organization: one(organizations, {
    fields: [groupChats.organizationId],
    references: [organizations.id],
  }),
  members: many(groupChatMembers),
  messages: many(groupChatMessages),
  voiceMemos: many(voiceMemos),
}));

export const groupChatMembersRelations = relations(groupChatMembers, ({ one }) => ({
  groupChat: one(groupChats, {
    fields: [groupChatMembers.groupChatId],
    references: [groupChats.id],
  }),
  user: one(users, {
    fields: [groupChatMembers.userId],
    references: [users.id],
  }),
}));

export const groupChatMessagesRelations = relations(groupChatMessages, ({ one }) => ({
  groupChat: one(groupChats, {
    fields: [groupChatMessages.groupChatId],
    references: [groupChats.id],
  }),
  sender: one(users, {
    fields: [groupChatMessages.senderId],
    references: [users.id],
  }),
  replyTo: one(groupChatMessages, {
    fields: [groupChatMessages.replyToId],
    references: [groupChatMessages.id],
  }),
}));

export const bridgedCallsRelations = relations(bridgedCalls, ({ one, many }) => ({
  callerUser: one(users, {
    fields: [bridgedCalls.callerUserId],
    references: [users.id],
  }),
  receiverUser: one(users, {
    fields: [bridgedCalls.receiverUserId],
    references: [users.id],
  }),
  translations: many(callTranslations),
  participants: many(callParticipants),
}));

export const callTranslationsRelations = relations(callTranslations, ({ one }) => ({
  call: one(bridgedCalls, {
    fields: [callTranslations.callId],
    references: [bridgedCalls.id],
  }),
}));

export const callParticipantsRelations = relations(callParticipants, ({ one }) => ({
  call: one(bridgedCalls, {
    fields: [callParticipants.callId],
    references: [bridgedCalls.id],
  }),
  user: one(users, {
    fields: [callParticipants.userId],
    references: [users.id],
  }),
}));

export const callConsentsRelations = relations(callConsents, ({ one }) => ({
  user: one(users, {
    fields: [callConsents.userId],
    references: [users.id],
  }),
}));

export const registeredDevicesRelations = relations(registeredDevices, ({ one }) => ({
  user: one(users, {
    fields: [registeredDevices.userId],
    references: [users.id],
  }),
}));

export const callTelemetryRelations = relations(callTelemetry, ({ one }) => ({
  call: one(bridgedCalls, {
    fields: [callTelemetry.callId],
    references: [bridgedCalls.id],
  }),
  user: one(users, {
    fields: [callTelemetry.userId],
    references: [users.id],
  }),
}));

// === MEETING ROOM RELATIONS ===
export const meetingRoomsRelations = relations(meetingRooms, ({ one, many }) => ({
  host: one(users, {
    fields: [meetingRooms.hostUserId],
    references: [users.id],
  }),
  organization: one(organizations, {
    fields: [meetingRooms.organizationId],
    references: [organizations.id],
  }),
  participants: many(meetingParticipants),
}));

export const meetingParticipantsRelations = relations(meetingParticipants, ({ one }) => ({
  meeting: one(meetingRooms, {
    fields: [meetingParticipants.meetingId],
    references: [meetingRooms.id],
  }),
  user: one(users, {
    fields: [meetingParticipants.userId],
    references: [users.id],
  }),
}));

// === DYNAMIC LOCATION SYSTEM ===
// Hierarchical location data: Country → State → District → City → Village → Pincode
// All data is database-driven, no hardcoded values

export const countries = pgTable("countries", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(), // ISO 3166-1 alpha-2 (IN, US, GB)
  name: text("name").notNull(),
  dialCode: text("dial_code"), // +91, +1, etc.
  currency: text("currency"), // INR, USD, etc.
  isEnabled: boolean("is_enabled").default(true),
  flagEmoji: text("flag_emoji"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("countries_enabled_idx").on(table.isEnabled),
]);

export const states = pgTable("states", {
  id: serial("id").primaryKey(),
  countryId: integer("country_id").notNull().references(() => countries.id, { onDelete: "cascade" }),
  code: text("code").notNull(), // State code (TS, AP, KA)
  name: text("name").notNull(),
  isEnabled: boolean("is_enabled").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("states_country_idx").on(table.countryId),
  uniqueIndex("states_country_code_unique_idx").on(table.countryId, table.code),
]);

export const districts = pgTable("districts", {
  id: serial("id").primaryKey(),
  stateId: integer("state_id").notNull().references(() => states.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  isEnabled: boolean("is_enabled").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("districts_state_idx").on(table.stateId),
]);

export const cities = pgTable("cities", {
  id: serial("id").primaryKey(),
  districtId: integer("district_id").notNull().references(() => districts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  isTier1: boolean("is_tier1").default(false), // Metro city
  isEnabled: boolean("is_enabled").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("cities_district_idx").on(table.districtId),
]);

export const villages = pgTable("villages", {
  id: serial("id").primaryKey(),
  cityId: integer("city_id").notNull().references(() => cities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  isEnabled: boolean("is_enabled").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("villages_city_idx").on(table.cityId),
]);

export const pincodes = pgTable("pincodes", {
  id: serial("id").primaryKey(),
  cityId: integer("city_id").references(() => cities.id, { onDelete: "cascade" }),
  villageId: integer("village_id").references(() => villages.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  areaName: text("area_name"),
  isEnabled: boolean("is_enabled").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("pincodes_city_idx").on(table.cityId),
  index("pincodes_village_idx").on(table.villageId),
  index("pincodes_code_idx").on(table.code),
]);

// === AUDIT LOGGING ===
// Track admin changes and critical actions (Super Admin view only)
// Do NOT log sensitive data (passwords, OTPs, call content)

export const AUDIT_ACTION = {
  CREATE: "create",
  UPDATE: "update",
  DELETE: "delete",
  APPROVE: "approve",
  REJECT: "reject",
  SUSPEND: "suspend",
  REACTIVATE: "reactivate",
  DEACTIVATE: "deactivate",
  CONSENT_ACTION: "consent_action",
  LOGIN: "login",
  LOGOUT: "logout",
  SETTINGS_CHANGE: "settings_change",
  CREDIT_ADJUSTMENT: "credit_adjustment",
  ROLE_CHANGE: "role_change",
  SUBMIT: "submit",
  ARCHIVE: "archive",
  RETURN_TO_DRAFT: "return_to_draft",
  MEMBER_ADDED: "member_added",
  MEMBER_REMOVED: "member_removed",
  SCHEDULE: "schedule",
  START: "start",
  COMPLETE: "complete",
  CANCEL: "cancel",
  FAIL: "fail",
  VERIFY: "verify",
  RESEND: "resend",
  /** A platform super admin opened a company's private data (e.g. call text). */
  ACCESS: "access",
} as const;

export type AuditAction = typeof AUDIT_ACTION[keyof typeof AUDIT_ACTION];

export const auditLogs = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id), // Who performed the action
  organizationId: integer("organization_id").references(() => organizations.id),
  action: text("action").notNull(), // AuditAction
  entityType: text("entity_type").notNull(), // user, organization, setting, etc.
  entityId: integer("entity_id"), // ID of affected entity
  oldValue: jsonb("old_value"), // Previous state (sanitized)
  newValue: jsonb("new_value"), // New state (sanitized)
  metadata: jsonb("metadata").default({}), // Additional context
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("audit_logs_user_idx").on(table.userId),
  index("audit_logs_org_idx").on(table.organizationId),
  index("audit_logs_action_idx").on(table.action),
  index("audit_logs_entity_idx").on(table.entityType, table.entityId),
  index("audit_logs_created_idx").on(table.createdAt),
]);

// === SUPPORTED LANGUAGES ===
// Database-driven language configuration

export const supportedLanguages = pgTable("supported_languages", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(), // en, te, ta, kn, hi
  name: text("name").notNull(), // English, Telugu, Tamil, Kannada, Hindi
  nativeName: text("native_name").notNull(), // English, తెలుగు, தமிழ், ಕನ್ನಡ, हिंदी
  isEnabled: boolean("is_enabled").default(true),
  isDefault: boolean("is_default").default(false),
  displayOrder: integer("display_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

// === TENANT DATA ISOLATION & DEDICATED DATABASES ===
export const tenantDatabases = pgTable("tenant_databases", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id),
  mode: text("mode").notNull().default("shared"), // shared, dedicated
  status: text("status").notNull().default("active"), // active, provisioning, suspended
  databaseUrl: text("database_url"),
  readReplicaUrl: text("read_replica_url"),
  schemaName: text("schema_name"),
  region: text("region").default("ap-south-1"),
  poolMax: integer("pool_max").default(10),
  enforceIsolationGuards: boolean("enforce_isolation_guards").default(true),
  metadata: jsonb("metadata").default({}),
  lastHealthStatus: text("last_health_status").default("unknown"),
  lastHealthCheckedAt: timestamp("last_health_checked_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  uniqueIndex("tenant_databases_org_unique_idx").on(table.organizationId),
  index("tenant_databases_status_idx").on(table.status),
]);

export const tenantSecurityPolicies = pgTable("tenant_security_policies", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id),
  requireTenantHeader: boolean("require_tenant_header").default(true),
  enforceSessionTenantBinding: boolean("enforce_session_tenant_binding").default(true),
  allowMultipleSessions: boolean("allow_multiple_sessions").default(true),
  sessionTimeoutMinutes: integer("session_timeout_minutes").default(1440),
  requireMfaForAdmins: boolean("require_mfa_for_admins").default(false),
  allowedEmailDomains: jsonb("allowed_email_domains").default([]),
  allowedIpRanges: jsonb("allowed_ip_ranges").default([]),
  ssoEnabled: boolean("sso_enabled").default(false),
  ssoProvider: text("sso_provider"),
  ssoMetadata: jsonb("sso_metadata").default({}),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  uniqueIndex("tenant_security_policies_org_unique_idx").on(table.organizationId),
  index("tenant_security_policies_mfa_idx").on(table.requireMfaForAdmins),
]);

// === PAYMENT CONFIGURATIONS ===
// Store payment gateway configurations (keys are encrypted/stored securely)

export const paymentGateways = pgTable("payment_gateways", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(), // razorpay, etc.
  displayName: text("display_name").notNull(),
  isEnabled: boolean("is_enabled").default(false),
  isTestMode: boolean("is_test_mode").default(true),
  configJson: jsonb("config_json").default({}), // Non-sensitive config
  // Sensitive keys stored separately in env/secrets, referenced by key name
  keyIdEnvVar: text("key_id_env_var"), // ENV variable name for key ID
  keySecretEnvVar: text("key_secret_env_var"), // ENV variable name for secret
  webhookSecret: text("webhook_secret"),
  supportedCurrencies: jsonb("supported_currencies").default(["INR"]),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// === BILLING PLANS ===
// Dynamic pricing plans for B2B and B2C

export const PLAN_TYPE = {
  B2B: "b2b",
  B2C: "b2c",
} as const;

export type PlanType = typeof PLAN_TYPE[keyof typeof PLAN_TYPE];

export const BILLING_MODEL = {
  PREPAID: "prepaid",
  POSTPAID: "postpaid",
  HYBRID: "hybrid",
} as const;

export type BillingModel = typeof BILLING_MODEL[keyof typeof BILLING_MODEL];

export const PLAN_DURATION = {
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
  QUARTERLY: "quarterly",
  YEARLY: "yearly",
  CUSTOM: "custom",
} as const;

export type PlanDuration = typeof PLAN_DURATION[keyof typeof PLAN_DURATION];

export const billingPlans = pgTable("billing_plans", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  planCode: text("plan_code"),
  description: text("description"),
  planType: text("plan_type").notNull(), // b2b, b2c
  billingModel: text("billing_model").notNull().default("prepaid"), // prepaid, postpaid
  duration: text("duration").notNull(), // daily, weekly, monthly, quarterly, yearly
  durationDays: integer("duration_days").notNull(), // Exact days for validity
  includedMinutes: integer("included_minutes").notNull(), // Voice minutes included
  priceInPaise: integer("price_in_paise").notNull(), // Price in smallest unit (paise)
  currency: text("currency").default("INR"),
  gstPercentage: integer("gst_percentage").default(18), // GST % (e.g., 18)
  features: jsonb("features").default({}), // { translation: true, emotion: true, etc. }
  perSecondBilling: boolean("per_second_billing").default(true),
  rates: jsonb("rates").default({
    voicePerMinutePaise: 0,
    videoPerMinutePaise: 0,
    translationPerMinutePaise: 0,
    recordingPerMinutePaise: 0,
  }),
  freeUnits: jsonb("free_units").default({
    minutes: 0,
    credits: 0,
  }),
  limits: jsonb("limits").default({
    maxConcurrentCalls: 0,
    dailyUsageLimit: 0,
  }),
  featuresEnabled: jsonb("features_enabled").default([]),
  isDefault: boolean("is_default").default(false),
  isEnabled: boolean("is_enabled").default(true),
  isFeatured: boolean("is_featured").default(false), // Show as recommended
  displayOrder: integer("display_order").default(0),
  effectiveFrom: timestamp("effective_from"),
  effectiveUntil: timestamp("effective_until"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("billing_plans_type_idx").on(table.planType),
  index("billing_plans_enabled_idx").on(table.isEnabled),
  uniqueIndex("billing_plans_code_unique_idx").on(table.planCode).where(sql`plan_code IS NOT NULL`),
]);

// === SUBSCRIPTIONS ===
// User/Org subscriptions to plans

export const SUBSCRIPTION_STATUS = {
  ACTIVE: "active",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
  SUSPENDED: "suspended",
  PENDING_PAYMENT: "pending_payment",
} as const;

export type SubscriptionStatus = typeof SUBSCRIPTION_STATUS[keyof typeof SUBSCRIPTION_STATUS];

export const subscriptions = pgTable("subscriptions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id), // For B2C
  organizationId: integer("organization_id").references(() => organizations.id), // For B2B
  planId: integer("plan_id").notNull().references(() => billingPlans.id),
  status: text("status").notNull().default("active"),
  billingModel: text("billing_model").notNull().default("prepaid"),
  // Time-based tracking
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  // Usage tracking
  minutesUsed: integer("minutes_used").default(0),
  minutesRemaining: integer("minutes_remaining").default(0),
  // For postpaid
  creditLimit: integer("credit_limit"), // Max usage before block
  currentUsage: integer("current_usage").default(0), // Current postpaid usage in paise
  // Renewal
  autoRenew: boolean("auto_renew").default(false),
  renewalReminder: boolean("renewal_reminder").default(true),
  lastRenewalAt: timestamp("last_renewal_at"),
  // Payment tracking
  gatewaySubscriptionId: text("gateway_subscription_id"), // Razorpay/Stripe ID
  lastPaymentId: integer("last_payment_id"),
  nextBillingDate: timestamp("next_billing_date"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("subscriptions_user_idx").on(table.userId),
  index("subscriptions_org_idx").on(table.organizationId),
  index("subscriptions_status_idx").on(table.status),
  index("subscriptions_plan_idx").on(table.planId),
]);

// === USAGE RECORDS ===
// Track usage per call/minute

export const usageRecords = pgTable("usage_records", {
  id: serial("id").primaryKey(),
  subscriptionId: integer("subscription_id").references(() => subscriptions.id),
  userId: integer("user_id").references(() => users.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  callId: integer("call_id"), // Reference to bridgedCalls
  externalCallId: text("external_call_id"),
  meetingId: integer("meeting_id"), // Reference to meetingRooms
  // Usage details
  usageType: text("usage_type").notNull(), // voice_call, meeting, translation, etc.
  callType: text("call_type"),
  durationSeconds: integer("duration_seconds").notNull(),
  minutesConsumed: integer("minutes_consumed").notNull(), // Rounded up
  // Features used
  translationUsed: boolean("translation_used").default(false),
  emotionAnalysisUsed: boolean("emotion_analysis_used").default(false),
  // Cost calculation
  baseCostPaise: integer("base_cost_paise").default(0),
  featureCostPaise: integer("feature_cost_paise").default(0),
  totalCostPaise: integer("total_cost_paise").default(0),
  costBreakdown: jsonb("cost_breakdown").default({}),
  billingSnapshot: jsonb("billing_snapshot").default({}),
  // Billing
  billed: boolean("billed").default(false),
  invoiceId: integer("invoice_id"),
  usageDate: timestamp("usage_date").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("usage_records_subscription_idx").on(table.subscriptionId),
  index("usage_records_user_idx").on(table.userId),
  index("usage_records_org_idx").on(table.organizationId),
  index("usage_records_date_idx").on(table.usageDate),
  index("usage_records_billed_idx").on(table.billed),
]);

// === INVOICES ===
// GST-compliant invoices

export const INVOICE_STATUS = {
  DRAFT: "draft",
  PENDING: "pending",
  PAID: "paid",
  OVERDUE: "overdue",
  CANCELLED: "cancelled",
  REFUNDED: "refunded",
} as const;

export type InvoiceStatus = typeof INVOICE_STATUS[keyof typeof INVOICE_STATUS];

export const invoices = pgTable("invoices", {
  id: serial("id").primaryKey(),
  invoiceNumber: text("invoice_number").notNull().unique(),
  userId: integer("user_id").references(() => users.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  subscriptionId: integer("subscription_id").references(() => subscriptions.id),
  // Invoice period
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  // Amounts (all in paise)
  subtotalPaise: integer("subtotal_paise").notNull(),
  discountPaise: integer("discount_paise").default(0),
  taxableAmountPaise: integer("taxable_amount_paise").notNull(),
  cgstPaise: integer("cgst_paise").default(0),
  sgstPaise: integer("sgst_paise").default(0),
  igstPaise: integer("igst_paise").default(0),
  totalTaxPaise: integer("total_tax_paise").notNull(),
  totalAmountPaise: integer("total_amount_paise").notNull(),
  currency: text("currency").default("INR"),
  // GST details
  gstPercentage: integer("gst_percentage").default(18),
  placeOfSupply: text("place_of_supply"),
  isInterState: boolean("is_inter_state").default(false),
  // Customer details (snapshot at invoice time)
  customerName: text("customer_name").notNull(),
  customerEmail: text("customer_email"),
  customerPhone: text("customer_phone"),
  customerGstin: text("customer_gstin"),
  customerAddress: text("customer_address"),
  // Seller details (snapshot)
  sellerName: text("seller_name").notNull(),
  sellerGstin: text("seller_gstin"),
  sellerAddress: text("seller_address"),
  // Status and dates
  status: text("status").notNull().default("pending"),
  dueDate: timestamp("due_date"),
  paidAt: timestamp("paid_at"),
  paymentId: integer("payment_id"),
  // PDF
  pdfUrl: text("pdf_url"),
  // Notes
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("invoices_user_idx").on(table.userId),
  index("invoices_org_idx").on(table.organizationId),
  index("invoices_status_idx").on(table.status),
  index("invoices_number_idx").on(table.invoiceNumber),
]);

// === INVOICE LINE ITEMS ===
export const invoiceLineItems = pgTable("invoice_line_items", {
  id: serial("id").primaryKey(),
  invoiceId: integer("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  quantity: integer("quantity").notNull().default(1),
  unitPricePaise: integer("unit_price_paise").notNull(),
  totalPaise: integer("total_paise").notNull(),
  usageRecordId: integer("usage_record_id"),
  planId: integer("plan_id"),
  hsnCode: text("hsn_code"), // HSN/SAC code for GST
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("invoice_line_items_invoice_idx").on(table.invoiceId),
]);

// === GST SETTINGS ===
// Platform and organization GST configuration

export const gstSettings = pgTable("gst_settings", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").references(() => organizations.id), // null = platform settings
  gstin: text("gstin"), // GST Identification Number
  panNumber: text("pan_number"),
  legalName: text("legal_name").notNull(),
  tradeName: text("trade_name"),
  registeredAddress: text("registered_address"),
  stateCode: text("state_code"), // For CGST/SGST calculation
  placeOfSupply: text("place_of_supply"),
  invoicePrefix: text("invoice_prefix").default("INV"),
  invoiceCounter: integer("invoice_counter").default(1),
  hsnCode: text("hsn_code").default("998314"), // Telecom services
  defaultGstRate: integer("default_gst_rate").default(18),
  isVerified: boolean("is_verified").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("gst_settings_org_idx").on(table.organizationId),
]);

// === BILLING SETTINGS ===
// Organization-level billing preferences

export const billingSettings = pgTable("billing_settings", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id).unique(),
  // Billing model preferences
  allowedBillingModels: jsonb("allowed_billing_models").default(["prepaid"]), // ["prepaid", "postpaid"]
  currentBillingModel: text("current_billing_model").default("prepaid"),
  // Postpaid settings
  postpaidEnabled: boolean("postpaid_enabled").default(false),
  postpaidApproved: boolean("postpaid_approved").default(false),
  postpaidApprovedBy: integer("postpaid_approved_by"),
  postpaidApprovedAt: timestamp("postpaid_approved_at"),
  creditLimitPaise: integer("credit_limit_paise").default(0),
  currentOutstandingPaise: integer("current_outstanding_paise").default(0),
  // Billing cycle
  billingCycleDay: integer("billing_cycle_day").default(1), // Day of month for invoicing
  paymentTermsDays: integer("payment_terms_days").default(15), // Days to pay invoice
  // Low credit warnings
  lowCreditThreshold: integer("low_credit_threshold").default(100), // Minutes
  lowCreditAlertSent: boolean("low_credit_alert_sent").default(false),
  // Auto-pay
  autoPayEnabled: boolean("auto_pay_enabled").default(false),
  autoPayPaymentMethodId: integer("auto_pay_payment_method_id"),
  // Block settings
  blockOnZeroCredits: boolean("block_on_zero_credits").default(true),
  blockOnCreditLimitExceeded: boolean("block_on_credit_limit_exceeded").default(true),
  isBlocked: boolean("is_blocked").default(false),
  blockedReason: text("blocked_reason"),
  blockedAt: timestamp("blocked_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("billing_settings_org_idx").on(table.organizationId),
]);

// === STRICT BILLING ACCOUNTS ===
// Tenant-level wallet, credit, plan assignment, and guard rails

export const billingAccounts = pgTable("billing_accounts", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id).unique(),
  assignedPlanId: integer("assigned_plan_id").references(() => billingPlans.id),
  billingType: text("billing_type").notNull().default("prepaid"),
  customPricingOverride: jsonb("custom_pricing_override").default({}),
  walletBalancePaise: integer("wallet_balance_paise").notNull().default(0),
  lockedBalancePaise: integer("locked_balance_paise").notNull().default(0),
  includedSecondsRemaining: integer("included_seconds_remaining").notNull().default(0),
  includedCreditsRemaining: integer("included_credits_remaining").notNull().default(0),
  creditLimitPaise: integer("credit_limit_paise").notNull().default(0),
  outstandingPostpaidPaise: integer("outstanding_postpaid_paise").notNull().default(0),
  maxConcurrentCalls: integer("max_concurrent_calls").notNull().default(0),
  dailyUsageLimitSeconds: integer("daily_usage_limit_seconds").notNull().default(0),
  currentDayUsageSeconds: integer("current_day_usage_seconds").notNull().default(0),
  usageDayAnchor: timestamp("usage_day_anchor").defaultNow(),
  currency: text("currency").default("INR"),
  status: text("status").notNull().default("active"),
  isBlocked: boolean("is_blocked").default(false),
  blockedReason: text("blocked_reason"),
  blockedAt: timestamp("blocked_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("billing_accounts_org_idx").on(table.organizationId),
  index("billing_accounts_status_idx").on(table.status),
]);

// === BILLING RESERVATIONS ===
// Funds or credit reserved against an active call session

export const billingReservations = pgTable("billing_reservations", {
  id: serial("id").primaryKey(),
  reservationId: text("reservation_id").notNull().unique(),
  billingAccountId: integer("billing_account_id").references(() => billingAccounts.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  subscriptionId: integer("subscription_id").references(() => subscriptions.id),
  userId: integer("user_id").references(() => users.id),
  callId: text("call_id").notNull(),
  callType: text("call_type").notNull(),
  translationEnabled: boolean("translation_enabled").default(false),
  recordingEnabled: boolean("recording_enabled").default(false),
  reservedAmountPaise: integer("reserved_amount_paise").notNull().default(0),
  consumedAmountPaise: integer("consumed_amount_paise").notNull().default(0),
  releasedAmountPaise: integer("released_amount_paise").notNull().default(0),
  status: text("status").notNull().default("active"),
  expiresAt: timestamp("expires_at"),
  finalizedAt: timestamp("finalized_at"),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("billing_reservations_reservation_idx").on(table.reservationId),
  index("billing_reservations_call_idx").on(table.callId),
  index("billing_reservations_org_idx").on(table.organizationId),
  index("billing_reservations_status_idx").on(table.status),
]);

// === BILLING LEDGER ENTRIES ===
// Immutable money movement trail for audits and reconciliation

export const billingLedgerEntries = pgTable("billing_ledger_entries", {
  id: serial("id").primaryKey(),
  billingAccountId: integer("billing_account_id").references(() => billingAccounts.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  subscriptionId: integer("subscription_id").references(() => subscriptions.id),
  reservationId: text("reservation_id"),
  callId: text("call_id"),
  userId: integer("user_id").references(() => users.id),
  entryType: text("entry_type").notNull(),
  direction: text("direction").notNull(),
  amountPaise: integer("amount_paise").notNull(),
  balanceAfterPaise: integer("balance_after_paise"),
  metadata: jsonb("metadata").default({}),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("billing_ledger_entries_account_idx").on(table.billingAccountId),
  index("billing_ledger_entries_org_idx").on(table.organizationId),
  index("billing_ledger_entries_call_idx").on(table.callId),
  index("billing_ledger_entries_type_idx").on(table.entryType),
]);

// === CALL BILLING RECORDS ===
// Exact per-call money breakdown used for audit, analytics, and invoice generation

export const callBillingRecords = pgTable("call_billing_records", {
  id: serial("id").primaryKey(),
  callId: text("call_id").notNull().unique(),
  organizationId: integer("organization_id").references(() => organizations.id),
  billingAccountId: integer("billing_account_id").references(() => billingAccounts.id),
  subscriptionId: integer("subscription_id").references(() => subscriptions.id),
  reservationId: text("reservation_id"),
  userId: integer("user_id").references(() => users.id),
  callType: text("call_type").notNull(),
  joinMethod: text("join_method"),
  translationUsed: boolean("translation_used").default(false),
  recordingUsed: boolean("recording_used").default(false),
  voiceSeconds: integer("voice_seconds").notNull().default(0),
  videoSeconds: integer("video_seconds").notNull().default(0),
  translationSeconds: integer("translation_seconds").notNull().default(0),
  recordingSeconds: integer("recording_seconds").notNull().default(0),
  includedFreeSecondsUsed: integer("included_free_seconds_used").notNull().default(0),
  includedFreeCreditsUsed: integer("included_free_credits_used").notNull().default(0),
  prepaidDebitPaise: integer("prepaid_debit_paise").notNull().default(0),
  postpaidAccrualPaise: integer("postpaid_accrual_paise").notNull().default(0),
  totalCostPaise: integer("total_cost_paise").notNull().default(0),
  effectivePricing: jsonb("effective_pricing").default({}),
  costBreakdown: jsonb("cost_breakdown").default({}),
  status: text("status").notNull().default("active"),
  startedAt: timestamp("started_at").defaultNow(),
  endedAt: timestamp("ended_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("call_billing_records_org_idx").on(table.organizationId),
  index("call_billing_records_user_idx").on(table.userId),
  index("call_billing_records_status_idx").on(table.status),
  index("call_billing_records_started_idx").on(table.startedAt),
]);

// === PAYMENT TRANSACTIONS ===
// Track all payment transactions

export const PAYMENT_STATUS = {
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed",
  REFUNDED: "refunded",
  PARTIALLY_REFUNDED: "partially_refunded",
  CANCELLED: "cancelled",
} as const;

export type PaymentStatus = typeof PAYMENT_STATUS[keyof typeof PAYMENT_STATUS];

export const paymentTransactions = pgTable("payment_transactions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  gatewayId: integer("gateway_id").references(() => paymentGateways.id),
  gatewayOrderId: text("gateway_order_id"), // Razorpay order_id
  gatewayPaymentId: text("gateway_payment_id"), // Razorpay payment_id
  gatewaySignature: text("gateway_signature"), // For verification
  amount: integer("amount").notNull(), // Amount in smallest unit (paise)
  currency: text("currency").default("INR"),
  creditsToAdd: integer("credits_to_add"), // Credits to add on success
  status: text("status").default("pending"),
  failureReason: text("failure_reason"),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
}, (table) => [
  index("payment_transactions_user_idx").on(table.userId),
  index("payment_transactions_org_idx").on(table.organizationId),
  index("payment_transactions_status_idx").on(table.status),
  index("payment_transactions_gateway_order_idx").on(table.gatewayOrderId),
]);

// One transaction can have multiple refund attempts (partial refunds, or a
// retry after a failed gateway call) — a single status column on
// paymentTransactions can't represent that, hence a dedicated ledger table.
export const PAYMENT_REFUND_STATUS = {
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed",
} as const;

export const paymentRefunds = pgTable("payment_refunds", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id").notNull().references(() => paymentTransactions.id),
  gatewayRefundId: text("gateway_refund_id"), // Razorpay refund id (rfnd_...)
  amountPaise: integer("amount_paise").notNull(),
  currency: text("currency").default("INR"),
  isFullRefund: boolean("is_full_refund").default(false),
  status: text("status").default("pending"),
  reason: text("reason"),
  failureReason: text("failure_reason"),
  // Client- or server-supplied idempotency key — a unique index on this
  // column is what makes duplicate refund submissions safe to retry.
  idempotencyKey: text("idempotency_key"),
  initiatedBy: integer("initiated_by").references(() => users.id),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
}, (table) => [
  index("payment_refunds_transaction_idx").on(table.transactionId),
  index("payment_refunds_status_idx").on(table.status),
  uniqueIndex("payment_refunds_idempotency_key_idx").on(table.idempotencyKey),
]);

// === LEGAL CONTENT ===
// Store legal page content (Privacy Policy, Terms, etc.)

export const legalContent = pgTable("legal_content", {
  id: serial("id").primaryKey(),
  key: text("key").notNull(), // privacy_policy, terms_conditions, etc.
  languageCode: text("language_code").notNull().default("en"),
  title: text("title").notNull(),
  content: text("content").notNull(), // HTML or Markdown content
  version: integer("version").default(1),
  isActive: boolean("is_active").default(true),
  updatedBy: integer("updated_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  uniqueIndex("legal_content_key_lang_unique_idx").on(table.key, table.languageCode),
]);

// === SUPPORT CONTACTS ===
// Store support contact information

export const supportContacts = pgTable("support_contacts", {
  id: serial("id").primaryKey(),
  type: text("type").notNull(), // email, phone, whatsapp, address
  label: text("label").notNull(), // "General Support", "Sales", etc.
  value: text("value").notNull(), // The actual contact info
  languageCode: text("language_code").default("en"),
  isEnabled: boolean("is_enabled").default(true),
  displayOrder: integer("display_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

// === PRODUCTION READINESS TABLES ===

// App Versions - For forced updates and version management
export const APP_VERSION_STATUS = {
  ACTIVE: "active",
  DEPRECATED: "deprecated",
  DISCONTINUED: "discontinued",
} as const;

export type AppVersionStatus = typeof APP_VERSION_STATUS[keyof typeof APP_VERSION_STATUS];

export const appVersions = pgTable("app_versions", {
  id: serial("id").primaryKey(),
  platform: text("platform").notNull(), // ios, android, web
  version: text("version").notNull(), // semver: 1.0.0
  buildNumber: integer("build_number"),
  minSupportedVersion: text("min_supported_version"), // Force update if below this
  status: text("status").default("active"),
  releaseNotes: text("release_notes"),
  releaseDate: timestamp("release_date"),
  forceUpdate: boolean("force_update").default(false),
  downloadUrl: text("download_url"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("app_versions_platform_idx").on(table.platform),
  uniqueIndex("app_versions_platform_version_unique_idx").on(table.platform, table.version),
]);

// Rate Limit Configuration - Per-endpoint rate limiting rules
export const rateLimitRules = pgTable("rate_limit_rules", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  endpoint: text("endpoint").notNull(), // /api/auth/*, /api/call/*, etc.
  method: text("method").default("*"), // GET, POST, *, etc.
  windowMs: integer("window_ms").notNull().default(60000), // 1 minute default
  maxRequests: integer("max_requests").notNull().default(100),
  keyType: text("key_type").default("ip"), // ip, user, org, global
  isEnabled: boolean("is_enabled").default(true),
  bypassRoles: jsonb("bypass_roles").default([]), // Roles that bypass this limit
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("rate_limit_rules_endpoint_idx").on(table.endpoint),
]);

// Rate Limit Tracking - In-memory preferred, DB as fallback for persistence
export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  id: serial("id").primaryKey(),
  ruleId: integer("rule_id").references(() => rateLimitRules.id, { onDelete: "cascade" }),
  key: text("key").notNull(), // IP address, user ID, etc.
  requestCount: integer("request_count").default(0),
  windowStart: timestamp("window_start").defaultNow(),
  blockedUntil: timestamp("blocked_until"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("rate_limit_buckets_key_idx").on(table.key),
  index("rate_limit_buckets_rule_idx").on(table.ruleId),
]);

// Abuse Reports - User-submitted reports of abusive content/behavior
export const REPORT_STATUS = {
  PENDING: "pending",
  REVIEWING: "reviewing",
  RESOLVED: "resolved",
  DISMISSED: "dismissed",
} as const;

export type ReportStatus = typeof REPORT_STATUS[keyof typeof REPORT_STATUS];

export const abuseReports = pgTable("abuse_reports", {
  id: serial("id").primaryKey(),
  reporterUserId: integer("reporter_user_id").references(() => users.id),
  reportedUserId: integer("reported_user_id").references(() => users.id),
  reportedEntityType: text("reported_entity_type"), // user, message, call, meeting
  reportedEntityId: integer("reported_entity_id"),
  category: text("category").notNull(), // harassment, spam, fraud, inappropriate, other
  description: text("description"),
  evidence: jsonb("evidence").default([]), // Screenshots, logs (sanitized)
  status: text("status").default("pending"),
  reviewedBy: integer("reviewed_by").references(() => users.id),
  reviewNotes: text("review_notes"),
  resolution: text("resolution"),
  createdAt: timestamp("created_at").defaultNow(),
  resolvedAt: timestamp("resolved_at"),
}, (table) => [
  index("abuse_reports_status_idx").on(table.status),
  index("abuse_reports_reporter_idx").on(table.reporterUserId),
  index("abuse_reports_reported_idx").on(table.reportedUserId),
]);

// User Suspensions - Account suspension tracking
export const SUSPENSION_STATUS = {
  ACTIVE: "active",
  LIFTED: "lifted",
  EXPIRED: "expired",
} as const;

export type SuspensionStatus = typeof SUSPENSION_STATUS[keyof typeof SUSPENSION_STATUS];

export const userSuspensions = pgTable("user_suspensions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  category: text("category"), // abuse, fraud, policy_violation, etc.
  suspendedBy: integer("suspended_by").references(() => users.id),
  status: text("status").default("active"),
  startsAt: timestamp("starts_at").defaultNow(),
  expiresAt: timestamp("expires_at"), // null = permanent
  liftedAt: timestamp("lifted_at"),
  liftedBy: integer("lifted_by").references(() => users.id),
  notes: text("notes"),
  relatedReportId: integer("related_report_id").references(() => abuseReports.id),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("user_suspensions_user_idx").on(table.userId),
  index("user_suspensions_status_idx").on(table.status),
]);

// User Consents - Explicit consent tracking for GDPR/privacy
export const CONSENT_TYPE = {
  VOICE_RECORDING: "voice_recording",
  VIDEO_RECORDING: "video_recording",
  CALL_TRANSLATION: "call_translation",
  EMOTION_ANALYSIS: "emotion_analysis",
  DATA_PROCESSING: "data_processing",
  MARKETING: "marketing",
  ANALYTICS: "analytics",
} as const;

export type ConsentType = typeof CONSENT_TYPE[keyof typeof CONSENT_TYPE];

export const userConsents = pgTable("user_consents", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  consentType: text("consent_type").notNull(), // ConsentType
  granted: boolean("granted").notNull(),
  version: text("version").notNull(), // Policy version consented to
  scope: text("scope"), // all, specific_call, specific_meeting, etc.
  scopeId: integer("scope_id"), // ID of the specific scope
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  grantedAt: timestamp("granted_at").defaultNow(),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("user_consents_user_idx").on(table.userId),
  index("user_consents_type_idx").on(table.consentType),
]);

// Data Subject Requests - GDPR/privacy compliance
export const DATA_REQUEST_TYPE = {
  EXPORT: "export",
  DELETION: "deletion",
  RECTIFICATION: "rectification",
  RESTRICTION: "restriction",
  PORTABILITY: "portability",
} as const;

export type DataRequestType = typeof DATA_REQUEST_TYPE[keyof typeof DATA_REQUEST_TYPE];

export const DATA_REQUEST_STATUS = {
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
} as const;

export type DataRequestStatus = typeof DATA_REQUEST_STATUS[keyof typeof DATA_REQUEST_STATUS];

export const dataSubjectRequests = pgTable("data_subject_requests", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  requestType: text("request_type").notNull(), // DataRequestType
  status: text("status").default("pending"),
  requestDetails: jsonb("request_details").default({}),
  processedBy: integer("processed_by").references(() => users.id),
  resultUrl: text("result_url"), // For export requests
  completedAt: timestamp("completed_at"),
  expiresAt: timestamp("expires_at"), // When result file expires
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("data_subject_requests_user_idx").on(table.userId),
  index("data_subject_requests_status_idx").on(table.status),
]);

// Backup Jobs - Track backup operations for DR
export const BACKUP_STATUS = {
  PENDING: "pending",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
} as const;

export type BackupStatus = typeof BACKUP_STATUS[keyof typeof BACKUP_STATUS];

export const backupJobs = pgTable("backup_jobs", {
  id: serial("id").primaryKey(),
  backupType: text("backup_type").notNull(), // full, incremental, differential
  dataScope: text("data_scope").notNull(), // database, files, all
  status: text("status").default("pending"),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  sizeBytes: integer("size_bytes"),
  storagePath: text("storage_path"),
  retentionDays: integer("retention_days").default(30),
  expiresAt: timestamp("expires_at"),
  triggeredBy: text("triggered_by"), // scheduled, manual, pre-deploy
  errorMessage: text("error_message"),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("backup_jobs_status_idx").on(table.status),
  index("backup_jobs_created_idx").on(table.createdAt),
]);

// System Health Checks - Track platform health
export const HEALTH_STATUS = {
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  UNHEALTHY: "unhealthy",
  UNKNOWN: "unknown",
} as const;

export type HealthStatus = typeof HEALTH_STATUS[keyof typeof HEALTH_STATUS];

export const systemHealthLogs = pgTable("system_health_logs", {
  id: serial("id").primaryKey(),
  service: text("service").notNull(), // database, signaling, media, ai, storage
  status: text("status").notNull(),
  responseTimeMs: integer("response_time_ms"),
  errorMessage: text("error_message"),
  details: jsonb("details").default({}),
  checkedAt: timestamp("checked_at").defaultNow(),
}, (table) => [
  index("system_health_logs_service_idx").on(table.service),
  index("system_health_logs_checked_idx").on(table.checkedAt),
]);

// User Accessibility Preferences
export const userAccessibilityPrefs = pgTable("user_accessibility_prefs", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }).unique(),
  highContrast: boolean("high_contrast").default(false),
  reducedMotion: boolean("reduced_motion").default(false),
  fontSize: text("font_size").default("medium"), // small, medium, large, x-large
  screenReaderOptimized: boolean("screen_reader_optimized").default(false),
  colorBlindMode: text("color_blind_mode"), // protanopia, deuteranopia, tritanopia
  keyboardNavigation: boolean("keyboard_navigation").default(true),
  captionsEnabled: boolean("captions_enabled").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Data Residency Configuration - Region-based storage
export const DATA_REGION = {
  INDIA: "in",
  US: "us",
  EU: "eu",
  ASIA_PACIFIC: "apac",
} as const;

export type DataRegion = typeof DATA_REGION[keyof typeof DATA_REGION];

export const dataResidencyPolicies = pgTable("data_residency_policies", {
  id: serial("id").primaryKey(),
  region: text("region").notNull().unique(), // DataRegion
  displayName: text("display_name").notNull(),
  storageEndpoint: text("storage_endpoint"),
  databaseRegion: text("database_region"),
  isEnabled: boolean("is_enabled").default(true),
  complianceStandards: jsonb("compliance_standards").default([]), // GDPR, HIPAA, etc.
  retentionDays: integer("retention_days").default(365),
  createdAt: timestamp("created_at").defaultNow(),
});

// Environment Configuration
export const ENVIRONMENT_TYPE = {
  DEVELOPMENT: "development",
  STAGING: "staging",
  PRODUCTION: "production",
} as const;

export type EnvironmentType = typeof ENVIRONMENT_TYPE[keyof typeof ENVIRONMENT_TYPE];

export const environmentConfigs = pgTable("environment_configs", {
  id: serial("id").primaryKey(),
  environment: text("environment").notNull().unique(), // EnvironmentType
  displayName: text("display_name").notNull(),
  baseUrl: text("base_url"),
  apiUrl: text("api_url"),
  wsUrl: text("ws_url"),
  features: jsonb("features").default({}), // Feature flags per environment
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

// === BILLING FRAUD & ANOMALY DETECTION ===
export const billingAnomalies = pgTable("billing_anomalies", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  type: text("type").notNull(), // frequent_refunds, excessive_usage, session_hijack
  severity: text("severity").default("medium"),
  metadata: jsonb("metadata").default({}),
  isResolved: boolean("is_resolved").default(false),
  manualOverride: boolean("manual_override").default(false), // Allows bypass of anomaly detection
  overrideReason: text("override_reason"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("billing_anomalies_user_idx").on(table.userId),
  index("billing_anomalies_type_idx").on(table.type),
]);

// === ZOD SCHEMAS ===
export const insertOrganizationSchema = createInsertSchema(organizations).omit({ id: true, createdAt: true });
export const insertUserSchema = createInsertSchema(users).omit({ id: true, createdAt: true });
export const insertOrgMemberSchema = createInsertSchema(orgMembers).omit({ id: true, createdAt: true });
export const insertVoiceProfileSchema = createInsertSchema(voiceProfiles).omit({ id: true, createdAt: true });
export const insertBridgedCallSchema = createInsertSchema(bridgedCalls).omit({ id: true, createdAt: true });
export const insertCallTranslationSchema = createInsertSchema(callTranslations).omit({ id: true, timestamp: true });
export const insertCallParticipantSchema = createInsertSchema(callParticipants).omit({ id: true, joinedAt: true });
export const insertCallConsentSchema = createInsertSchema(callConsents).omit({ id: true, createdAt: true, consentTimestamp: true });
export const insertRegisteredDeviceSchema = createInsertSchema(registeredDevices).omit({ id: true, createdAt: true, registeredAt: true, lastSeenAt: true });
export const insertCallTelemetrySchema = createInsertSchema(callTelemetry).omit({ id: true, timestamp: true });
export const insertVoiceSampleSchema = createInsertSchema(voiceSamples).omit({ id: true, createdAt: true });
export const insertConversationSchema = createInsertSchema(conversations).omit({ id: true, createdAt: true });
export const insertMessageSchema = createInsertSchema(messages).omit({ id: true, createdAt: true });
export const insertPersonalChatThreadSchema = createInsertSchema(personalChatThreads).omit({ id: true, createdAt: true, updatedAt: true, lastMessageAt: true });
export const insertPersonalChatMessageSchema = createInsertSchema(personalChatMessages).omit({ id: true, createdAt: true, updatedAt: true, deliveredAt: true, seenAt: true });
export const insertVoiceMemoSchema = createInsertSchema(voiceMemos).omit({ id: true, createdAt: true });
export const insertGroupChatSchema = createInsertSchema(groupChats).omit({ id: true, createdAt: true, updatedAt: true });
export const insertGroupChatMemberSchema = createInsertSchema(groupChatMembers).omit({ id: true, joinedAt: true });
export const insertGroupChatMessageSchema = createInsertSchema(groupChatMessages).omit({ id: true, createdAt: true, updatedAt: true });
export const insertOtpChallengeSchema = createInsertSchema(otpChallenges).omit({ id: true, createdAt: true });
export const insertPlatformSettingSchema = createInsertSchema(platformSettings).omit({ id: true, updatedAt: true });
export const insertMeetingRoomSchema = createInsertSchema(meetingRooms).omit({ id: true, createdAt: true });
export const insertMeetingParticipantSchema = createInsertSchema(meetingParticipants).omit({ id: true, joinedAt: true });
export const insertCountrySchema = createInsertSchema(countries).omit({ id: true, createdAt: true });
export const insertStateSchema = createInsertSchema(states).omit({ id: true, createdAt: true });
export const insertDistrictSchema = createInsertSchema(districts).omit({ id: true, createdAt: true });
export const insertCitySchema = createInsertSchema(cities).omit({ id: true, createdAt: true });
export const insertVillageSchema = createInsertSchema(villages).omit({ id: true, createdAt: true });
export const insertPincodeSchema = createInsertSchema(pincodes).omit({ id: true, createdAt: true });
export const insertAuditLogSchema = createInsertSchema(auditLogs).omit({ id: true, createdAt: true });
export const insertSupportedLanguageSchema = createInsertSchema(supportedLanguages).omit({ id: true, createdAt: true });
export const insertTenantDatabaseSchema = createInsertSchema(tenantDatabases).omit({ id: true, createdAt: true, updatedAt: true, lastHealthCheckedAt: true });
export const insertTenantSecurityPolicySchema = createInsertSchema(tenantSecurityPolicies).omit({ id: true, createdAt: true, updatedAt: true });

// Billing schemas
export const insertBillingPlanSchema = createInsertSchema(billingPlans).omit({ id: true, createdAt: true, updatedAt: true });
export const insertSubscriptionSchema = createInsertSchema(subscriptions).omit({ id: true, createdAt: true, updatedAt: true });
export const insertUsageRecordSchema = createInsertSchema(usageRecords).omit({ id: true, createdAt: true });
export const insertInvoiceSchema = createInsertSchema(invoices).omit({ id: true, createdAt: true, updatedAt: true });
export const insertInvoiceLineItemSchema = createInsertSchema(invoiceLineItems).omit({ id: true, createdAt: true });
export const insertGstSettingsSchema = createInsertSchema(gstSettings).omit({ id: true, createdAt: true, updatedAt: true });
export const insertBillingSettingsSchema = createInsertSchema(billingSettings).omit({ id: true, createdAt: true, updatedAt: true });
export const insertBillingAccountSchema = createInsertSchema(billingAccounts).omit({ id: true, createdAt: true, updatedAt: true });
export const insertBillingReservationSchema = createInsertSchema(billingReservations).omit({ id: true, createdAt: true, updatedAt: true });
export const insertBillingLedgerEntrySchema = createInsertSchema(billingLedgerEntries).omit({ id: true, createdAt: true });
export const insertCallBillingRecordSchema = createInsertSchema(callBillingRecords).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPaymentGatewaySchema = createInsertSchema(paymentGateways).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPaymentTransactionSchema = createInsertSchema(paymentTransactions).omit({ id: true, createdAt: true });
export const insertLegalContentSchema = createInsertSchema(legalContent).omit({ id: true, createdAt: true, updatedAt: true });
export const insertSupportContactSchema = createInsertSchema(supportContacts).omit({ id: true, createdAt: true });

// Production readiness schemas
export const insertAppVersionSchema = createInsertSchema(appVersions).omit({ id: true, createdAt: true });
export const insertRateLimitRuleSchema = createInsertSchema(rateLimitRules).omit({ id: true, createdAt: true });
export const insertAbuseReportSchema = createInsertSchema(abuseReports).omit({ id: true, createdAt: true });
export const insertUserSuspensionSchema = createInsertSchema(userSuspensions).omit({ id: true, createdAt: true });
export const insertUserConsentSchema = createInsertSchema(userConsents).omit({ id: true, createdAt: true });
export const insertDataSubjectRequestSchema = createInsertSchema(dataSubjectRequests).omit({ id: true, createdAt: true });
export const insertBackupJobSchema = createInsertSchema(backupJobs).omit({ id: true, createdAt: true });
export const insertSystemHealthLogSchema = createInsertSchema(systemHealthLogs).omit({ id: true });
export const insertUserAccessibilityPrefsSchema = createInsertSchema(userAccessibilityPrefs).omit({ id: true, createdAt: true, updatedAt: true });
export const insertDataResidencyPolicySchema = createInsertSchema(dataResidencyPolicies).omit({ id: true, createdAt: true });
export const insertEnvironmentConfigSchema = createInsertSchema(environmentConfigs).omit({ id: true, createdAt: true });

// === TYPES ===
export type Organization = typeof organizations.$inferSelect;
export type InsertOrganization = z.infer<typeof insertOrganizationSchema>;
export type User = typeof users.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type OrgMember = typeof orgMembers.$inferSelect;
export type InsertOrgMember = z.infer<typeof insertOrgMemberSchema>;
export type VoiceProfile = typeof voiceProfiles.$inferSelect;
export type InsertVoiceProfile = z.infer<typeof insertVoiceProfileSchema>;
export type VoiceSample = typeof voiceSamples.$inferSelect;
export type InsertVoiceSample = z.infer<typeof insertVoiceSampleSchema>;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type PersonalChatThread = typeof personalChatThreads.$inferSelect;
export type InsertPersonalChatThread = z.infer<typeof insertPersonalChatThreadSchema>;
export type PersonalChatMessage = typeof personalChatMessages.$inferSelect;
export type InsertPersonalChatMessage = z.infer<typeof insertPersonalChatMessageSchema>;
export type VoiceMemo = typeof voiceMemos.$inferSelect;
export type InsertVoiceMemo = z.infer<typeof insertVoiceMemoSchema>;
export type GroupChat = typeof groupChats.$inferSelect;
export type InsertGroupChat = z.infer<typeof insertGroupChatSchema>;
export type GroupChatMember = typeof groupChatMembers.$inferSelect;
export type InsertGroupChatMember = z.infer<typeof insertGroupChatMemberSchema>;
export type GroupChatMessage = typeof groupChatMessages.$inferSelect;
export type InsertGroupChatMessage = z.infer<typeof insertGroupChatMessageSchema>;
export type BridgedCall = typeof bridgedCalls.$inferSelect;
export type InsertBridgedCall = z.infer<typeof insertBridgedCallSchema>;
export type CallTranslation = typeof callTranslations.$inferSelect;
export type InsertCallTranslation = z.infer<typeof insertCallTranslationSchema>;
export type CallParticipant = typeof callParticipants.$inferSelect;
export type InsertCallParticipant = z.infer<typeof insertCallParticipantSchema>;
export type CallConsent = typeof callConsents.$inferSelect;
export type InsertCallConsent = z.infer<typeof insertCallConsentSchema>;
export type RegisteredDevice = typeof registeredDevices.$inferSelect;
export type InsertRegisteredDevice = z.infer<typeof insertRegisteredDeviceSchema>;
export type CallTelemetry = typeof callTelemetry.$inferSelect;
export type InsertCallTelemetry = z.infer<typeof insertCallTelemetrySchema>;
export type OtpChallenge = typeof otpChallenges.$inferSelect;
export type InsertOtpChallenge = z.infer<typeof insertOtpChallengeSchema>;
export type PlatformSetting = typeof platformSettings.$inferSelect;
export type InsertPlatformSetting = z.infer<typeof insertPlatformSettingSchema>;
export type MeetingRoom = typeof meetingRooms.$inferSelect;
export type InsertMeetingRoom = z.infer<typeof insertMeetingRoomSchema>;
export type MeetingParticipant = typeof meetingParticipants.$inferSelect;
export type InsertMeetingParticipant = z.infer<typeof insertMeetingParticipantSchema>;
export type Country = typeof countries.$inferSelect;
export type InsertCountry = z.infer<typeof insertCountrySchema>;
export type State = typeof states.$inferSelect;
export type InsertState = z.infer<typeof insertStateSchema>;
export type District = typeof districts.$inferSelect;
export type InsertDistrict = z.infer<typeof insertDistrictSchema>;
export type City = typeof cities.$inferSelect;
export type InsertCity = z.infer<typeof insertCitySchema>;
export type Village = typeof villages.$inferSelect;
export type InsertVillage = z.infer<typeof insertVillageSchema>;
export type Pincode = typeof pincodes.$inferSelect;
export type InsertPincode = z.infer<typeof insertPincodeSchema>;
export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertAuditLog = z.infer<typeof insertAuditLogSchema>;
export type TenantDatabase = typeof tenantDatabases.$inferSelect;
export type InsertTenantDatabase = z.infer<typeof insertTenantDatabaseSchema>;
export type TenantSecurityPolicy = typeof tenantSecurityPolicies.$inferSelect;
export type InsertTenantSecurityPolicy = z.infer<typeof insertTenantSecurityPolicySchema>;
export type SupportedLanguage = typeof supportedLanguages.$inferSelect;
export type InsertSupportedLanguage = z.infer<typeof insertSupportedLanguageSchema>;
export type PaymentGateway = typeof paymentGateways.$inferSelect;
export type InsertPaymentGateway = z.infer<typeof insertPaymentGatewaySchema>;
export type PaymentTransaction = typeof paymentTransactions.$inferSelect;
export type InsertPaymentTransaction = z.infer<typeof insertPaymentTransactionSchema>;
export type PaymentRefund = typeof paymentRefunds.$inferSelect;
export type LegalContent = typeof legalContent.$inferSelect;
export type InsertLegalContent = z.infer<typeof insertLegalContentSchema>;
export type SupportContact = typeof supportContacts.$inferSelect;
export type InsertSupportContact = z.infer<typeof insertSupportContactSchema>;

// Billing types
export type BillingPlan = typeof billingPlans.$inferSelect;
export type InsertBillingPlan = z.infer<typeof insertBillingPlanSchema>;
export type Subscription = typeof subscriptions.$inferSelect;
export type InsertSubscription = z.infer<typeof insertSubscriptionSchema>;
export type UsageRecord = typeof usageRecords.$inferSelect;
export type InsertUsageRecord = z.infer<typeof insertUsageRecordSchema>;
export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = z.infer<typeof insertInvoiceSchema>;
export type InvoiceLineItem = typeof invoiceLineItems.$inferSelect;
export type InsertInvoiceLineItem = z.infer<typeof insertInvoiceLineItemSchema>;
export type GstSettings = typeof gstSettings.$inferSelect;
export type InsertGstSettings = z.infer<typeof insertGstSettingsSchema>;
export type BillingSettingsType = typeof billingSettings.$inferSelect;
export type InsertBillingSettings = z.infer<typeof insertBillingSettingsSchema>;
export type BillingAccount = typeof billingAccounts.$inferSelect;
export type InsertBillingAccount = z.infer<typeof insertBillingAccountSchema>;
export type BillingReservation = typeof billingReservations.$inferSelect;
export type InsertBillingReservation = z.infer<typeof insertBillingReservationSchema>;
export type BillingLedgerEntry = typeof billingLedgerEntries.$inferSelect;
export type InsertBillingLedgerEntry = z.infer<typeof insertBillingLedgerEntrySchema>;
export type CallBillingRecord = typeof callBillingRecords.$inferSelect;
export type InsertCallBillingRecord = z.infer<typeof insertCallBillingRecordSchema>;

// Production readiness types
export type AppVersion = typeof appVersions.$inferSelect;
export type InsertAppVersion = z.infer<typeof insertAppVersionSchema>;
export type RateLimitRule = typeof rateLimitRules.$inferSelect;
export type InsertRateLimitRule = z.infer<typeof insertRateLimitRuleSchema>;
export type RateLimitBucket = typeof rateLimitBuckets.$inferSelect;
export type AbuseReport = typeof abuseReports.$inferSelect;
export type InsertAbuseReport = z.infer<typeof insertAbuseReportSchema>;
export type UserSuspension = typeof userSuspensions.$inferSelect;
export type InsertUserSuspension = z.infer<typeof insertUserSuspensionSchema>;
export type UserConsent = typeof userConsents.$inferSelect;
export type InsertUserConsent = z.infer<typeof insertUserConsentSchema>;
export type DataSubjectRequest = typeof dataSubjectRequests.$inferSelect;
export type InsertDataSubjectRequest = z.infer<typeof insertDataSubjectRequestSchema>;
export type BackupJob = typeof backupJobs.$inferSelect;
export type InsertBackupJob = z.infer<typeof insertBackupJobSchema>;
export type SystemHealthLog = typeof systemHealthLogs.$inferSelect;
export type InsertSystemHealthLog = z.infer<typeof insertSystemHealthLogSchema>;
export type UserAccessibilityPrefs = typeof userAccessibilityPrefs.$inferSelect;
export type InsertUserAccessibilityPrefs = z.infer<typeof insertUserAccessibilityPrefsSchema>;
export type DataResidencyPolicy = typeof dataResidencyPolicies.$inferSelect;
export type InsertDataResidencyPolicy = z.infer<typeof insertDataResidencyPolicySchema>;
export type EnvironmentConfig = typeof environmentConfigs.$inferSelect;
export type InsertEnvironmentConfig = z.infer<typeof insertEnvironmentConfigSchema>;

// === PLATFORM SECRETS (encrypted configuration storage) ===
export const platformSecrets = pgTable("platform_secrets", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(), // e.g., "firebase_api_key", "turn_server_url"
  encryptedValue: text("encrypted_value").notNull(), // AES-256 encrypted value
  iv: text("iv").notNull(), // Initialization vector for decryption
  category: text("category").notNull(), // "firebase", "turn", "other"
  description: text("description"),
  isSet: boolean("is_set").default(true), // Whether a value is configured
  updatedBy: integer("updated_by"), // Super admin who last updated
  updatedAt: timestamp("updated_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("platform_secrets_key_idx").on(table.key),
  index("platform_secrets_category_idx").on(table.category),
]);

export const insertPlatformSecretSchema = createInsertSchema(platformSecrets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type PlatformSecret = typeof platformSecrets.$inferSelect;
export type InsertPlatformSecret = z.infer<typeof insertPlatformSecretSchema>;

// === SIGNALING SESSIONS (for multi-instance scaling) ===
export const signalingSessions = pgTable("signaling_sessions", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull().unique(),
  
  // Client identification
  userId: integer("user_id"),
  phoneNumber: text("phone_number"),
  deviceId: text("device_id"),
  
  // Session state
  isActive: boolean("is_active").default(true),
  activeCallId: text("active_call_id"),
  
  // Capabilities (stored as JSON for flexibility)
  capabilities: jsonb("capabilities").default({}),
  
  // Connection info
  serverInstance: text("server_instance"), // For multi-instance routing
  lastHeartbeat: timestamp("last_heartbeat").defaultNow(),
  
  createdAt: timestamp("created_at").defaultNow(),
  expiresAt: timestamp("expires_at"),
}, (table) => [
  index("signaling_sessions_session_id_idx").on(table.sessionId),
  index("signaling_sessions_user_id_idx").on(table.userId),
  index("signaling_sessions_phone_idx").on(table.phoneNumber),
  index("signaling_sessions_active_idx").on(table.isActive),
]);

export const insertSignalingSessionSchema = createInsertSchema(signalingSessions).omit({
  id: true,
  createdAt: true,
});

export type SignalingSession = typeof signalingSessions.$inferSelect;
export type InsertSignalingSession = z.infer<typeof insertSignalingSessionSchema>;

// === AI PERSONAS ===
// Custom AI personality profiles for different use cases
export const aiPersonas = pgTable("ai_personas", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  systemPrompt: text("system_prompt").notNull(),
  voiceId: text("voice_id").default("alloy"),
  avatarUrl: text("avatar_url"),
  category: text("category").default("general"),
  personality: text("personality").default("friendly"),
  language: text("language").default("en"),
  isPublic: boolean("is_public").default(false),
  isDefault: boolean("is_default").default(false),
  createdBy: integer("created_by").references(() => users.id),
  organizationId: integer("organization_id").references(() => organizations.id),
  settings: jsonb("settings").default({}),
  usageCount: integer("usage_count").default(0),
  rating: integer("rating").default(0),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("ai_personas_category_idx").on(table.category),
  index("ai_personas_public_idx").on(table.isPublic),
  index("ai_personas_org_idx").on(table.organizationId),
]);

export const insertAiPersonaSchema = createInsertSchema(aiPersonas).omit({
  id: true,
  usageCount: true,
  rating: true,
  createdAt: true,
});

export type AiPersona = typeof aiPersonas.$inferSelect;
export type InsertAiPersona = z.infer<typeof insertAiPersonaSchema>;

// === USER ANALYTICS ===
export const userAnalytics = pgTable("user_analytics", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  date: timestamp("date").notNull(),
  totalCalls: integer("total_calls").default(0),
  totalMinutes: integer("total_minutes").default(0),
  aiChatMinutes: integer("ai_chat_minutes").default(0),
  phoneCalls: integer("phone_calls").default(0),
  videoCalls: integer("video_calls").default(0),
  groupCalls: integer("group_calls").default(0),
  languagesUsed: jsonb("languages_used").default([]),
  emotionsDetected: jsonb("emotions_detected").default({}),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("user_analytics_user_idx").on(table.userId),
  index("user_analytics_date_idx").on(table.date),
]);

export const insertUserAnalyticsSchema = createInsertSchema(userAnalytics).omit({
  id: true,
  createdAt: true,
});

export type UserAnalytics = typeof userAnalytics.$inferSelect;
export type InsertUserAnalytics = z.infer<typeof insertUserAnalyticsSchema>;

// === API TYPES ===
export type ConversationWithMessages = Conversation & {
  messages: Message[];
};

export type PersonalChatThreadWithMessages = PersonalChatThread & {
  messages: PersonalChatMessage[];
};

export type UserWithOrg = User & {
  organization?: Organization | null;
};

export type BridgedCallWithDetails = BridgedCall & {
  translations?: CallTranslation[];
  participants?: CallParticipant[];
};

export type MeetingRoomWithDetails = MeetingRoom & {
  host?: User;
  participants?: MeetingParticipant[];
};

// === PROVIDER-AGNOSTIC TYPE ALIASES ===
// Use these for new code to abstract away legacy field names
export type SignalingSessionId = BridgedCall["callSid"];
export type MediaSessionId = BridgedCall["outboundCallSid"];

// Helper type to access session IDs with semantic names
export interface CallSessionIdentifiers {
  signalingSessionId: SignalingSessionId;
  mediaSessionId: MediaSessionId;
}

// === ENTERPRISE API KEYS ===
export const enterpriseApiKeys = pgTable("enterprise_api_keys", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull(),
  keyHash: text("key_hash").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull().default("pending"),
  permissions: jsonb("permissions").default([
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
  ]),
  rateLimitPerMinute: integer("rate_limit_per_minute").default(60),
  dailyQuota: integer("daily_quota").default(1000),
  usageCount: integer("usage_count").default(0),
  usageToday: integer("usage_today").default(0),
  usageResetDate: text("usage_reset_date"),
  lastUsedAt: timestamp("last_used_at"),
  activatedBy: integer("activated_by"),
  activatedAt: timestamp("activated_at"),
  suspendedAt: timestamp("suspended_at"),
  suspendedReason: text("suspended_reason"),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("enterprise_api_keys_org_idx").on(table.organizationId),
  index("enterprise_api_keys_hash_idx").on(table.keyHash),
  index("enterprise_api_keys_status_idx").on(table.status),
]);

export const enterpriseApiKeysRelations = relations(enterpriseApiKeys, ({ one }) => ({
  organization: one(organizations, {
    fields: [enterpriseApiKeys.organizationId],
    references: [organizations.id],
  }),
}));

export const insertEnterpriseApiKeySchema = createInsertSchema(enterpriseApiKeys).omit({
  id: true,
  createdAt: true,
});

export type EnterpriseApiKey = typeof enterpriseApiKeys.$inferSelect;
export type InsertEnterpriseApiKey = z.infer<typeof insertEnterpriseApiKeySchema>;

// === COMMUNICATION API PLATFORM ===
// SaaS-grade app-to-app calling with masking, dynamic pricing, and per-second billing
export const communicationVirtualNumbers = pgTable("communication_virtual_numbers", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull().default("msg91"),
  phoneNumber: text("phone_number").notNull().unique(),
  countryCode: text("country_code").notNull().default("IN"),
  region: text("region").notNull().default("ap-south-1"),
  status: text("status").notNull().default("available"), // available, assigned, maintenance, disabled
  capabilities: jsonb("capabilities").default({ voice: true, pstn: true, sms: false }),
  metadata: jsonb("metadata").default({}),
  lastAssignedAt: timestamp("last_assigned_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("communication_virtual_numbers_status_idx").on(table.status),
  index("communication_virtual_numbers_region_idx").on(table.region),
]);

export const communicationMaskedNumberMappings = pgTable("communication_masked_number_mappings", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull().unique(),
  virtualNumberId: integer("virtual_number_id"),
  apiKeyId: integer("api_key_id").notNull(),
  organizationId: integer("organization_id").notNull(),
  callerExternalId: text("caller_external_id"),
  calleeExternalId: text("callee_external_id"),
  callerRealNumber: text("caller_real_number").notNull(),
  calleeRealNumber: text("callee_real_number").notNull(),
  maskedNumber: text("masked_number").notNull(),
  status: text("status").notNull().default("active"), // active, expired, released
  expiresAt: timestamp("expires_at").notNull(),
  releasedAt: timestamp("released_at"),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("communication_masked_numbers_api_key_idx").on(table.apiKeyId),
  index("communication_masked_numbers_org_idx").on(table.organizationId),
  index("communication_masked_numbers_status_idx").on(table.status),
  index("communication_masked_numbers_expires_idx").on(table.expiresAt),
]);

export const communicationApiKeyPricing = pgTable("communication_api_key_pricing", {
  id: serial("id").primaryKey(),
  apiKeyId: integer("api_key_id").notNull().unique(),
  organizationId: integer("organization_id").notNull(),
  billingModel: text("billing_model").notNull().default("prepaid"), // prepaid, postpaid
  prepaidBalancePaise: integer("prepaid_balance_paise").notNull().default(0),
  postpaidCreditLimitPaise: integer("postpaid_credit_limit_paise").notNull().default(0),
  currentPostpaidUsagePaise: integer("current_postpaid_usage_paise").notNull().default(0),
  voiceRatePerSecondPaise: integer("voice_rate_per_second_paise"),
  videoRatePerSecondPaise: integer("video_rate_per_second_paise"),
  pstnFallbackRatePerSecondPaise: integer("pstn_fallback_rate_per_second_paise").notNull().default(0),
  connectionFeePaise: integer("connection_fee_paise").notNull().default(0),
  currency: text("currency").notNull().default("INR"),
  allowPstnFallback: boolean("allow_pstn_fallback").default(true),
  allowRecording: boolean("allow_recording").default(false),
  maxConcurrentSessions: integer("max_concurrent_sessions").notNull().default(100),
  region: text("region").notNull().default("ap-south-1"),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("communication_api_key_pricing_org_idx").on(table.organizationId),
  index("communication_api_key_pricing_billing_idx").on(table.billingModel),
]);

export const communicationSessions = pgTable("communication_sessions", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull().unique(),
  apiKeyId: integer("api_key_id").notNull(),
  organizationId: integer("organization_id").notNull(),
  pricingId: integer("pricing_id"),
  subscriptionId: integer("subscription_id"),
  maskedMappingId: integer("masked_mapping_id"),
  livekitRoomName: text("livekit_room_name"),
  callerIdentity: text("caller_identity").notNull(),
  calleeIdentity: text("callee_identity").notNull(),
  callerPhoneNumber: text("caller_phone_number"),
  calleePhoneNumber: text("callee_phone_number"),
  callerDisplayName: text("caller_display_name"),
  calleeDisplayName: text("callee_display_name"),
  callerLanguage: text("caller_language").default("en-IN"),
  calleeLanguage: text("callee_language").default("en-IN"),
  maskedNumber: text("masked_number"),
  callType: text("call_type").notNull().default("voice"), // voice, video
  transport: text("transport").notNull().default("webrtc"),
  joinMethod: text("join_method").notNull().default("app_to_app"),
  status: text("status").notNull().default("created"), // created, ringing, active, ended, failed, cancelled
  recordingEnabled: boolean("recording_enabled").default(false),
  aiAssistantEnabled: boolean("ai_assistant_enabled").default(false),
  maskingEnabled: boolean("masking_enabled").default(true),
  pstnFallbackEnabled: boolean("pstn_fallback_enabled").default(true),
  pstnCallId: text("pstn_call_id"),
  connectedParticipantCount: integer("connected_participant_count").default(0),
  billedSeconds: integer("billed_seconds").default(0),
  totalCostPaise: integer("total_cost_paise").default(0),
  metadata: jsonb("metadata").default({}),
  telemetry: jsonb("telemetry").default({}),
  startedAt: timestamp("started_at"),
  connectedAt: timestamp("connected_at"),
  endedAt: timestamp("ended_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("communication_sessions_api_key_idx").on(table.apiKeyId),
  index("communication_sessions_org_idx").on(table.organizationId),
  index("communication_sessions_status_idx").on(table.status),
  index("communication_sessions_created_idx").on(table.createdAt),
]);

export const communicationSessionEvents = pgTable("communication_session_events", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").default({}),
  occurredAt: timestamp("occurred_at").defaultNow(),
}, (table) => [
  index("communication_session_events_session_idx").on(table.sessionId),
  index("communication_session_events_time_idx").on(table.occurredAt),
]);

export const insertCommunicationVirtualNumberSchema = createInsertSchema(communicationVirtualNumbers).omit({
  id: true,
  lastAssignedAt: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCommunicationMaskedNumberMappingSchema = createInsertSchema(communicationMaskedNumberMappings).omit({
  id: true,
  releasedAt: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCommunicationApiKeyPricingSchema = createInsertSchema(communicationApiKeyPricing).omit({
  id: true,
  currentPostpaidUsagePaise: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCommunicationSessionSchema = createInsertSchema(communicationSessions).omit({
  id: true,
  connectedParticipantCount: true,
  billedSeconds: true,
  totalCostPaise: true,
  connectedAt: true,
  endedAt: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCommunicationSessionEventSchema = createInsertSchema(communicationSessionEvents).omit({
  id: true,
  occurredAt: true,
});

export type CommunicationVirtualNumber = typeof communicationVirtualNumbers.$inferSelect;
export type InsertCommunicationVirtualNumber = z.infer<typeof insertCommunicationVirtualNumberSchema>;
export type CommunicationMaskedNumberMapping = typeof communicationMaskedNumberMappings.$inferSelect;
export type InsertCommunicationMaskedNumberMapping = z.infer<typeof insertCommunicationMaskedNumberMappingSchema>;
export type CommunicationApiKeyPricing = typeof communicationApiKeyPricing.$inferSelect;
export type InsertCommunicationApiKeyPricing = z.infer<typeof insertCommunicationApiKeyPricingSchema>;
export type CommunicationSession = typeof communicationSessions.$inferSelect;
export type InsertCommunicationSession = z.infer<typeof insertCommunicationSessionSchema>;
export type CommunicationSessionEvent = typeof communicationSessionEvents.$inferSelect;
export type InsertCommunicationSessionEvent = z.infer<typeof insertCommunicationSessionEventSchema>;

// Extract session IDs from a call record
export function getCallSessionIds(call: BridgedCall): CallSessionIdentifiers {
  return {
    signalingSessionId: call.callSid,
    mediaSessionId: call.outboundCallSid,
  };
}

// ═══════════════════════════════════════════════════════════════════════
// USER CONTACTS (Address Book) — Server-synced, never localStorage only
// ═══════════════════════════════════════════════════════════════════════

export const userContacts = pgTable("user_contacts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(), // owner of this contact
  name: text("name").notNull(),
  identifier: text("identifier").notNull(), // phone, email, or username
  language: text("language").default("en"),
  isFavorite: boolean("is_favorite").default(false),
  lastCalledAt: timestamp("last_called_at"),
  avatarUrl: text("avatar_url"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_user_contacts_user_id").on(table.userId),
]);

export const insertUserContactSchema = createInsertSchema(userContacts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type UserContact = typeof userContacts.$inferSelect;
export type InsertUserContact = z.infer<typeof insertUserContactSchema>;

// ═══════════════════════════════════════════════════════════════════════
// AGENT SKILLS — B2B skill-based routing
// ═══════════════════════════════════════════════════════════════════════

export const agentSkills = pgTable("agent_skills", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  skills: jsonb("skills").notNull().default([]),           // string[] e.g. ["en", "te", "hi", "sales", "support"]
  maxConcurrentCalls: integer("max_concurrent_calls").notNull().default(3),
  isAvailable: boolean("is_available").notNull().default(true),
  priority: integer("priority").notNull().default(1),      // higher = preferred
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("agent_skills_org_idx").on(table.organizationId),
  index("agent_skills_user_idx").on(table.userId),
  index("agent_skills_available_idx").on(table.isAvailable),
]);

export const insertAgentSkillSchema = createInsertSchema(agentSkills).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type AgentSkill = typeof agentSkills.$inferSelect;
export type InsertAgentSkill = z.infer<typeof insertAgentSkillSchema>;

// ═══════════════════════════════════════════════════════════════════════
// ORG DID NUMBERS — per-org outbound caller ID + inbound routing
// ═══════════════════════════════════════════════════════════════════════

export const orgDIDNumbers = pgTable("org_did_numbers", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  phoneNumber: text("phone_number").notNull(),             // E.164 e.g. +911800XXXXXX
  label: text("label"),                                    // e.g. "Sales", "Support"
  type: text("type").notNull().default("inbound"),         // inbound, outbound, both
  provider: text("provider").notNull().default("msg91"),
  isActive: boolean("is_active").notNull().default(true),
  ivrEnabled: boolean("ivr_enabled").notNull().default(false),
  ivrConfig: jsonb("ivr_config").default({}),              // { greeting, menuOptions: [{digit, action, targetSkill}] }
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("org_did_numbers_org_idx").on(table.organizationId),
  index("org_did_numbers_phone_idx").on(table.phoneNumber),
]);

export const insertOrgDIDNumberSchema = createInsertSchema(orgDIDNumbers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type OrgDIDNumber = typeof orgDIDNumbers.$inferSelect;
export type InsertOrgDIDNumber = z.infer<typeof insertOrgDIDNumberSchema>;

// ═══════════════════════════════════════════════════════════════════════
// ENTERPRISE HUB — Existing Number Integration (bring-your-own-number)
// ═══════════════════════════════════════════════════════════════════════

export const enterpriseNumbers = pgTable("enterprise_numbers", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  phoneNumber: text("phone_number").notNull(),           // E.164
  label: text("label"),                                  // "Sales Hotline", "Support"
  carrier: text("carrier").notNull().default("unknown"), // airtel | jio | vi | bsnl | sip | did | tollfree | international
  integrationType: text("integration_type").notNull(),   // sip_trunk | call_forwarding | cloud_pbx | ivr | contact_center | api_based | webhook_based
  verificationStatus: text("verification_status").notNull().default("pending"), // pending | verified | failed
  isActive: boolean("is_active").notNull().default(false),
  aiEnabled: boolean("ai_enabled").notNull().default(false),
  countryCode: text("country_code").notNull().default("IN"),
  forwardingTarget: text("forwarding_target"),           // E.164 target for call_forwarding type
  webhookUrl: text("webhook_url"),                       // target for webhook_based type
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("enterprise_numbers_org_idx").on(t.organizationId),
  index("enterprise_numbers_phone_idx").on(t.phoneNumber),
]);

export const insertEnterpriseNumberSchema = createInsertSchema(enterpriseNumbers).omit({ id: true, createdAt: true, updatedAt: true });
export type EnterpriseNumber = typeof enterpriseNumbers.$inferSelect;
export type InsertEnterpriseNumber = z.infer<typeof insertEnterpriseNumberSchema>;

// ── Number Ownership Verification Workflow ───────────────────────────────────

export const numberVerifications = pgTable("number_verifications", {
  id: serial("id").primaryKey(),
  enterpriseNumberId: integer("enterprise_number_id").notNull().references(() => enterpriseNumbers.id, { onDelete: "cascade" }),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  method: text("method").notNull(),                      // otp_sms | otp_call | dns_txt | callback | manual_review
  status: text("status").notNull().default("pending"),   // pending | sent | verified | failed | expired
  otp: text("otp"),                                      // hashed
  otpExpiresAt: timestamp("otp_expires_at"),
  attempts: integer("attempts").notNull().default(0),
  verifiedAt: timestamp("verified_at"),
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("number_verifications_number_idx").on(t.enterpriseNumberId),
]);

export const insertNumberVerificationSchema = createInsertSchema(numberVerifications).omit({ id: true, createdAt: true });
export type NumberVerification = typeof numberVerifications.$inferSelect;
export type InsertNumberVerification = z.infer<typeof insertNumberVerificationSchema>;

// ── SIP Trunk Configurations ─────────────────────────────────────────────────

export const sipIntegrations = pgTable("sip_integrations", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").references(() => enterpriseNumbers.id, { onDelete: "set null" }),
  label: text("label").notNull(),
  sipServer: text("sip_server").notNull(),               // sip.provider.com
  sipPort: integer("sip_port").notNull().default(5060),
  sipUsername: text("sip_username"),
  sipPassword: text("sip_password"),                     // encrypted at rest
  transport: text("transport").notNull().default("udp"), // udp | tcp | tls
  codecPreference: text("codec_preference").default("PCMU,PCMA,G729"),
  isActive: boolean("is_active").notNull().default(true),
  registrationStatus: text("registration_status").default("unknown"), // registered | unregistered | failed | unknown
  lastRegisteredAt: timestamp("last_registered_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("sip_integrations_org_idx").on(t.organizationId),
]);

export const insertSipIntegrationSchema = createInsertSchema(sipIntegrations).omit({ id: true, createdAt: true, updatedAt: true });
export type SipIntegration = typeof sipIntegrations.$inferSelect;
export type InsertSipIntegration = z.infer<typeof insertSipIntegrationSchema>;

// ── Per-Number Language Routing Rules ────────────────────────────────────────

export const languageRules = pgTable("language_rules", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").notNull().references(() => enterpriseNumbers.id, { onDelete: "cascade" }),
  callerLanguage: text("caller_language").notNull(),     // BCP-47: hi-IN, te-IN, ta-IN, en-US
  agentLanguage: text("agent_language").notNull(),       // what agent speaks
  autoTranslate: boolean("auto_translate").notNull().default(true),
  priority: integer("priority").notNull().default(0),
  routeToSkill: text("route_to_skill"),                  // agentSkills.skillName
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("language_rules_number_idx").on(t.enterpriseNumberId),
]);

export const insertLanguageRuleSchema = createInsertSchema(languageRules).omit({ id: true, createdAt: true });
export type LanguageRule = typeof languageRules.$inferSelect;
export type InsertLanguageRule = z.infer<typeof insertLanguageRuleSchema>;

// ── Per-Number AI Service Configurations ─────────────────────────────────────

export const aiConfigurations = pgTable("ai_configurations", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").notNull().references(() => enterpriseNumbers.id, { onDelete: "cascade" }),
  translationEnabled: boolean("translation_enabled").notNull().default(false),
  transcriptionEnabled: boolean("transcription_enabled").notNull().default(false),
  sentimentAnalysisEnabled: boolean("sentiment_analysis_enabled").notNull().default(false),
  agentAssistEnabled: boolean("agent_assist_enabled").notNull().default(false),
  qualityMonitoringEnabled: boolean("quality_monitoring_enabled").notNull().default(false),
  callSummaryEnabled: boolean("call_summary_enabled").notNull().default(false),
  piiRedactionEnabled: boolean("pii_redaction_enabled").notNull().default(false),
  defaultSrcLanguage: text("default_src_language").default("auto"),
  defaultTgtLanguage: text("default_tgt_language").default("en-US"),
  customPrompt: text("custom_prompt"),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("ai_configurations_number_idx").on(t.enterpriseNumberId),
]);

export const insertAiConfigurationSchema = createInsertSchema(aiConfigurations).omit({ id: true, updatedAt: true });
export type AiConfiguration = typeof aiConfigurations.$inferSelect;
export type InsertAiConfiguration = z.infer<typeof insertAiConfigurationSchema>;

// ── Integration Audit Logs ────────────────────────────────────────────────────

export const integrationAuditLogs = pgTable("integration_audit_logs", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").references(() => enterpriseNumbers.id, { onDelete: "set null" }),
  actorId: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),                      // number_registered, verification_sent, ai_enabled, sip_config_updated, etc.
  details: jsonb("details").default({}),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("integration_audit_logs_org_idx").on(t.organizationId),
  index("integration_audit_logs_number_idx").on(t.enterpriseNumberId),
]);

// ── Exotel Bidirectional Voice Streaming (middleware translation layer) ──────
// Client keeps their existing published number; they add one "Voicebot/Stream
// Applet" step in their own Exotel call flow that points at our WebSocket URL.
// No SIP trunk, no BSNL/carrier partnership, no number change on their side.

export const exotelStreamConfigs = pgTable("exotel_stream_configs", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").references(() => enterpriseNumbers.id, { onDelete: "set null" }),
  label: text("label").notNull(),
  accountSid: text("account_sid").notNull(),
  apiKey: text("api_key").notNull(),
  apiToken: text("api_token").notNull(),          // encrypted at rest
  subdomain: text("subdomain").notNull().default("api.exotel.com"),
  streamToken: text("stream_token").notNull(),    // random slug embedded in our wss:// URL, identifies this config on inbound connect
  defaultSrcLanguage: text("default_src_language").default("auto"),
  defaultTgtLanguage: text("default_tgt_language").default("en-US"),
  isActive: boolean("is_active").notNull().default(false),
  lastConnectedAt: timestamp("last_connected_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("exotel_stream_configs_org_idx").on(t.organizationId),
  index("exotel_stream_configs_token_idx").on(t.streamToken),
]);

export const insertExotelStreamConfigSchema = createInsertSchema(exotelStreamConfigs).omit({ id: true, createdAt: true, updatedAt: true, lastConnectedAt: true });
export type ExotelStreamConfig = typeof exotelStreamConfigs.$inferSelect;
export type InsertExotelStreamConfig = z.infer<typeof insertExotelStreamConfigSchema>;

// ── User Notifications ────────────────────────────────────────────────────────
// In-app + push notifications. FCM delivery is handled via registeredDevices.pushToken.

export const userNotifications = pgTable("user_notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // missed_call | incoming_call | payment_success | payment_failed | subscription_expiry | system | call_ended
  title: text("title").notNull(),
  body: text("body").notNull(),
  data: jsonb("data").default({}),          // Arbitrary payload (callId, orderId, etc.)
  isRead: boolean("is_read").notNull().default(false),
  readAt: timestamp("read_at"),
  deliveredViaPush: boolean("delivered_via_push").default(false),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("user_notifications_user_idx").on(t.userId),
  index("user_notifications_type_idx").on(t.type),
  index("user_notifications_read_idx").on(t.userId, t.isRead),
  index("user_notifications_created_idx").on(t.createdAt),
]);

export const insertUserNotificationSchema = createInsertSchema(userNotifications).omit({ id: true, createdAt: true, readAt: true });
export type UserNotification = typeof userNotifications.$inferSelect;
export type InsertUserNotification = z.infer<typeof insertUserNotificationSchema>;

// ═══════════════════════════════════════════════════════════════════════
// ENTERPRISE ORGANIZATION HIERARCHY — Departments, Branches, Teams
// ═══════════════════════════════════════════════════════════════════════

export const departments = pgTable("departments", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  headUserId: integer("head_user_id").references(() => users.id, { onDelete: "set null" }),
  parentDepartmentId: integer("parent_department_id"),
  costCenter: text("cost_center"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("departments_org_idx").on(t.organizationId),
  index("departments_head_idx").on(t.headUserId),
]);

export const insertDepartmentSchema = createInsertSchema(departments).omit({ id: true, createdAt: true, updatedAt: true });
export type Department = typeof departments.$inferSelect;
export type InsertDepartment = z.infer<typeof insertDepartmentSchema>;

export const branches = pgTable("branches", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  country: text("country").default("IN"),
  pincode: text("pincode"),
  phone: text("phone"),
  timezone: text("timezone").default("Asia/Kolkata"),
  isHeadquarters: boolean("is_headquarters").default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("branches_org_idx").on(t.organizationId),
]);

export const insertBranchSchema = createInsertSchema(branches).omit({ id: true, createdAt: true, updatedAt: true });
export type Branch = typeof branches.$inferSelect;
export type InsertBranch = z.infer<typeof insertBranchSchema>;

export const teams = pgTable("teams", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  departmentId: integer("department_id").references(() => departments.id, { onDelete: "set null" }),
  branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  description: text("description"),
  leadUserId: integer("lead_user_id").references(() => users.id, { onDelete: "set null" }),
  skills: jsonb("skills").default([]),
  maxQueueSize: integer("max_queue_size").default(50),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("teams_org_idx").on(t.organizationId),
  index("teams_dept_idx").on(t.departmentId),
]);

export const insertTeamSchema = createInsertSchema(teams).omit({ id: true, createdAt: true, updatedAt: true });
export type Team = typeof teams.$inferSelect;
export type InsertTeam = z.infer<typeof insertTeamSchema>;

export const teamMembers = pgTable("team_members", {
  id: serial("id").primaryKey(),
  teamId: integer("team_id").notNull().references(() => teams.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").default("member"),
  joinedAt: timestamp("joined_at").defaultNow(),
}, (t) => [
  uniqueIndex("team_members_unique_idx").on(t.teamId, t.userId),
  index("team_members_user_idx").on(t.userId),
]);

export const insertTeamMemberSchema = createInsertSchema(teamMembers).omit({ id: true, joinedAt: true });
export type TeamMember = typeof teamMembers.$inferSelect;
export type InsertTeamMember = z.infer<typeof insertTeamMemberSchema>;

// ═══════════════════════════════════════════════════════════════════════
// BUSINESS HOURS & HOLIDAY CALENDAR
// ═══════════════════════════════════════════════════════════════════════

export const businessHours = pgTable("business_hours", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  branchId: integer("branch_id").references(() => branches.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").references(() => enterpriseNumbers.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("Default"),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  // Day schedules stored as JSONB: { mon: { open: "09:00", close: "18:00", enabled: true }, ... }
  schedule: jsonb("schedule").notNull().default({
    mon: { open: "09:00", close: "18:00", enabled: true },
    tue: { open: "09:00", close: "18:00", enabled: true },
    wed: { open: "09:00", close: "18:00", enabled: true },
    thu: { open: "09:00", close: "18:00", enabled: true },
    fri: { open: "09:00", close: "18:00", enabled: true },
    sat: { open: "10:00", close: "14:00", enabled: false },
    sun: { open: "00:00", close: "00:00", enabled: false },
  }),
  afterHoursAction: text("after_hours_action").default("voicemail"), // voicemail | forward | ivr | busy
  afterHoursTarget: text("after_hours_target"),
  isDefault: boolean("is_default").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("business_hours_org_idx").on(t.organizationId),
  index("business_hours_branch_idx").on(t.branchId),
]);

export const insertBusinessHoursSchema = createInsertSchema(businessHours).omit({ id: true, createdAt: true, updatedAt: true });
export type BusinessHours = typeof businessHours.$inferSelect;
export type InsertBusinessHours = z.infer<typeof insertBusinessHoursSchema>;

export const holidayCalendar = pgTable("holiday_calendar", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  branchId: integer("branch_id").references(() => branches.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  date: text("date").notNull(), // YYYY-MM-DD
  recurring: boolean("recurring").default(false), // repeat annually
  afterHoursAction: text("after_hours_action").default("voicemail"),
  afterHoursTarget: text("after_hours_target"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("holiday_calendar_org_idx").on(t.organizationId),
  index("holiday_calendar_date_idx").on(t.date),
]);

export const insertHolidayCalendarSchema = createInsertSchema(holidayCalendar).omit({ id: true, createdAt: true });
export type HolidayCalendar = typeof holidayCalendar.$inferSelect;
export type InsertHolidayCalendar = z.infer<typeof insertHolidayCalendarSchema>;

// ═══════════════════════════════════════════════════════════════════════
// IVR MENUS — Interactive Voice Response Tree Builder
// ═══════════════════════════════════════════════════════════════════════

export const ivrMenus = pgTable("ivr_menus", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  enterpriseNumberId: integer("enterprise_number_id").references(() => enterpriseNumbers.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  description: text("description"),
  greetingText: text("greeting_text"),
  greetingAudioUrl: text("greeting_audio_url"),
  timeoutSeconds: integer("timeout_seconds").default(5),
  maxRetries: integer("max_retries").default(3),
  language: text("language").default("en-IN"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("ivr_menus_org_idx").on(t.organizationId),
]);

export const insertIvrMenuSchema = createInsertSchema(ivrMenus).omit({ id: true, createdAt: true, updatedAt: true });
export type IvrMenu = typeof ivrMenus.$inferSelect;
export type InsertIvrMenu = z.infer<typeof insertIvrMenuSchema>;

export const ivrOptions = pgTable("ivr_options", {
  id: serial("id").primaryKey(),
  menuId: integer("menu_id").notNull().references(() => ivrMenus.id, { onDelete: "cascade" }),
  digit: text("digit").notNull(), // 0-9, *, #
  label: text("label").notNull(),
  action: text("action").notNull(), // queue | team | agent | submenu | forward | voicemail | hangup | repeat
  actionTarget: text("action_target"), // queueId/teamId/userId/menuId/phoneNumber
  sayText: text("say_text"),
  displayOrder: integer("display_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("ivr_options_menu_idx").on(t.menuId),
  uniqueIndex("ivr_options_menu_digit_idx").on(t.menuId, t.digit),
]);

export const insertIvrOptionSchema = createInsertSchema(ivrOptions).omit({ id: true, createdAt: true });
export type IvrOption = typeof ivrOptions.$inferSelect;
export type InsertIvrOption = z.infer<typeof insertIvrOptionSchema>;

// ═══════════════════════════════════════════════════════════════════════
// CALL QUEUES (ACD) — Automatic Call Distribution
// ═══════════════════════════════════════════════════════════════════════

export const callQueues = pgTable("call_queues", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  teamId: integer("team_id").references(() => teams.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  description: text("description"),
  strategy: text("strategy").notNull().default("round_robin"), // round_robin | least_busy | priority | skills_based
  maxQueueSize: integer("max_queue_size").default(20),
  maxWaitSeconds: integer("max_wait_seconds").default(300),
  holdMusicUrl: text("hold_music_url"),
  announcePosition: boolean("announce_position").default(true),
  announceWaitTime: boolean("announce_wait_time").default(true),
  afterQueueAction: text("after_queue_action").default("voicemail"), // voicemail | forward | hangup
  afterQueueTarget: text("after_queue_target"),
  wrapUpSeconds: integer("wrap_up_seconds").default(30),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("call_queues_org_idx").on(t.organizationId),
  index("call_queues_team_idx").on(t.teamId),
]);

export const insertCallQueueSchema = createInsertSchema(callQueues).omit({ id: true, createdAt: true, updatedAt: true });
export type CallQueue = typeof callQueues.$inferSelect;
export type InsertCallQueue = z.infer<typeof insertCallQueueSchema>;

// Durable ledger of calls that entered a wait queue (the callQueues row above
// is just queue *configuration* — this table is the actual live/historical
// queue entries). Redis holds the live ordering (a sorted set keyed by
// enqueue time) for fast position/dequeue lookups; this table is the
// source of truth for reporting and for recovering queue state after a
// process restart, since Redis is a cache here, not the durable store.
export const QUEUED_CALL_STATUS = {
  WAITING: "waiting",
  ASSIGNED: "assigned",
  ABANDONED: "abandoned",
  TIMED_OUT: "timed_out",
} as const;

export const queuedCalls = pgTable("queued_calls", {
  id: serial("id").primaryKey(),
  queueId: integer("queue_id").notNull().references(() => callQueues.id, { onDelete: "cascade" }),
  callId: text("call_id").notNull(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  requiredSkills: jsonb("required_skills").notNull().default([]), // string[]
  status: text("status").notNull().default("waiting"),
  assignedAgentUserId: integer("assigned_agent_user_id").references(() => users.id),
  enqueuedAt: timestamp("enqueued_at").defaultNow(),
  dequeuedAt: timestamp("dequeued_at"),
  waitSeconds: integer("wait_seconds"), // populated once the entry leaves the waiting state
}, (t) => [
  index("queued_calls_queue_idx").on(t.queueId),
  index("queued_calls_status_idx").on(t.status),
  uniqueIndex("queued_calls_call_idx").on(t.callId),
]);

export const insertQueuedCallSchema = createInsertSchema(queuedCalls).omit({ id: true, enqueuedAt: true });
export type QueuedCall = typeof queuedCalls.$inferSelect;
export type InsertQueuedCall = z.infer<typeof insertQueuedCallSchema>;

// ═══════════════════════════════════════════════════════════════════════
// AGENT PRESENCE — Real-time agent status tracking
// ═══════════════════════════════════════════════════════════════════════

export const agentPresence = pgTable("agent_presence", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }).unique(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("offline"), // online | available | busy | away | break | dnd | offline
  statusMessage: text("status_message"),
  currentCallId: text("current_call_id"),
  queueId: integer("queue_id").references(() => callQueues.id, { onDelete: "set null" }),
  teamId: integer("team_id").references(() => teams.id, { onDelete: "set null" }),
  lastStatusChangeAt: timestamp("last_status_change_at").defaultNow(),
  lastHeartbeatAt: timestamp("last_heartbeat_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("agent_presence_org_idx").on(t.organizationId),
  index("agent_presence_status_idx").on(t.status),
  index("agent_presence_queue_idx").on(t.queueId),
]);

export const insertAgentPresenceSchema = createInsertSchema(agentPresence).omit({ id: true, updatedAt: true });
export type AgentPresence = typeof agentPresence.$inferSelect;
export type InsertAgentPresence = z.infer<typeof insertAgentPresenceSchema>;

// ═══════════════════════════════════════════════════════════════════════
// PBX INTEGRATIONS — Asterisk, FreePBX, CUCM, Avaya, Genesys, 3CX, Yeastar
// ═══════════════════════════════════════════════════════════════════════

export const pbxIntegrations = pgTable("pbx_integrations", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  pbxType: text("pbx_type").notNull(), // asterisk | freepbx | cucm | avaya | genesys | 3cx | yeastar | generic_sip
  host: text("host").notNull(),
  port: integer("port").default(5060),
  username: text("username"),
  password: text("password"),       // encrypted
  apiUrl: text("api_url"),          // REST API endpoint if supported
  apiKey: text("api_key"),          // encrypted
  transport: text("transport").default("udp"), // udp | tcp | tls | ws | wss
  region: text("region"),
  context: text("context").default("from-internal"), // Asterisk dialplan context
  sipTrunkId: text("sip_trunk_id"), // trunk identifier on the PBX side
  extensionRange: text("extension_range"), // e.g. "1000-1999"
  connectionStatus: text("connection_status").default("unknown"), // connected | disconnected | error | unknown
  lastCheckedAt: timestamp("last_checked_at"),
  isActive: boolean("is_active").notNull().default(true),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("pbx_integrations_org_idx").on(t.organizationId),
  index("pbx_integrations_type_idx").on(t.pbxType),
]);

export const insertPbxIntegrationSchema = createInsertSchema(pbxIntegrations).omit({ id: true, createdAt: true, updatedAt: true });
export type PbxIntegration = typeof pbxIntegrations.$inferSelect;
export type InsertPbxIntegration = z.infer<typeof insertPbxIntegrationSchema>;

// ═══════════════════════════════════════════════════════════════════════
// SUPERVISOR SESSIONS — Monitor, Whisper, Barge
// ═══════════════════════════════════════════════════════════════════════

export const supervisorSessions = pgTable("supervisor_sessions", {
  id: serial("id").primaryKey(),
  supervisorId: integer("supervisor_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  agentId: integer("agent_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  callId: text("call_id").notNull(),
  mode: text("mode").notNull().default("listen"), // listen | whisper | barge
  livekitRoomName: text("livekit_room_name"),
  startedAt: timestamp("started_at").defaultNow(),
  endedAt: timestamp("ended_at"),
  metadata: jsonb("metadata").default({}),
}, (t) => [
  index("supervisor_sessions_org_idx").on(t.organizationId),
  index("supervisor_sessions_call_idx").on(t.callId),
  index("supervisor_sessions_supervisor_idx").on(t.supervisorId),
]);

export const insertSupervisorSessionSchema = createInsertSchema(supervisorSessions).omit({ id: true, startedAt: true });
export type SupervisorSession = typeof supervisorSessions.$inferSelect;
export type InsertSupervisorSession = z.infer<typeof insertSupervisorSessionSchema>;

// ═══════════════════════════════════════════════════════════════════════
// ENTERPRISE COST CENTERS & BUDGETS
// ═══════════════════════════════════════════════════════════════════════

export const costCenters = pgTable("cost_centers", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  departmentId: integer("department_id").references(() => departments.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  code: text("code").notNull(),
  monthlyBudgetPaise: integer("monthly_budget_paise").default(0),
  currentMonthSpendPaise: integer("current_month_spend_paise").default(0),
  alertThresholdPercent: integer("alert_threshold_percent").default(80),
  alertEmailSent: boolean("alert_email_sent").default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("cost_centers_org_idx").on(t.organizationId),
  uniqueIndex("cost_centers_org_code_idx").on(t.organizationId, t.code),
]);

export const insertCostCenterSchema = createInsertSchema(costCenters).omit({ id: true, createdAt: true, updatedAt: true });
export type CostCenter = typeof costCenters.$inferSelect;
export type InsertCostCenter = z.infer<typeof insertCostCenterSchema>;

// ═══════════════════════════════════════════════════════════════════════
// OUTBOUND WEBHOOKS — per-org event subscriptions + delivery ledger
// ═══════════════════════════════════════════════════════════════════════

export const WEBHOOK_EVENT_TYPES = [
  "call.initiated",
  "call.connected",
  "call.ended",
  "call.failed",
  "translation.started",
  "translation.completed",
  "recording.ready",
  // Business messaging (delivered inside the NeuraTalk app).
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  "message.received",
  // Like WhatsApp's message_template_status_update / _quality_update, account_update and user_preferences webhooks.
  "template.status_update",
  "template.quality_update",
  "account.update",
  "customer.preferences",
  "message.played",
  // WhatsApp call_permission_reply: allowed (7 days / always), not allowed, or removed after 4 missed calls.
  "call_permission.reply",
  // WhatsApp Groups API webhooks: created/deleted (with the invite link), joined/left/removed/join requests,
  // subject/description/photo changed, suspended by NeuraTalk / cleared.
  "group.lifecycle_update",
  "group.participants_update",
  "group.settings_update",
  "group.status_update",
] as const;

export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  // HMAC-SHA256 signing secret for this endpoint — generated server-side on
  // creation, shown to the org admin once, never returned by GET (same
  // pattern as an API key). Verification helper ships in each SDK's
  // webhooks.ts, mirroring how inbound MSG91/Razorpay webhooks are verified.
  secret: text("secret").notNull(),
  subscribedEvents: jsonb("subscribed_events").notNull().default([]), // string[] of WEBHOOK_EVENT_TYPES
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("webhook_endpoints_org_idx").on(t.organizationId),
]);

export const insertWebhookEndpointSchema = createInsertSchema(webhookEndpoints).omit({ id: true, createdAt: true, updatedAt: true });
export type WebhookEndpoint = typeof webhookEndpoints.$inferSelect;
export type InsertWebhookEndpoint = z.infer<typeof insertWebhookEndpointSchema>;

export const WEBHOOK_DELIVERY_STATUS = {
  PENDING: "pending",
  DELIVERED: "delivered",
  FAILED: "failed",
  EXHAUSTED: "exhausted", // all retries used, giving up
} as const;

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: serial("id").primaryKey(),
  webhookEndpointId: integer("webhook_endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastAttemptAt: timestamp("last_attempt_at"),
  nextRetryAt: timestamp("next_retry_at"),
  lastResponseCode: integer("last_response_code"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").defaultNow(),
  deliveredAt: timestamp("delivered_at"),
}, (t) => [
  index("webhook_deliveries_endpoint_idx").on(t.webhookEndpointId),
  index("webhook_deliveries_status_idx").on(t.status),
  index("webhook_deliveries_next_retry_idx").on(t.nextRetryAt),
]);

export const insertWebhookDeliverySchema = createInsertSchema(webhookDeliveries).omit({ id: true, createdAt: true });
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type InsertWebhookDelivery = z.infer<typeof insertWebhookDeliverySchema>;

// ═══════════════════════════════════════════════════════════════════════
// CALL RECORDINGS — LiveKit Egress-backed audio recording
// ═══════════════════════════════════════════════════════════════════════

export const RECORDING_STATUS = {
  STARTING: "starting",
  ACTIVE: "active",
  COMPLETE: "complete",
  FAILED: "failed",
} as const;

export const callRecordings = pgTable("call_recordings", {
  id: serial("id").primaryKey(),
  callId: text("call_id").notNull(), // smart-call id (e.g. "call_<uuid>")
  organizationId: integer("organization_id").references(() => organizations.id, { onDelete: "set null" }),
  // LiveKit Egress's own tracking id — needed to correlate the async
  // egress-ended webhook back to this row.
  egressId: text("egress_id"),
  status: text("status").notNull().default("starting"),
  storagePath: text("storage_path"), // encrypted object-storage path, same convention as voiceSamples.objectPath
  durationSeconds: integer("duration_seconds"),
  requestedBy: integer("requested_by").references(() => users.id),
  failureReason: text("failure_reason"),
  startedAt: timestamp("started_at").defaultNow(),
  completedAt: timestamp("completed_at"),
}, (t) => [
  index("call_recordings_call_idx").on(t.callId),
  index("call_recordings_org_idx").on(t.organizationId),
  uniqueIndex("call_recordings_egress_idx").on(t.egressId),
]);

export const insertCallRecordingSchema = createInsertSchema(callRecordings).omit({ id: true, startedAt: true });
export type CallRecording = typeof callRecordings.$inferSelect;
export type InsertCallRecording = z.infer<typeof insertCallRecordingSchema>;

// ═══════════════════════════════════════════════════════════════════════
// FRAUD / TOLL-FRAUD DETECTION — call-attempt ledger for velocity checks
// ═══════════════════════════════════════════════════════════════════════

export const FRAUD_FLAG_REASON = {
  VELOCITY: "velocity",           // too many call attempts in a short window
  PREMIUM_DESTINATION: "premium_destination", // dialing a known premium-rate prefix
  NEW_DESTINATION_SPIKE: "new_destination_spike", // sudden burst of distinct new numbers
} as const;

export const fraudFlags = pgTable("fraud_flags", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  calleeNumber: text("callee_number"),
  detail: jsonb("detail").default({}),
  actionTaken: text("action_taken").notNull().default("blocked"), // blocked | flagged_only
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("fraud_flags_org_idx").on(t.organizationId),
  index("fraud_flags_user_idx").on(t.userId),
  index("fraud_flags_created_idx").on(t.createdAt),
]);

export const insertFraudFlagSchema = createInsertSchema(fraudFlags).omit({ id: true, createdAt: true });
export type FraudFlag = typeof fraudFlags.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// CANONICAL MESSAGING FOUNDATION (Phase 0, 2026-08-23)
//
// See docs/neura-ecosystem/24_CANONICAL_MESSAGING_FOUNDATION.md for the
// full design. Purely additive -- does NOT touch the existing AI chat
// (conversations/messages), personal chat (personalChatThreads/
// personalChatMessages), or group chat (groupChats/groupChatMessages)
// systems. Table names use a messaging_ SQL prefix to avoid colliding
// with the existing conversations/messages tables (AI chat) while the
// logical entity names (Conversation, Message, ...) stay as approved.
// ═══════════════════════════════════════════════════════════════════════

export const MESSAGING_CONVERSATION_TYPE = {
  AI: "ai",
  DIRECT: "direct",
  GROUP: "group",
  BUSINESS: "business",
} as const;
export type MessagingConversationType = typeof MESSAGING_CONVERSATION_TYPE[keyof typeof MESSAGING_CONVERSATION_TYPE];

export const MESSAGING_PARTICIPANT_TYPE = {
  USER: "user",
  AI_AGENT: "ai_agent",
  BUSINESS: "business",
  CUSTOMER: "customer",
  SYSTEM: "system",
} as const;
export type MessagingParticipantType = typeof MESSAGING_PARTICIPANT_TYPE[keyof typeof MESSAGING_PARTICIPANT_TYPE];

export const MESSAGE_CATEGORY = {
  AUTHENTICATION: "authentication",
  UTILITY: "utility",
  MARKETING: "marketing",
  CONVERSATIONAL: "conversational",
  SYSTEM: "system",
  AI: "ai",
} as const;
export type MessageCategory = typeof MESSAGE_CATEGORY[keyof typeof MESSAGE_CATEGORY];

export const MESSAGE_TYPE = {
  TEXT: "text",
  IMAGE: "image",
  VIDEO: "video",
  DOCUMENT: "document",
  TEMPLATE: "template",
  VOICE: "voice",
  SYSTEM: "system",
} as const;
export type MessagingMessageType = typeof MESSAGE_TYPE[keyof typeof MESSAGE_TYPE];

export const MESSAGE_DELIVERY_STATUS = {
  QUEUED: "queued",
  SENT: "sent",
  DELIVERED: "delivered",
  READ: "read",
  // A voice message the customer played (WhatsApp's blue microphone).
  PLAYED: "played",
  FAILED: "failed",
} as const;
export type MessageDeliveryStatus = typeof MESSAGE_DELIVERY_STATUS[keyof typeof MESSAGE_DELIVERY_STATUS];

export const MESSAGE_EVENT_TYPE = {
  MESSAGE_CREATED: "message.created",
  MESSAGE_SENT: "message.sent",
  MESSAGE_DELIVERED: "message.delivered",
  MESSAGE_READ: "message.read",
  MESSAGE_FAILED: "message.failed",
  MESSAGE_DELETED: "message.deleted",
  CONVERSATION_CREATED: "conversation.created",
} as const;
export type MessagingEventType = typeof MESSAGE_EVENT_TYPE[keyof typeof MESSAGE_EVENT_TYPE];

export const BUSINESS_CONVERSATION_STATUS = {
  OPEN: "open",
  ASSIGNED: "assigned",
  CLOSED: "closed",
} as const;

export const messagingConversations = pgTable("messaging_conversations", {
  id: serial("id").primaryKey(),
  type: text("type").notNull(),
  organizationId: integer("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  metadata: jsonb("metadata").default({}),
  isArchived: boolean("is_archived").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("messaging_conversations_org_idx").on(t.organizationId),
]);

export const businessConversations = pgTable("business_conversations", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => messagingConversations.id, { onDelete: "cascade" }).unique(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").references(() => customers.id), // Phase 4: wired to the real `customers` table below (Drizzle's `.references()` is a lazy closure, so a table defined later in this file is a valid target) -- see doc 29 section 3
  status: text("status").notNull().default(BUSINESS_CONVERSATION_STATUS.OPEN),
  assignedToUserId: integer("assigned_to_user_id").references(() => users.id),
  // WhatsApp-Business-style chat labels ("New order", "Paid", ...), set by the team.
  labels: jsonb("labels").$type<string[]>().default([]),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("business_conversations_business_idx").on(t.businessId),
  index("business_conversations_customer_idx").on(t.customerId),
  // Closes the (businessId, customerId) TOCTOU race in
  // findOrCreateCustomerConversation (server/modules/messaging/service.ts):
  // concurrent messages/campaign sends to the same customer could otherwise
  // create two conversations for the same customer+business pair.
  uniqueIndex("business_conversations_business_customer_idx").on(t.businessId, t.customerId).where(sql`customer_id IS NOT NULL`),
]);

export const messagingParticipants = pgTable("messaging_participants", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => messagingConversations.id, { onDelete: "cascade" }),
  participantType: text("participant_type").notNull(),
  participantId: integer("participant_id").notNull(), // polymorphic -- see doc 24 section 13; validated at the application layer, not the DB
  role: text("role"),
  joinedAt: timestamp("joined_at").defaultNow(),
  leftAt: timestamp("left_at"),
}, (t) => [
  index("messaging_participants_conversation_idx").on(t.conversationId),
  index("messaging_participants_type_id_idx").on(t.participantType, t.participantId),
  // Closes the (conversationId, participantType, participantId) TOCTOU
  // race in ensureUserParticipant (server/modules/messaging/service.ts):
  // concurrent first-replies by the same agent/user could otherwise
  // duplicate participant rows for the same conversation.
  uniqueIndex("messaging_participants_conv_type_id_idx").on(t.conversationId, t.participantType, t.participantId),
]);

export const messagingMessages = pgTable("messaging_messages", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => messagingConversations.id, { onDelete: "cascade" }),
  senderParticipantId: integer("sender_participant_id").notNull().references(() => messagingParticipants.id),
  messageType: text("message_type").notNull().default(MESSAGE_TYPE.TEXT),
  category: text("category").notNull().default(MESSAGE_CATEGORY.CONVERSATIONAL),
  content: text("content").notNull(),
  templateId: integer("template_id"), // forward reference -- no FK yet, `templates` table doesn't exist until Phase 2
  replyToMessageId: integer("reply_to_message_id"),
  // Structured parts of a message: { location: {latitude, longitude, name, address} },
  // { buttons: [...] }, { buttonReply: {...} }. Added at startup (server/index.ts).
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  editedAt: timestamp("edited_at"),
  deletedAt: timestamp("deleted_at"), // soft delete -- never hard-delete a message
}, (t) => [
  index("messaging_messages_conversation_created_idx").on(t.conversationId, t.createdAt),
  index("messaging_messages_category_idx").on(t.category),
]);

export const messagingDeliveries = pgTable("messaging_deliveries", {
  id: serial("id").primaryKey(),
  messageId: integer("message_id").notNull().references(() => messagingMessages.id, { onDelete: "cascade" }),
  participantId: integer("participant_id").notNull().references(() => messagingParticipants.id),
  status: text("status").notNull().default(MESSAGE_DELIVERY_STATUS.QUEUED),
  statusAt: timestamp("status_at").defaultNow(),
  failureReason: text("failure_reason"),
  providerRef: text("provider_ref"),
}, (t) => [
  index("messaging_deliveries_message_idx").on(t.messageId),
  index("messaging_deliveries_participant_status_idx").on(t.participantId, t.status),
]);

export const messagingAttachments = pgTable("messaging_attachments", {
  id: serial("id").primaryKey(),
  messageId: integer("message_id").notNull().references(() => messagingMessages.id, { onDelete: "cascade" }),
  attachmentType: text("attachment_type").notNull(),
  url: text("url").notNull(),
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  durationSeconds: integer("duration_seconds"),
}, (t) => [
  index("messaging_attachments_message_idx").on(t.messageId),
]);

/** A business's product/service catalog shown to customers in its chat. */
export const businessCatalogItems = pgTable("business_catalog_items", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  pricePaise: integer("price_paise"), // null = "price on request"
  // Like WhatsApp's catalog: a sale price (shown with the price struck through), an item code and a link.
  salePricePaise: integer("sale_price_paise"),
  itemCode: text("item_code"),
  link: text("link"),
  imageUrl: text("image_url"), // public object path (same rule as the business logo)
  // Section of the catalog ("Sarees", "Kurtas"); null = no section. Added at startup.
  collection: text("collection"),
  isAvailable: boolean("is_available").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("business_catalog_items_business_idx").on(t.businessId, t.sortOrder),
]);

// === STATUS (24-hour updates) ===
// Text or photo shown for 24 hours to the people you chat with. Text is
// translated into each viewer's language (cached in `translations`).
// Tables are also created at startup (server/index.ts, additive).
export const statusPosts = pgTable("status_posts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Set when a business posts it (userId is then the team member who posted).
  businessId: integer("business_id"),
  kind: text("kind").notNull(), // "text" | "photo" | "video"
  textContent: text("text_content"),
  mediaUrl: text("media_url"),
  background: text("background"), // hex colour for text statuses
  originalLanguage: text("original_language"),
  translations: jsonb("translations").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
}, (t) => [
  index("status_posts_user_expires_idx").on(t.userId, t.expiresAt),
]);

export const statusViews = pgTable("status_views", {
  id: serial("id").primaryKey(),
  statusId: integer("status_id").notNull().references(() => statusPosts.id, { onDelete: "cascade" }),
  viewerId: integer("viewer_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  viewedAt: timestamp("viewed_at").defaultNow(),
}, (t) => [
  uniqueIndex("status_views_status_viewer_idx").on(t.statusId, t.viewerId),
]);

export const messagingTranslations = pgTable("messaging_translations", {
  id: serial("id").primaryKey(),
  messageId: integer("message_id").notNull().references(() => messagingMessages.id, { onDelete: "cascade" }),
  language: text("language").notNull(),
  translatedContent: text("translated_content").notNull(),
  translatedAt: timestamp("translated_at").defaultNow(),
}, (t) => [
  index("messaging_translations_message_idx").on(t.messageId),
]);

export const messagingReadStates = pgTable("messaging_read_states", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => messagingConversations.id, { onDelete: "cascade" }),
  participantId: integer("participant_id").notNull().references(() => messagingParticipants.id),
  lastReadMessageId: integer("last_read_message_id").references(() => messagingMessages.id),
  lastReadAt: timestamp("last_read_at"),
}, (t) => [
  uniqueIndex("messaging_read_states_conv_participant_idx").on(t.conversationId, t.participantId),
]);

export const messagingReactions = pgTable("messaging_reactions", {
  id: serial("id").primaryKey(),
  messageId: integer("message_id").notNull().references(() => messagingMessages.id, { onDelete: "cascade" }),
  participantId: integer("participant_id").notNull().references(() => messagingParticipants.id),
  reaction: text("reaction").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  uniqueIndex("messaging_reactions_message_participant_idx").on(t.messageId, t.participantId),
]);

export const messagingEvents = pgTable("messaging_events", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").references(() => messagingConversations.id, { onDelete: "cascade" }),
  messageId: integer("message_id").references(() => messagingMessages.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").default({}),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("messaging_events_conversation_created_idx").on(t.conversationId, t.createdAt),
  index("messaging_events_message_idx").on(t.messageId),
]);

export const insertBusinessConversationSchema = createInsertSchema(businessConversations).omit({ id: true, createdAt: true });
export const insertMessagingMessageSchema = createInsertSchema(messagingMessages).omit({ id: true, createdAt: true, editedAt: true, deletedAt: true });

export type MessagingConversation = typeof messagingConversations.$inferSelect;
export type BusinessConversation = typeof businessConversations.$inferSelect;
export type MessagingParticipant = typeof messagingParticipants.$inferSelect;
export type MessagingMessage = typeof messagingMessages.$inferSelect;
export type MessagingDelivery = typeof messagingDeliveries.$inferSelect;
export type MessagingAttachment = typeof messagingAttachments.$inferSelect;
export type MessagingTranslation = typeof messagingTranslations.$inferSelect;
export type MessagingReadState = typeof messagingReadStates.$inferSelect;
export type MessagingReaction = typeof messagingReactions.$inferSelect;
export type MessagingEvent = typeof messagingEvents.$inferSelect;
export type InsertFraudFlag = z.infer<typeof insertFraudFlagSchema>;

// ═══════════════════════════════════════════════════════════════════════
// BUSINESS MESSAGE TEMPLATE ENGINE (Phase 2, 2026-08-24)
//
// See docs/neura-ecosystem/27_BUSINESS_TEMPLATE_ENGINE_IMPLEMENTATION.md.
// Purely additive -- does not touch canonical messaging (Phase 0), the
// organizations/business-profile columns (Phase 1), or any existing chat
// system. `category` reuses MESSAGE_CATEGORY (Phase 0) as-is -- no parallel
// category enum. No sender-identity fields exist on these tables at all,
// per doc 25: templates are owned by the business, actual message sender
// is resolved later by whichever send operation (Campaign/OTP/Utility,
// none built yet) eventually uses an approved version.
// ═══════════════════════════════════════════════════════════════════════

export const TEMPLATE_VERSION_STATUS = {
  DRAFT: "draft",
  SUBMITTED: "submitted",
  APPROVED: "approved",
  REJECTED: "rejected",
  ARCHIVED: "archived",
} as const;
export type TemplateVersionStatus = typeof TEMPLATE_VERSION_STATUS[keyof typeof TEMPLATE_VERSION_STATUS];

export const TEMPLATE_VARIABLE_TYPE = {
  TEXT: "text",
  NUMBER: "number",
  DATE: "date",
} as const;
export type TemplateVariableType = typeof TEMPLATE_VARIABLE_TYPE[keyof typeof TEMPLATE_VARIABLE_TYPE];

export interface TemplateVariableDeclaration {
  name: string; // must match /^[a-zA-Z_][a-zA-Z0-9_]*$/
  type: TemplateVariableType;
  required: boolean;
}

export const templates = pgTable("templates", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(), // stable identifier within the business, e.g. "appointment_confirmation"
  category: text("category").notNull(), // MESSAGE_CATEGORY value -- server-governed, never arbitrary client strings
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  // Deleted by the business: no longer sendable, frees a template slot (templates/limits.ts).
  deletedAt: timestamp("deleted_at"),
  deletedBy: integer("deleted_by"),
}, (t) => [
  uniqueIndex("templates_business_name_idx").on(t.businessId, t.name),
  index("templates_business_idx").on(t.businessId),
]);

export const templateVersions = pgTable("template_versions", {
  id: serial("id").primaryKey(),
  templateId: integer("template_id").notNull().references(() => templates.id, { onDelete: "cascade" }),
  language: text("language").notNull().default("en"),
  versionNumber: integer("version_number").notNull(),
  status: text("status").notNull().default(TEMPLATE_VERSION_STATUS.DRAFT),
  title: text("title"), // optional short label/subject, e.g. push-notification title
  content: text("content").notNull(), // body with {{variable}} placeholders
  variables: jsonb("variables").default([]), // TemplateVariableDeclaration[]
  mediaType: text("media_type"), // forward-reference only, per doc 24's precedent (messagingMessages.templateId) --
  mediaUrl: text("media_url"),   // no upload/delivery flow implemented in Phase 2
  metadata: jsonb("metadata").default({}),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  submittedBy: integer("submitted_by").references(() => users.id),
  submittedAt: timestamp("submitted_at"),
  decidedBy: integer("decided_by").references(() => users.id), // the approver/rejecter
  decidedAt: timestamp("decided_at"),
  rejectionReason: text("rejection_reason"),
  archivedBy: integer("archived_by").references(() => users.id),
  archivedAt: timestamp("archived_at"),
}, (t) => [
  uniqueIndex("template_versions_template_lang_version_idx").on(t.templateId, t.language, t.versionNumber),
  index("template_versions_template_lang_idx").on(t.templateId, t.language),
  index("template_versions_status_idx").on(t.status),
]);

export type Template = typeof templates.$inferSelect;
export type TemplateVersion = typeof templateVersions.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// GENERIC APPROVAL CENTER (Phase 3, 2026-08-24)
//
// See docs/neura-ecosystem/28_GENERIC_APPROVAL_CENTER_IMPLEMENTATION.md.
// One table only -- "smallest model that fits," per the approved scope.
// No ApprovalPolicy/ApprovalStep/ApprovalActor tables: policy is a small,
// typed, code-level registry (server/modules/approvals/policy.ts) keyed by
// resourceType, since exactly one domain (templates) registers a policy in
// this phase and a DB-backed policy table would be pure speculation for
// domains that don't exist yet (refunds/white-label/etc, explicitly out of
// scope). Multi-step approval is NOT implemented -- single decision per
// request, matching what Template approval actually needs; the resourceType
// registry itself is what makes future domains (and, if one of them truly
// needs multi-step, a second table added additively then) possible without
// rewriting this core.
// ═══════════════════════════════════════════════════════════════════════

export const APPROVAL_REQUEST_STATUS = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
} as const;
export type ApprovalRequestStatus = typeof APPROVAL_REQUEST_STATUS[keyof typeof APPROVAL_REQUEST_STATUS];

export const approvalRequests = pgTable("approval_requests", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  resourceType: text("resource_type").notNull(), // registry key, e.g. "template_version" -- server-governed, see policy.ts
  resourceId: integer("resource_id").notNull(), // polymorphic, same documented tradeoff as messagingParticipants.participantId (Phase 0)
  requestedBy: integer("requested_by").notNull().references(() => users.id),
  status: text("status").notNull().default(APPROVAL_REQUEST_STATUS.PENDING),
  decidedBy: integer("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at"),
  reason: text("reason"), // rejection reason / decision comment
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("approval_requests_business_idx").on(t.businessId),
  index("approval_requests_resource_idx").on(t.resourceType, t.resourceId),
  index("approval_requests_status_idx").on(t.status),
  // Defense-in-depth against a duplicate PENDING request for the same
  // resource (structurally already prevented by the Template domain's own
  // DRAFT->SUBMITTED guard, since a version can't be re-submitted while
  // already SUBMITTED -- this index is a second, DB-level guarantee).
  uniqueIndex("approval_requests_one_pending_per_resource_idx")
    .on(t.resourceType, t.resourceId)
    .where(sql`status = 'pending'`),
]);

export type ApprovalRequest = typeof approvalRequests.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// BUSINESS CUSTOMERS + AUDIENCES (Phase 4, 2026-08-24)
//
// See docs/neura-ecosystem/29_BUSINESS_CUSTOMERS_AUDIENCES_IMPLEMENTATION.md.
// This is a recipient FOUNDATION for future Campaigns/OTP/Utility/Marketing,
// not a CRM. Deliberately separates three distinct concepts that are easy to
// conflate: GLOBAL NEURA IDENTITY (`users`, a login), BUSINESS CUSTOMER
// RELATIONSHIP (`customers`, this business's record of a contact -- who may
// or may not ever be a `users` row, via the nullable `linkedUserId`), and
// COMMUNICATION ELIGIBILITY (`customerConsents`, per-channel, absence of a
// row means "not eligible," never inferred from the customer merely
// existing). No campaign/sending logic here at all.
// ═══════════════════════════════════════════════════════════════════════

export const CUSTOMER_STATUS = {
  ACTIVE: "active",
  BLOCKED: "blocked", // business-initiated block -- NOT a consent/marketing-eligibility signal, see CUSTOMER_CONSENT_CHANNEL
  ARCHIVED: "archived",
} as const;
export type CustomerStatus = typeof CUSTOMER_STATUS[keyof typeof CUSTOMER_STATUS];

export const CUSTOMER_SOURCE = {
  MANUAL: "manual",
  IMPORT: "import",
} as const;
export type CustomerSource = typeof CUSTOMER_SOURCE[keyof typeof CUSTOMER_SOURCE];

export const customers = pgTable("customers", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  linkedUserId: integer("linked_user_id").references(() => users.id), // optional -- set only when this contact is also a NEURA user; never mutates the users row itself
  name: text("name"),
  phone: text("phone"), // as entered
  normalizedPhone: text("normalized_phone"), // E.164 via shared/phone.ts -- dedup key
  email: text("email"), // as entered
  normalizedEmail: text("normalized_email"), // lowercased/trimmed via shared/email.ts -- dedup key
  externalRef: text("external_ref"), // business's own customer/CRM reference id
  notes: text("notes"),
  status: text("status").notNull().default(CUSTOMER_STATUS.ACTIVE),
  source: text("source").notNull().default(CUSTOMER_SOURCE.MANUAL),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  archivedBy: integer("archived_by").references(() => users.id),
  archivedAt: timestamp("archived_at"),
  // The person blocked this business in their NeuraTalk app: nothing the
  // business sends reaches them until they unblock it.
  blockedByCustomerAt: timestamp("blocked_by_customer_at"),
}, (t) => [
  index("customers_business_idx").on(t.businessId),
  index("customers_business_status_idx").on(t.businessId, t.status),
  index("customers_business_name_idx").on(t.businessId, t.name),
  // Deduplication -- P0 per doc 29 section 4: same business + same normalized
  // phone/email/externalRef is a deterministic conflict, never a silent
  // merge. Two DIFFERENT businesses may share the same customer phone/email
  // freely (index is scoped by businessId, not global).
  uniqueIndex("customers_business_phone_idx").on(t.businessId, t.normalizedPhone).where(sql`normalized_phone IS NOT NULL AND normalized_phone != ''`),
  uniqueIndex("customers_business_email_idx").on(t.businessId, t.normalizedEmail).where(sql`normalized_email IS NOT NULL AND normalized_email != ''`),
  uniqueIndex("customers_business_external_ref_idx").on(t.businessId, t.externalRef).where(sql`external_ref IS NOT NULL AND external_ref != ''`),
  // Closes the (businessId, linkedUserId) TOCTOU race in
  // findOrCreateCustomerByLinkedUser (server/modules/customers/service.ts):
  // two concurrent first-messages from the same NEURA user to the same
  // business could otherwise both pass the SELECT and both INSERT.
  uniqueIndex("customers_business_linked_user_idx").on(t.businessId, t.linkedUserId).where(sql`linked_user_id IS NOT NULL`),
]);
export type Customer = typeof customers.$inferSelect;

// --- Communication eligibility (NOT a full Marketing Consent Engine) ---
// Absence of a row for a (customer, channel) pair means "not eligible" --
// eligibility is never derived from the customer record merely existing.
// AUTHENTICATION (OTP) is intentionally still listed as a channel here even
// though most jurisdictions treat OTP as consent-exempt -- keeping it in the
// same model now means a future jurisdiction-specific rule is a policy
// change, not a schema change.

export const CUSTOMER_CONSENT_CHANNEL = {
  MARKETING: "marketing",
  UTILITY: "utility",
  AUTHENTICATION: "authentication",
} as const;
export type CustomerConsentChannel = typeof CUSTOMER_CONSENT_CHANNEL[keyof typeof CUSTOMER_CONSENT_CHANNEL];

export const CUSTOMER_CONSENT_STATUS = {
  GRANTED: "granted",
  REVOKED: "revoked",
} as const;
export type CustomerConsentStatus = typeof CUSTOMER_CONSENT_STATUS[keyof typeof CUSTOMER_CONSENT_STATUS];

export const customerConsents = pgTable("customer_consents", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(), // CUSTOMER_CONSENT_CHANNEL
  status: text("status").notNull(), // CUSTOMER_CONSENT_STATUS
  source: text("source"), // free text, e.g. "customer_reply_stop", "business_admin", "import"
  updatedBy: integer("updated_by").references(() => users.id), // null when set by an automated/inbound event, not yet implemented in Phase 4
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("customer_consents_business_idx").on(t.businessId),
  uniqueIndex("customer_consents_customer_channel_idx").on(t.customerId, t.channel),
]);
export type CustomerConsent = typeof customerConsents.$inferSelect;

// --- Audiences ---

export const AUDIENCE_TYPE = {
  STATIC: "static",
  // DYNAMIC is a deliberate, documented extension point -- NOT implemented
  // in Phase 4 (no rules/query engine). Creating an audience with this type
  // is rejected at the service layer rather than silently treated as
  // static. See doc 29 section 9.
  DYNAMIC: "dynamic",
} as const;
export type AudienceType = typeof AUDIENCE_TYPE[keyof typeof AUDIENCE_TYPE];

export const AUDIENCE_STATUS = {
  ACTIVE: "active",
  ARCHIVED: "archived",
} as const;
export type AudienceStatus = typeof AUDIENCE_STATUS[keyof typeof AUDIENCE_STATUS];

export const audiences = pgTable("audiences", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  type: text("type").notNull().default(AUDIENCE_TYPE.STATIC),
  status: text("status").notNull().default(AUDIENCE_STATUS.ACTIVE),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  archivedBy: integer("archived_by").references(() => users.id),
  archivedAt: timestamp("archived_at"),
}, (t) => [
  index("audiences_business_idx").on(t.businessId),
  uniqueIndex("audiences_business_name_idx").on(t.businessId, t.name),
]);
export type Audience = typeof audiences.$inferSelect;

// Explicit membership relationship -- deliberately NOT a JSON array of
// customer ids on `audiences` (brief's explicit instruction), so membership
// has its own uniqueness constraint, its own audit trail, and query
// patterns (count members, list a customer's audiences) stay indexed
// lookups instead of JSON scans.
export const audienceMembers = pgTable("audience_members", {
  id: serial("id").primaryKey(),
  audienceId: integer("audience_id").notNull().references(() => audiences.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  addedBy: integer("added_by").notNull().references(() => users.id),
  addedAt: timestamp("added_at").defaultNow(),
}, (t) => [
  index("audience_members_audience_idx").on(t.audienceId),
  index("audience_members_customer_idx").on(t.customerId),
  uniqueIndex("audience_members_pair_idx").on(t.audienceId, t.customerId),
]);
export type AudienceMember = typeof audienceMembers.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// BUSINESS CAMPAIGN ENGINE (Phase 5, 2026-08-24)
//
// See docs/neura-ecosystem/30_CAMPAIGN_ENGINE_IMPLEMENTATION.md.
// A campaign is an ORCHESTRATION object, not a message: it fixes WHO (an
// immutable recipient snapshot in `campaignRecipients`, resolved from an
// audience at schedule/execute time, never live-re-queried mid-run), WHAT
// (a specific, already-APPROVED `templateVersions.id` -- never "latest"),
// WHEN (explicit scheduling), and UNDER WHICH AUTHORITY (the generic
// Approval Center, reused from Phase 3 -- see campaigns/approval-policy.ts
// -- not a duplicate approval table). Execution itself is internal-only in
// this phase: no external channel adapter exists, no SMS/email/WhatsApp
// provider is called. See doc 30 section 21 for the external-channel
// extension point this was deliberately designed to leave open.
// ═══════════════════════════════════════════════════════════════════════

export const CAMPAIGN_STATUS = {
  DRAFT: "draft",
  SCHEDULED: "scheduled",
  RUNNING: "running",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  FAILED: "failed",
} as const;
export type CampaignStatus = typeof CAMPAIGN_STATUS[keyof typeof CAMPAIGN_STATUS];

// Campaigns only ever use these two MESSAGE_CATEGORY values -- validated at
// the service layer (MESSAGE_CATEGORY itself is not narrowed here, since
// CONVERSATIONAL/AI/SYSTEM/AUTHENTICATION messages are never campaign-
// initiated; AUTHENTICATION explicitly stays out of the campaign engine
// per doc 30 section 2, it belongs to a future dedicated OTP path).
export const CAMPAIGN_ALLOWED_CATEGORIES = [MESSAGE_CATEGORY.MARKETING, MESSAGE_CATEGORY.UTILITY] as const;

export const CAMPAIGN_RECIPIENT_STATUS = {
  PENDING: "pending",
  SENT: "sent",
  SKIPPED: "skipped",
  FAILED: "failed",
} as const;
export type CampaignRecipientStatus = typeof CAMPAIGN_RECIPIENT_STATUS[keyof typeof CAMPAIGN_RECIPIENT_STATUS];

// Governed vocabulary for why a targeted recipient did NOT receive a
// message -- stored as text (same convention as template rejection
// reasons), not a DB enum, but the values are fixed and code-checked, not
// arbitrary free text from anywhere in the request path.
export const CAMPAIGN_SKIP_REASON = {
  CUSTOMER_ARCHIVED: "customer_archived",
  CUSTOMER_BLOCKED: "customer_blocked",
  CONSENT_MISSING: "consent_missing",
  TEMPLATE_NOT_APPROVED: "template_not_approved",
  INSUFFICIENT_CREDIT: "insufficient_credit",
  BILLING_NOT_CONFIGURED: "billing_not_configured",
  RENDER_FAILED: "render_failed",
  SYSTEM_ERROR: "system_error",
  // The customer has no linked NeuraTalk account, so the in-app message
  // could not reach anyone; skipped before billing so it is never charged.
  CUSTOMER_NOT_ON_NEURATALK: "customer_not_on_neuratalk",
  // Phase 8 (doc 34 section 3) -- marketing-only frequency/throughput gates.
  // Never set for UTILITY campaigns (frequency capping is a marketing-
  // specific anti-spam control, not applied to operational messaging).
  CUSTOMER_FREQUENCY_CAP_EXCEEDED: "customer_frequency_cap_exceeded",
  BUSINESS_THROUGHPUT_CAP_EXCEEDED: "business_throughput_cap_exceeded",
  // Account health: the business reached its daily limit of customers it
  // may start messaging (server/modules/messaging/account-health.ts).
  MESSAGING_LIMIT_REACHED: "messaging_limit_reached",
  // NeuraTalk restricted this business's campaigns (messaging/policy.ts).
  BUSINESS_RESTRICTED: "business_restricted",
  // The template was paused or turned off for low quality (messaging/template-quality.ts).
  TEMPLATE_PAUSED: "template_paused",
} as const;
export type CampaignSkipReason = typeof CAMPAIGN_SKIP_REASON[keyof typeof CAMPAIGN_SKIP_REASON];

export const campaigns = pgTable("campaigns", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  category: text("category").notNull(), // one of CAMPAIGN_ALLOWED_CATEGORIES
  status: text("status").notNull().default(CAMPAIGN_STATUS.DRAFT),
  templateVersionId: integer("template_version_id").references(() => templateVersions.id), // must be APPROVED at schedule/execute time, re-checked live, never cached
  audienceId: integer("audience_id").references(() => audiences.id),
  createdBy: integer("created_by").notNull().references(() => users.id),
  approvedBy: integer("approved_by").references(() => users.id), // set only by campaigns/approval-policy.ts's onApproved callback -- the Approval Center is the source of truth, this is a denormalized fast-read of that fact, not a second approval mechanism
  approvedAt: timestamp("approved_at"),
  scheduledAt: timestamp("scheduled_at"),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  cancelledAt: timestamp("cancelled_at"),
  cancelledBy: integer("cancelled_by").references(() => users.id),
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("campaigns_business_idx").on(t.businessId),
  index("campaigns_business_status_idx").on(t.businessId, t.status),
]);
export type Campaign = typeof campaigns.$inferSelect;

// Immutable execution snapshot -- established once (at the DRAFT->SCHEDULED
// or DRAFT->RUNNING transition, whichever happens first) from live audience
// membership resolved SERVER-SIDE (never client-supplied customer ids), then
// frozen. This table is also the deterministic per-recipient execution
// identity that makes execution idempotent: the unique (campaignId,
// customerId) index means a retry/duplicate execute call can never target
// the same customer twice, and each row's own PENDING->SENT transition is
// itself an atomic compare-and-swap (see campaigns/service.ts), so a
// concurrent double-execute can't double-send either.
export const campaignRecipients = pgTable("campaign_recipients", {
  id: serial("id").primaryKey(),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  status: text("status").notNull().default(CAMPAIGN_RECIPIENT_STATUS.PENDING),
  skipReason: text("skip_reason"), // CAMPAIGN_SKIP_REASON, set only when status=SKIPPED
  messageId: integer("message_id").references(() => messagingMessages.id), // set once status=SENT
  chargedPaise: integer("charged_paise"), // actual amount debited for this send, null until charged
  processedAt: timestamp("processed_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("campaign_recipients_campaign_status_idx").on(t.campaignId, t.status),
  index("campaign_recipients_customer_idx").on(t.customerId),
  uniqueIndex("campaign_recipients_campaign_customer_idx").on(t.campaignId, t.customerId),
]);
export type CampaignRecipient = typeof campaignRecipients.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// BUSINESS OTP / AUTHENTICATION MESSAGING (Phase 6, 2026-08-24)
//
// See docs/neura-ecosystem/31_BUSINESS_OTP_AUTHENTICATION_IMPLEMENTATION.md.
// Deliberately NOT built on the platform's own login-OTP table
// (`otpChallenges`, above) -- that table has no businessId/customerId
// scoping and a delete-on-new-request model incompatible with multi-
// tenant use. This is a parallel, tenant-scoped OTP primitive for a
// BUSINESS to challenge/verify ITS OWN customer, following the same
// crypto-secure-generation + hashed-storage pattern as the existing
// implementation (server/otp-auth.ts), never copying its table.
//
// Three-layer model, matching the approved architecture's diagram
// (OTP -> Authentication Message -> Delivery Job/Intent -> future Channel
// Adapter): `businessOtpChallenges` is the security object (hash,
// attempts, expiry -- NEVER a plaintext code, NEVER rendered content);
// `messagingMessages` (reused from Phase 0, category=AUTHENTICATION) is
// the customer-facing conversational record, with its content REDACTED
// (the {{code}} placeholder is never substituted with the real code in
// anything that gets persisted); `businessOtpDeliveries` is the OTP-
// specific delivery-intent record (channel/destination/status), separate
// from `messagingDeliveries` because that table has no channel/
// destination concept and OTP delivery isn't a conversational participant
// delivery. No external provider is called anywhere in this phase.
// ═══════════════════════════════════════════════════════════════════════

export const OTP_PURPOSE = {
  LOGIN: "login",
  VERIFY_PHONE: "verify_phone",
  VERIFY_EMAIL: "verify_email",
  TRANSACTION: "transaction",
  ACCOUNT_ACTION: "account_action",
} as const;
export type OtpPurpose = typeof OTP_PURPOSE[keyof typeof OTP_PURPOSE];

// Deliberately a SEPARATE const from the platform's own OTP_CHANNEL (login
// OTP, values "email"/"mobile") -- that one is a fixed 2-value vocabulary
// tied to the platform's own delivery choices; this one uses "sms" (via
// the existing msg91-service.ts) rather than the vaguer "mobile", and is
// scoped to business-initiated customer challenges, never mixed with the
// platform's own login flow.
export const BUSINESS_OTP_CHANNEL = {
  SMS: "sms",
  EMAIL: "email",
  // Delivered inside the customer's NeuraTalk app (business chat + push).
  IN_APP: "in_app",
} as const;
export type BusinessOtpChannel = typeof BUSINESS_OTP_CHANNEL[keyof typeof BUSINESS_OTP_CHANNEL];

export const OTP_CHALLENGE_STATUS = {
  PENDING: "pending",
  VERIFIED: "verified",
  EXPIRED: "expired",
  FAILED: "failed", // exceeded max attempts
  SUPERSEDED: "superseded", // replaced by a resend
} as const;
export type OtpChallengeStatus = typeof OTP_CHALLENGE_STATUS[keyof typeof OTP_CHALLENGE_STATUS];

export const businessOtpChallenges = pgTable("business_otp_challenges", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  destination: text("destination").notNull(), // snapshotted phone/email actually used -- resolved server-side from the customer record, never client-supplied
  channel: text("channel").notNull(), // BUSINESS_OTP_CHANNEL
  purpose: text("purpose").notNull(), // OTP_PURPOSE -- server-validated, never an arbitrary client string
  codeHash: text("code_hash").notNull(), // SHA-256 -- the raw code is NEVER stored, NEVER logged, NEVER returned
  status: text("status").notNull().default(OTP_CHALLENGE_STATUS.PENDING),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3), // same default as the existing platform OTP (server/otp-auth.ts)
  resendCount: integer("resend_count").notNull().default(0), // carried forward across a supersede chain, capped at MAX_RESENDS in service.ts
  templateVersionId: integer("template_version_id").references(() => templateVersions.id), // optional business-branded content; must be an APPROVED, category=AUTHENTICATION version
  messageId: integer("message_id").references(() => messagingMessages.id), // set once the (redacted) conversational record is created
  // IN_APP only: the code, AES-256-GCM encrypted (server/tenant-secrets.ts),
  // so the customer's own app can show it while it is still usable. Cleared
  // the moment the challenge is verified, fails, is superseded or expires.
  deliveryCiphertext: text("delivery_ciphertext"),
  supersedesChallengeId: integer("supersedes_challenge_id"), // self-referential, set on a resend -- no .references() to avoid a circular table definition; validated at the application layer only
  metadata: jsonb("metadata").default({}),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  verifiedAt: timestamp("verified_at"),
  failedAt: timestamp("failed_at"),
  supersededAt: timestamp("superseded_at"),
}, (t) => [
  index("business_otp_challenges_business_idx").on(t.businessId),
  index("business_otp_challenges_customer_idx").on(t.customerId),
  index("business_otp_challenges_expires_idx").on(t.expiresAt),
  // Idempotency P0 (doc 31 section 21): at most one live (PENDING) challenge
  // per (business, customer, purpose) -- a duplicate/double-click create
  // request gets a deterministic 409, never a silently-created second live
  // challenge. Resending explicitly supersedes the prior row instead of
  // just inserting a second PENDING one.
  uniqueIndex("business_otp_challenges_one_pending_idx")
    .on(t.businessId, t.customerId, t.purpose)
    .where(sql`status = 'pending'`),
]);
export type BusinessOtpChallenge = typeof businessOtpChallenges.$inferSelect;

export const businessOtpDeliveries = pgTable("business_otp_deliveries", {
  id: serial("id").primaryKey(),
  challengeId: integer("challenge_id").notNull().references(() => businessOtpChallenges.id, { onDelete: "cascade" }).unique(),
  channel: text("channel").notNull(), // BUSINESS_OTP_CHANNEL
  destination: text("destination").notNull(), // snapshotted, same value as the challenge's -- duplicated deliberately so this table alone is enough to answer "where would this have gone" without joining back
  status: text("status").notNull().default(MESSAGE_DELIVERY_STATUS.QUEUED), // reuses the existing MESSAGE_DELIVERY_STATUS vocabulary rather than inventing a parallel one; only QUEUED/FAILED are ever set in this phase (no real provider to progress it to SENT/DELIVERED)
  providerRef: text("provider_ref"), // forward-reference only, unused until a real channel adapter exists (doc 31 section 25)
  failureReason: text("failure_reason"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("business_otp_deliveries_challenge_idx").on(t.challengeId),
]);
export type BusinessOtpDelivery = typeof businessOtpDeliveries.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// BUSINESS UTILITY MESSAGING (Phase 7, 2026-08-24)
//
// See docs/neura-ecosystem/32_BUSINESS_UTILITY_MESSAGING_IMPLEMENTATION.md.
// Utility = legitimate operational/service communication triggered by a
// REAL business event (booking, order, payment, service/account event) --
// never a marketing broadcast, never an auth code. The pre-implementation
// audit (doc 32 section 1) found NO existing booking/order/payment event
// in this codebase that already resolves an end-customer (a Phase 4
// `customers` row) -- call-lifecycle events exist and are real, but
// resolve only an organizationId, not a specific customer, without new
// phone-matching logic this phase deliberately does not build (documented
// extension point, not a fabricated integration). `businessUtilityEvents`
// is therefore built as the RECEIVING abstraction a real future event
// producer calls into (an internal server-side function, `triggerUtility
// Message`, never a public HTTP trigger route -- see section 4), not as a
// demonstration wired to an invented producer.
//
// This table doubles as BOTH the idempotency ledger (unique on
// businessId+eventType+eventReference) AND the audit/reporting substrate
// -- there is no separate "utility policy" table, since the policy IS the
// template's own category+approval state, already governed by Phase 2/3.
// ═══════════════════════════════════════════════════════════════════════

export const UTILITY_EVENT_TYPE = {
  BOOKING_CONFIRMATION: "booking_confirmation",
  BOOKING_UPDATE: "booking_update",
  ORDER_STATUS_UPDATE: "order_status_update",
  PAYMENT_RECEIPT: "payment_receipt",
  SERVICE_REMINDER: "service_reminder",
  APPOINTMENT_REMINDER: "appointment_reminder",
  ACCOUNT_NOTIFICATION: "account_notification",
  DELIVERY_STATUS_UPDATE: "delivery_status_update",
} as const;
export type UtilityEventType = typeof UTILITY_EVENT_TYPE[keyof typeof UTILITY_EVENT_TYPE];

// Deliberately only 2 terminal states -- triggerUtilityMessage resolves
// synchronously within one transaction (no long-running worker, no
// PROCESSING window to persist), so "do not create unnecessary workflow
// states" (doc 32 section 16) rules out a PENDING/PROCESSING value. The
// row is inserted with status=FAILED as its safe provisional default (the
// insert itself is what atomically claims the idempotency key -- see
// section 11) and is only ever promoted to CREATED after the canonical
// message is actually, successfully created in the same transaction --
// meaning a crash mid-processing is correctly indistinguishable from a
// real failure from the outside, never silently reported as success.
export const UTILITY_MESSAGE_STATUS = {
  CREATED: "created",
  FAILED: "failed",
} as const;
export type UtilityMessageStatus = typeof UTILITY_MESSAGE_STATUS[keyof typeof UTILITY_MESSAGE_STATUS];

// Governed vocabulary for why a triggered event did NOT produce a
// message -- same convention as CAMPAIGN_SKIP_REASON.
export const UTILITY_FAILURE_REASON = {
  CUSTOMER_BLOCKED: "customer_blocked",
  CUSTOMER_ARCHIVED: "customer_archived",
  TEMPLATE_NOT_APPROVED: "template_not_approved",
  TEMPLATE_NOT_UTILITY_CATEGORY: "template_not_utility_category",
  UNSUPPORTED_VARIABLE: "unsupported_variable",
  RENDER_FAILED: "render_failed",
  INSUFFICIENT_CREDIT: "insufficient_credit",
  BILLING_NOT_CONFIGURED: "billing_not_configured",
  SYSTEM_ERROR: "system_error",
  // No linked NeuraTalk account, so the in-app message could not reach
  // anyone; failed before billing so it is never charged.
  CUSTOMER_NOT_ON_NEURATALK: "customer_not_on_neuratalk",
} as const;
export type UtilityFailureReason = typeof UTILITY_FAILURE_REASON[keyof typeof UTILITY_FAILURE_REASON];

export const businessUtilityEvents = pgTable("business_utility_events", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(), // UTILITY_EVENT_TYPE -- server-governed, never a free-form client string
  eventReference: text("event_reference").notNull(), // the calling system's own deterministic reference (e.g. a booking/order id) -- part of the idempotency key, opaque to this table
  templateVersionId: integer("template_version_id").notNull().references(() => templateVersions.id), // required -- unlike OTP, utility content is too varied by event type for a single built-in default
  status: text("status").notNull().default(UTILITY_MESSAGE_STATUS.FAILED),
  failureReason: text("failure_reason"), // UTILITY_FAILURE_REASON, set only when status=FAILED
  messageId: integer("message_id").references(() => messagingMessages.id), // set once status=CREATED
  chargedPaise: integer("charged_paise"),
  createdBy: integer("created_by").references(() => users.id), // nullable -- most triggers are system/internal-service-initiated, not a human action
  createdAt: timestamp("created_at").defaultNow(),
  processedAt: timestamp("processed_at"),
}, (t) => [
  index("business_utility_events_business_idx").on(t.businessId),
  index("business_utility_events_customer_idx").on(t.customerId),
  index("business_utility_events_business_status_idx").on(t.businessId, t.status),
  // Idempotency P0 (doc 32 section 11): the SAME (business, eventType,
  // eventReference) can never produce two messages, proven under genuine
  // concurrent triggering -- a duplicate/replayed event returns the
  // EXISTING row (wasDuplicate: true), never a second insert.
  uniqueIndex("business_utility_events_idempotency_idx").on(t.businessId, t.eventType, t.eventReference),
]);
export type BusinessUtilityEvent = typeof businessUtilityEvents.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════
// MARKETING FREQUENCY / THROUGHPUT CAPS (Phase 8 hardening, 2026-08-24)
//
// See docs/neura-ecosystem/34_PHASE8_MARKETING_HARDENING_IMPLEMENTATION.md
// section 3. Two small, additive, windowed counters -- NOT a general
// rate-limiter reimplementation (server/rate-limit.ts's Redis-backed
// `rateLimit()` factory already exists for IP/route-level limiting and is
// reused unchanged elsewhere). These specifically need DURABLE, ATOMIC,
// per-(business,customer) and per-business counting that survives past a
// single process/Redis-eviction and is provable under genuine DB-level
// concurrency (the brief's explicit "do not claim concurrency safety from
// application-level checks alone" instruction) -- a Redis INCR would work
// operationally but a DB row gives the same atomic-CAS guarantee this
// entire codebase already relies on everywhere else (billing, campaign
// recipients, OTP challenges, utility events), so the SAME idiom is
// reused here rather than introducing a second concurrency primitive.
//
// windowStart is a truncated timestamp (caller-computed, e.g. start of
// UTC day) -- the window GRANULARITY and the cap VALUES are both
// explicitly CONFIGURABLE / PRODUCT DECISION defaults, not a legal
// requirement (doc 34 section 3).
// ═══════════════════════════════════════════════════════════════════════

export const customerMarketingFrequency = pgTable("customer_marketing_frequency", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  windowStart: timestamp("window_start").notNull(),
  sentCount: integer("sent_count").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  uniqueIndex("customer_marketing_frequency_window_idx").on(t.businessId, t.customerId, t.windowStart),
]);
export type CustomerMarketingFrequency = typeof customerMarketingFrequency.$inferSelect;

export const businessMarketingThroughput = pgTable("business_marketing_throughput", {
  id: serial("id").primaryKey(),
  businessId: integer("business_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  windowStart: timestamp("window_start").notNull(),
  sentCount: integer("sent_count").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  uniqueIndex("business_marketing_throughput_window_idx").on(t.businessId, t.windowStart),
]);
export type BusinessMarketingThroughput = typeof businessMarketingThroughput.$inferSelect;
