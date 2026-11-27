# How WhatsApp Business charges, sells through partners, and limits sending, and what NeuraTalk now does

Checked on 27 Nov 2026 against Meta's developer documentation (links at the end).
NeuraTalk runs its own platform. It does not use Meta or WhatsApp. This document copies WhatsApp's *business model*, not its service.

## 1. WhatsApp's two products

| | WhatsApp Business **app** | WhatsApp Business **Platform** (API) |
|---|---|---|
| Who uses it | Small shops on one phone | Companies, software vendors and resellers |
| Price | Free | Pay per delivered message |
| Features | Profile, catalog, labels, quick replies, greeting/away messages, QR/short links, broadcasts | Templates, campaigns, API, webhooks, many agents |
| Blue tick | "Meta Verified for Business" paid subscription | "Official Business Account" after business verification |

NeuraTalk already has both:
- the free NeuraTalk Business app;
- the paid platform (templates, campaigns, `/api/v1`, webhooks).

## 2. How WhatsApp charges (Platform)

- **Per delivered message.** Meta does not charge for undelivered messages. The price depends on the category and the customer's country.
- **Categories:**
  - Marketing
  - Utility (order and account updates)
  - Authentication (OTP)
  - Service (a reply inside the 24-hour window the customer opened)
- **Service messages.** Each number gets 1,000 free a month. From 1 Oct 2026 Meta charges for service messages after those 1,000.
- **Utility messages inside an open window** have been charged again since 1 Oct 2026.
- **Free entry point.** After a customer taps a click-to-WhatsApp ad, all messages are free for a window: 72 hours on the marketing page, up to 7 days in the developer docs.
- **Volume tiers.** Utility and authentication get cheaper as monthly volume grows.
- **India list rates** (Meta rate card from 1 Jan 2026, as reported by several Indian partners; Meta's PDF could not be read directly):
  - marketing about ₹0.86
  - utility and authentication about ₹0.115
  - plus 18% GST
- **Currency.** India accounts must be billed in INR from 1 Jan 2027.

## 3. How WhatsApp sells through partners (resellers)

| Partner type | Billing |
|---|---|
| **Solution Partner** | Has a Meta credit line and invoices its clients itself. Sets its own prices. Pays Meta wholesale. |
| **Tech Provider** | The client adds its own card and Meta bills the client. The partner charges only for its software. |
| **Multi-partner** | A Tech Provider teams up with a Solution Partner to use that partner's credit line. |

Clients join through Embedded Signup and always own their account.

## 4. How WhatsApp limits sending

- **Messaging limit.** Counts unique customers per rolling 24 hours that a business starts conversations with. Since 7 Oct 2025 it applies to the whole business, not each number.
- **Tiers:** 250 → 2,000 → 10,000 → 100,000 → Unlimited.
  - **250 → 2,000:** the business is verified, or it reached 2,000 different customers in 30 days with good-quality templates.
  - **Higher tiers:** high quality, and at least half the limit used in the last 7 days. The step up happens within 6 hours.
- **Low quality no longer lowers the limit** (removed Oct 2025). Instead the bad template is paused:
  - first time: 3 hours
  - second time: 6 hours
  - third time: disabled
  - Nobody is charged for a paused template.

## 5. What NeuraTalk did before, and what changed today

| Rule | Before | Now (this change) |
|---|---|---|
| Categories | Marketing, utility, OTP | Same, plus **service** (replies) |
| Replies | Always free | Free up to **1,000 a month** (settable), then a **service price** (default ₹0, so still free unless you set it) |
| Pay only when delivered | Charged at send, never refunded | Still charged at send, but **refunded automatically** if not delivered: OTP after 10 minutes, others after 30 days. Shown as "Refund" on the statement. |
| Free after an ad | Ad chat cost ₹2, messages after it were paid | Every message to that customer is **free for 72 hours** (settable, 0–168 h) |
| Volume discount | None | Admin sets steps, e.g. "from 10,000 updates a month: 5% off" (updates and OTP) |
| Partner prices | Partner bought wholesale and gave credit 1:1. Its businesses paid the wholesale rate, so the partner earned only on what it charged for credit. | Partner sets **its own selling prices** (all businesses, or per business), never below wholesale. On each message it **earns the difference**, added to its wallet every day. A refund takes the share back. |
| Daily limit tiers | 250 / 1,000 / 10,000 / 100,000 | **250 / 2,000 / 10,000 / 100,000 / Unlimited** (old 1,000 is read as 2,000) |
| Limit counts | Campaign sends only | Every template the business starts with (campaigns, single sends, order updates, OTP) |
| 250 → next | High quality + used half | **Verified business**, or 2,000 customers in 30 days |
| Low quality | Limit lowered one step | Limit not lowered. **Bad templates paused 3 h → 6 h → turned off.** NeuraTalk can turn one back on. |
| Template quality | Not shown | High / Medium / Low / Pending shown per template, with paused or turned-off status |

## 5b. What partners (resellers) get, compared with a WhatsApp BSP

| WhatsApp gives a Solution Partner | NeuraTalk partner now has |
|---|---|
| Graph API with a partner token | **Partner API** at `/api/v1/partner` with `X-Partner-Key`. It covers businesses, credit, prices, plans, pause, payments, top-ups and usage. See [PARTNER_API.md](../api/PARTNER_API.md). |
| Business tokens to send for clients | **Business API keys made by the partner**, active at once and revocable. They are used with the normal business API (`/api/v1/messaging`, `/api/v1/me`). |
| Embedded Signup | **Sign-up link** `/p/<slug>/join`. A business signs up by itself under the partner. |
| Webhooks per client WABA | Per-business webhooks through the API (`/api/v1/me/webhooks`), plus a **partner webhook**: business.created, business.joined, payment.pending, topup.approved, earnings.settled. Signed with HMAC-SHA256. |
| SDKs and Postman | **TypeScript/JavaScript and Python SDKs** (`BusinessClient`, `PartnerClient`) and a Postman collection. Other languages can use the REST API. |
| Credit line and own pricing | Wholesale wallet, the partner's own selling prices, and daily earnings (see section 5) |

## 6. Where to change things

- **Super admin → Companies → Business message prices:**
  - all prices, side by side with WhatsApp's India price
  - free replies per month
  - free hours after an ad chat
  - volume discount steps
- **Super admin → company row:** daily limit (now with "Unlimited").
- **Partner panel → Wallet:** "Your selling prices". **Partner panel → a business:** that business's own price. Earnings appear in the top cards and the wallet history.
- **Business → Messaging → Account health:** template quality, paused templates, the pay-only-delivered note.
- **Business → Message credits** (web and app): the free reply counter, the free-after-ad rule, discounts, and refunds.

## 7. Decisions for the owner

1. **Prices.** NeuraTalk's standard prices are still the old placeholders: 10 paise marketing, 10 paise utility, 15 paise OTP.
   - WhatsApp charges about 86 paise for marketing and about 11.5 paise for utility/OTP.
   - Setting marketing at around 40–60 paise would still be cheaper than WhatsApp, with a better margin.
2. **Replies after 1,000.** The default is still free (₹0). Keeping replies free is a selling point against WhatsApp, which now charges for them.
3. **GST.** Statements show amounts without GST. GST invoices are not built yet.

## 8. Still different from WhatsApp (honest list)

- No Tech-Provider style "the business pays NeuraTalk directly while the partner only bills for software". Partners must buy credit and resell it (the Solution Partner model).
- No GST tax invoices yet.
- Volume discounts apply to the business's own monthly count, not across a partner's businesses.
- The SDKs are not published to npm or PyPI yet. They are in the repo under `sdks/typescript` and `sdks/python`; publishing needs NeuraTalk's npm and PyPI accounts.
- There are no PHP or Java SDKs. Those languages use the REST API and the Postman collection.
- Partner webhooks are sent once and not retried. Business webhooks are retried.
- The template quality rating uses blocks, offer opt-outs and reports. It does not use read rates.
- Meta Verified (a paid blue tick) is not sold. NeuraTalk gives the verified tick free after its own review.

## Sources

- Pricing: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- Messaging limits: https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits
- Limit changes (Oct 2025): https://developers.facebook.com/documentation/business-messaging/whatsapp/upcoming-messaging-limits-changes/
- Template quality and pausing: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-pausing
- Partners: https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/overview/
- Credit lines: https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/share-and-revoke-credit-lines/
- India rates (partner summaries): https://mindlytics.in/blog/whatsapp-business-api-pricing-india-2026 and https://www.robylon.ai/blog/whatsapp-business-api-pricing-india
- Business app features: https://whatsappbusiness.com/products/business-app-features/
