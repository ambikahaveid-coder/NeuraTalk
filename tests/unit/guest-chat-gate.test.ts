import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/db", () => ({ db: {} }));
vi.mock("../../server/role-middleware", () => ({ createSession: vi.fn() }));
vi.mock("../../server/rate-limit", () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../../server/modules/messaging/business-directory", () => ({ getPublicBusinessProfile: vi.fn() }));

import { guestBusinessId, guestMayUse } from "../../server/modules/messaging/guest-chat";

describe("browser (guest) chat accounts", () => {
  it("know their one business from the username", () => {
    expect(guestBusinessId("guest_12_0123456789ab")).toBe(12);
    expect(guestBusinessId("guest_12_xyz")).toBeNull();
    expect(guestBusinessId("ravi")).toBeNull();
    expect(guestBusinessId(null)).toBeNull();
  });

  it("may use only their own business chat", () => {
    expect(guestMayUse("GET", "/api/messaging/business/12", 12)).toBe(true);
    expect(guestMayUse("GET", "/api/messaging/business/12/messages", 12)).toBe(true);
    expect(guestMayUse("POST", "/api/messaging/business/12/messages", 12)).toBe(true);
    expect(guestMayUse("GET", "/api/messaging/business/12/stream", 12)).toBe(true);
    expect(guestMayUse("POST", "/api/messaging/business/12/read", 12)).toBe(true);
    expect(guestMayUse("POST", "/api/realtime/stream-ticket", 12)).toBe(true);
    expect(guestMayUse("POST", "/api/auth/logout", 12)).toBe(true);
  });

  it("are signed out everywhere else", () => {
    expect(guestMayUse("GET", "/api/messaging/business/13/messages", 12)).toBe(false);
    expect(guestMayUse("GET", "/api/messaging/business/12/call-target", 12)).toBe(false);
    expect(guestMayUse("POST", "/api/messaging/business/12/call-permission", 12)).toBe(false);
    expect(guestMayUse("GET", "/api/messaging/business-threads", 12)).toBe(false);
    expect(guestMayUse("GET", "/api/personal-chats", 12)).toBe(false);
    expect(guestMayUse("POST", "/api/calls/initiate", 12)).toBe(false);
    expect(guestMayUse("GET", "/api/users/search", 12)).toBe(false);
    expect(guestMayUse("POST", "/api/ai/chat", 12)).toBe(false);
    expect(guestMayUse("GET", "/api/auth/logout", 12)).toBe(false);
    expect(guestMayUse("GET", "/api/messaging/business/12", null)).toBe(false);
  });
});
