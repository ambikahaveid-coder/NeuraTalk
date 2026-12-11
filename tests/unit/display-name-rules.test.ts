import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/db", () => ({ db: {} }));
vi.mock("../../server/firebase-admin", () => ({ sendPushNotification: vi.fn() }));
vi.mock("../../server/role-middleware", () => ({ requireAuth: vi.fn(), requireCompanyAccess: vi.fn(), requireRole: vi.fn(), requireSuperAdmin: vi.fn() }));

import { displayNameProblem } from "../../server/modules/business-profile/name-review";
import { templateLimitOverride, TemplateLimitError, TEMPLATE_LIMIT_UNVERIFIED, TEMPLATE_LIMIT_VERIFIED } from "../../server/modules/templates/limits";

describe("business display name rules (WhatsApp display name guidelines)", () => {
  it.each([
    "Lakshmi Sarees",
    "Sri Lakshmi Sarees & Co.",
    "ABC Traders",
    "శ్రీ లక్ష్మి చీరలు",
    "श्री गणेश स्वीट्स",
    "Ravi's Kitchen (Guntur)",
    "24/7 Medicals Guntur",
  ])("allows %s", (name) => {
    expect(displayNameProblem(name)).toBeNull();
  });

  it.each([
    ["AB", /at least 3/],
    ["x".repeat(81), /up to 80/],
    ["Lakshmi 🎉", /emoji/],
    ["lakshmi.com", /website/],
    ["www lakshmi", null],
    ["https://lakshmi", /website/],
    ["WhatsApp Sarees", /app names/],
    ["Neura Talk Store", /app names/],
    ["Lakshmi!!", /letters, numbers/],
    ["Lakshmi -- Sarees", /repeat/],
    ["12345", /needs letters/],
    ["LAKSHMI SAREES", /CAPITALS/],
    ["Shop", /kind of business/],
    ["Online Shop", /kind of business/],
  ])("refuses %s", (name, why) => {
    const problem = displayNameProblem(name as string);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toMatch(why as RegExp);
  });
});

describe("template limits", () => {
  it("uses the WhatsApp numbers", () => {
    expect(TEMPLATE_LIMIT_UNVERIFIED).toBe(250);
    expect(TEMPLATE_LIMIT_VERIFIED).toBe(6000);
  });
  it("reads only a positive whole-number override", () => {
    expect(templateLimitOverride({ templateLimit: 500 })).toBe(500);
    expect(templateLimitOverride({ templateLimit: 0 })).toBeNull();
    expect(templateLimitOverride({ templateLimit: "500" })).toBeNull();
    expect(templateLimitOverride(null)).toBeNull();
  });
  it("is mapped like other template send errors (403, code)", () => {
    const e = new TemplateLimitError(250, 250, false);
    expect(e.name).toBe("TemplateSendError");
    expect(e.status).toBe(403);
    expect(e.code).toBe("TEMPLATE_LIMIT");
    expect(e.message).toMatch(/6,000/);
  });
});
