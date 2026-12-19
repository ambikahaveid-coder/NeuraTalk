import { describe, expect, it } from "vitest";
import { promoSmsAllowedNow } from "../../server/modules/messaging/sms-promo-hours";

// India time = UTC + 5:30. Offers by SMS only 9:00-20:59 IST (TRAI promotional hours).
const ist = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 19, h, m) - 330 * 60_000);

describe("offers by SMS: 9 AM to 9 PM India time only", () => {
  it("allowed inside the hours", () => {
    for (const [h, m] of [[9, 0], [12, 30], [20, 59]]) expect(promoSmsAllowedNow(ist(h, m))).toBe(true);
  });
  it("not allowed at night", () => {
    for (const [h, m] of [[8, 59], [21, 0], [23, 30], [0, 0], [3, 15]]) expect(promoSmsAllowedNow(ist(h, m))).toBe(false);
  });
});
