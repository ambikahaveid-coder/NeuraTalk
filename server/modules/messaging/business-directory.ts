/**
 * NeuraTalk's own business directory and chat settings (WhatsApp-Business
 * style, entirely inside NeuraTalk):
 *  - customers find a business by name, by its link /b/<slug>, or its QR code
 *  - a consumer-safe public profile (no internal email/phone/legal data)
 *  - per-business chat settings: listed in search, greeting, away message
 *    with opening hours, quick replies
 * Settings live in organizations.settings[BUSINESS_MESSAGING_SETTINGS_KEY].
 */
import { profileExtrasOf } from "../business-profile/service";
import { z } from "zod";
import { and, asc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "../../db";
import { organizations } from "@shared/schema";

export const BUSINESS_MESSAGING_SETTINGS_KEY = "businessMessaging";

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const EMOJI = new RegExp("\\p{Extended_Pictographic}", "u");

export const businessMessagingSettingsSchema = z.object({
  listed: z.boolean().default(true),
  greeting: z.object({ enabled: z.boolean().default(false), text: z.string().trim().max(1000).default("") }).default({}),
  away: z.object({
    enabled: z.boolean().default(false),
    text: z.string().trim().max(1000).default(""),
    /** Opening hours per weekday (0 = Sunday); a missing day = closed all day. */
    hours: z.record(z.string().regex(/^[0-6]$/), z.object({ open: timeSchema, close: timeSchema })).default({}),
    timezone: z.string().max(64).default("Asia/Kolkata"),
  }).default({}),
  quickReplies: z.array(z.object({ shortcut: z.string().trim().min(1).max(30), text: z.string().trim().min(1).max(2000) })).max(50).default([]),
  /**
   * Like WhatsApp's conversational components: ice breakers (up to 4 tappable
   * questions shown when a customer first opens the chat, 80 characters, no
   * emoji) and commands (up to 30, shown when the customer types "/":
   * name up to 32 characters, hint up to 256). A tap or command is sent as the
   * customer's own text, so keyword bots can answer it.
   */
  iceBreakers: z.array(z.string().trim().min(1).max(80).refine((t) => !EMOJI.test(t), "Ice breakers can't contain emoji")).max(4, "Up to 4 ice breakers").default([]),
  commands: z.array(z.object({
    command: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{1,32}$/, "Command names: a-z, 0-9 and _ (up to 32)"),
    hint: z.string().trim().min(1).max(256).refine((t) => !EMOJI.test(t), "Command hints can't contain emoji"),
  })).max(30, "Up to 30 commands").default([])
    .refine((list) => new Set(list.map((c) => c.command)).size === list.length, "Each command needs a different name"),
  /**
   * WhatsApp's callback_permission_status: when on, a customer who calls the
   * business gives it temporary (7-day) permission to call them back.
   */
  callbackPermission: z.boolean().default(false),
});
export type BusinessMessagingSettings = z.infer<typeof businessMessagingSettingsSchema>;

export function readMessagingSettings(settings: unknown): BusinessMessagingSettings {
  const raw = (settings as Record<string, unknown> | null)?.[BUSINESS_MESSAGING_SETTINGS_KEY];
  const parsed = businessMessagingSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : businessMessagingSettingsSchema.parse({});
}

export async function getMessagingSettings(businessId: number): Promise<BusinessMessagingSettings | null> {
  const [org] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, businessId));
  return org ? readMessagingSettings(org.settings) : null;
}

export async function updateMessagingSettings(businessId: number, input: unknown): Promise<BusinessMessagingSettings> {
  const next = businessMessagingSettingsSchema.parse(input);
  const [org] = await db.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, businessId));
  if (!org) throw new Error("Business not found");
  const settings = { ...((org.settings as Record<string, unknown>) ?? {}), [BUSINESS_MESSAGING_SETTINGS_KEY]: next };
  await db.update(organizations).set({ settings }).where(eq(organizations.id, businessId));
  return next;
}

