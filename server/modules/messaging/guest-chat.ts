/**
 * Chat with a business from a browser, without installing NeuraTalk.
 *
 * Someone opens a business's link (/b/<slug>) or QR code, types a name and
 * chats right there. Behind it is a limited "guest" account:
 * - role "guest", username guest_<businessId>_<random>, no phone or email;
 * - it can reach only THIS business's chat endpoints (see guestMayUse, which
 *   loadUser applies to every request), nothing else: no calls, personal
 *   chats, AI minutes, search or profile;
 * - the business sees it as a customer named as typed, marked "web chat";
 * - marketing (offers) can't be sent to it: there is no phone and no consent.
 */
import type { Express, Request, Response } from "express";
import { randomBytes } from "crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import { users, customers, CUSTOMER_STATUS, CUSTOMER_SOURCE } from "@shared/schema";
import { createSession } from "../../role-middleware";
import { rateLimit } from "../../rate-limit";
import { logger } from "../../observability";
import { getPublicBusinessProfile } from "./business-directory";

export const GUEST_ROLE = "guest";
const GUEST_USERNAME = /^guest_(\d+)_[a-f0-9]{12}$/;

/** The one business a guest account belongs to (from its username), else null. */
export function guestBusinessId(username: string | null | undefined): number | null {
  const m = GUEST_USERNAME.exec(username ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * What a guest may call: only its own business's chat, the stream ticket for
 * that chat's live updates, and logout. Everything else behaves as signed out.
 */
export function guestMayUse(method: string, path: string, businessId: number | null): boolean {
  if (!businessId) return false;
  if (path === "/api/auth/logout" && method === "POST") return true;
  if (path === "/api/realtime/stream-ticket" && method === "POST") return true;
  const m = /^\/api\/messaging\/business\/(\d+)(\/messages|\/stream|\/read|\/preferences)?$/.exec(path);
  return !!m && Number(m[1]) === businessId;
}

const startSchema = z.object({
  slug: z.string().trim().toLowerCase().min(1).max(80),
  // Cleaned and cut to 40 letters below (cleanName); a pasted longer text is not refused.
  name: z.string().trim().min(2, "Type your name (2 letters or more).").max(200, "Use a shorter name."),
  language: z.string().trim().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/).max(10).optional(),
});

// Per browser address: a few new chats an hour is plenty for a real person.
const startLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 8,
  keyFn: (req) => `guest-start:${req.ip ?? "unknown"}`,
  message: "Too many new chats from this connection. Try again in an hour, or install NeuraTalk.",
});

const profileLimiter = rateLimit({ windowMs: 60_000, max: 60, keyFn: (req) => `guest-profile:${req.ip ?? "unknown"}` });

/** Letters, numbers, spaces and simple punctuation only: no links or markup in a name shown to the business. */
function cleanName(raw: string): string {
  return raw.replace(/<[^>]*>/g, " ").replace(/https?:\/\/\S+/gi, "").replace(/[<>{}[\]\\`$]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
}

export function registerGuestChatRoutes(app: Express): void {
  // Public card for the link page: what anyone opening the link may see.
  app.get("/api/messaging/public/business-link/:slug", profileLimiter, async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? "").toLowerCase().slice(0, 80);
    try {
      const business = await getPublicBusinessProfile(slug);
      if (!business) return res.status(404).json({ success: false, error: "This business link isn't active." });
      return res.json({ success: true, business });
    } catch (error) {
      logger.error("GuestChat", "public profile failed", error as Error);
      return res.status(500).json({ success: false, error: "Couldn't open this business." });
    }
  });

  app.post("/api/messaging/guest/start", startLimiter, async (req: Request, res: Response) => {
    const parsed = startSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message ?? "Check your name." });
    const name = cleanName(parsed.data.name);
    if (name.length < 2) return res.status(400).json({ success: false, error: "Type your name (2 letters or more)." });
    try {
      const business = await getPublicBusinessProfile(parsed.data.slug);
      if (!business) return res.status(404).json({ success: false, error: "This business link isn't active." });

      const [guest] = await db.insert(users).values({
        username: `guest_${business.id}_${randomBytes(6).toString("hex")}`,
        displayName: name,
        role: GUEST_ROLE,
        preferredLanguage: parsed.data.language?.split("-")[0] ?? "en",
        pushNotificationsEnabled: false,
        consentTerms: true,
        consentTimestamp: new Date(),
      }).returning({ id: users.id, displayName: users.displayName, preferredLanguage: users.preferredLanguage });

      // The business sees the name typed here, marked as a web chat.
      await db.insert(customers).values({
        businessId: business.id,
        linkedUserId: guest.id,
        name,
        status: CUSTOMER_STATUS.ACTIVE,
        source: CUSTOMER_SOURCE.WEB_CHAT,
        createdBy: guest.id,
      }).onConflictDoNothing();

      const token = await createSession(guest.id, req.headers["user-agent"], req.ip);
      logger.info("GuestChat", `web chat started for business ${business.id} (guest ${guest.id})`);
      return res.status(201).json({ success: true, token, businessId: business.id, guest });
    } catch (error) {
      logger.error("GuestChat", "start failed", error as Error);
      return res.status(500).json({ success: false, error: "Couldn't start the chat. Try again." });
    }
  });
}

/** True when this customer record is a browser (guest) chat: offers can't go to it. */
export async function isGuestCustomer(customerId: number): Promise<boolean> {
  const [row] = await db.select({ role: users.role }).from(customers)
    .innerJoin(users, eq(users.id, customers.linkedUserId))
    .where(and(eq(customers.id, customerId)));
  return row?.role === GUEST_ROLE;
}