/** Is the business inside its opening hours right now? (no hours set = always open) */
export function isWithinOpeningHours(settings: BusinessMessagingSettings, now = new Date()): boolean {
  const hours = settings.away.hours;
  if (Object.keys(hours).length === 0) return true;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: settings.away.timezone || "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(now);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((p) => p.type === "weekday")?.value ?? "");
  const hhmm = `${parts.find((p) => p.type === "hour")?.value ?? "00"}:${parts.find((p) => p.type === "minute")?.value ?? "00"}`.replace(/^24/, "00");
  const today = hours[String(weekday)];
  if (!today) return false;
  return today.open <= today.close ? hhmm >= today.open && hhmm < today.close : hhmm >= today.open || hhmm < today.close;
}

export interface PublicBusinessProfile {
  id: number;
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  category: string | null;
  city: string | null;
  /** Street address + city, for the business info page. */
  address: string | null;
  website: string | null;
  /** Like WhatsApp's profile: a short "About" line, up to two websites, the contact email. */
  about: string | null;
  websites: string[];
  email: string | null;
  /** Blue tick: a NeuraTalk admin checked this business (not just signed up). */
  verified: boolean;
  openNow: boolean;
  hours: BusinessMessagingSettings["away"]["hours"];
  iceBreakers: string[];
  commands: Array<{ command: string; hint: string }>;
}

const publicColumns = {
  id: organizations.id,
  name: organizations.name,
  slug: organizations.slug,
  logoUrl: organizations.logoUrl,
  description: organizations.description,
  industry: organizations.industry,
  addressCity: organizations.addressCity,
  addressState: organizations.addressState,
  address: organizations.address,
  website: organizations.website,
  email: organizations.email,
  verifiedAt: organizations.verifiedAt,
  status: organizations.status,
  isActive: organizations.isActive,
  settings: organizations.settings,
};

type PublicRow = { [K in keyof typeof publicColumns]: unknown } & {
  id: number; name: string; slug: string; logoUrl: string | null; description: string | null; industry: string | null;
  addressCity: string | null; addressState: string | null; address: string | null; website: string | null; email: string | null;
  verifiedAt: Date | null; status: string | null; isActive: boolean | null;
};

function toPublic(row: PublicRow): PublicBusinessProfile {
  const settings = readMessagingSettings(row.settings);
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    logoUrl: row.logoUrl,
    description: row.description,
    category: row.industry,
    city: [row.addressCity, row.addressState].filter(Boolean).join(", ") || null,
    address: [row.address, row.addressCity, row.addressState].filter(Boolean).join(", ") || null,
    website: row.website,
    about: profileExtrasOf(row.settings).about ?? null,
    websites: [row.website, profileExtrasOf(row.settings).website2].filter((w): w is string => Boolean(w && String(w).trim())),
    email: row.email,
    verified: Boolean(row.verifiedAt) && row.status === "approved",
    openNow: isWithinOpeningHours(settings),
    hours: settings.away.hours,
    iceBreakers: settings.iceBreakers,
    commands: settings.commands,
  };
}

const operational = () => and(eq(organizations.status, "approved"), eq(organizations.isActive, true));

/** Customer search: approved, active, listed businesses. */
export async function searchBusinesses(query: string, limit = 20): Promise<PublicBusinessProfile[]> {
  const q = query.trim();
  const rows = await db.select(publicColumns).from(organizations)
    .where(and(
      operational(),
      sql`coalesce((${organizations.settings} -> ${BUSINESS_MESSAGING_SETTINGS_KEY} ->> 'listed')::boolean, true)`,
      q ? or(ilike(organizations.name, `%${q}%`), ilike(organizations.industry, `%${q}%`), ilike(organizations.addressCity, `%${q}%`)) : undefined,
    ))
    .orderBy(asc(organizations.name))
    .limit(Math.min(Math.max(limit, 1), 50));
  return (rows as PublicRow[]).map(toPublic);
}

/** Profile for the chat header / link page. Unlisted businesses are still reachable by id or link. */
export async function getPublicBusinessProfile(idOrSlug: number | string): Promise<PublicBusinessProfile | null> {
  const where = typeof idOrSlug === "number" ? eq(organizations.id, idOrSlug) : eq(organizations.slug, idOrSlug);
  const [row] = await db.select(publicColumns).from(organizations).where(and(where, operational()));
  return row ? toPublic(row as PublicRow) : null;
}
