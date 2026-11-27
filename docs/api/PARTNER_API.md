# NeuraTalk Partner API (resellers)

This API is for NeuraTalk partners: companies that sell NeuraTalk Business under their own brand.
It gives your own software the same controls you have in the partner panel, much like the API WhatsApp gives its Business Solution Providers.

| You want to… | Use |
|---|---|
| Create businesses, give credit, set your prices, confirm payments, see usage | **Partner API**: `X-Partner-Key`, `/api/v1/partner/...` |
| Send messages, templates and codes **for** one of your businesses | **Business API**: `X-API-Key` (a key you make for that business), `/api/v1/messaging/...` and `/api/v1/me/...` (see [BUSINESS_API.md](BUSINESS_API.md)) |
| Let a business sign up by itself under you | Your **sign-up link**: `https://neuratalk.in/p/<your-link-name>/join` |
| Hear about new businesses, payments and earnings | Your **partner webhook** |

SDKs (TypeScript/JavaScript and Python) cover both APIs; see [SDKs](#sdks) below.

## 1. Get a key

1. Open **neuratalk.in/partner → Settings → Partner API and webhook**.
2. Click **Create API key** and copy the key straight away (it starts `ntk_ptr_`). It is shown once. NeuraTalk keeps only a hash of it.
3. Send it on every request:

```
X-Partner-Key: ntk_ptr_…
```

Rules for keys:
- Only partner **owners** can create or revoke keys, and only in the panel. A key can't create more keys, so a leaked key can't lock you out.
- You can have up to 10 active keys.
- Each key may make up to **120 requests a minute**. Above that you get `429` with a `Retry-After` header.
- A key reaches only your own partner account and your own businesses. Another partner's business always returns `404`.
- While NeuraTalk has paused your partner account, keys can still read, but every change returns `403 PARTNER_PAUSED`.

## 2. Endpoints

Base: `https://neuratalk.in/api/v1/partner`. `GET /api/v1/partner/endpoints` lists them all (no key needed).

All amounts are in **paise** (₹1 = 100). In prices, `null` means "use the default".

| Method | Path | What it does |
|---|---|---|
| GET | `/api/v1/partner` | Your account: wallet, wholesale and selling prices, earnings, businesses, pending payments, ledger |
| PUT | `/selling-rates` | Your selling prices for all your businesses: `{ marketingPaise, utilityPaise, otpPaise }`. Never below wholesale |
| GET | `/businesses` | Your businesses with balance and last 30 days |
| POST | `/businesses` | Create a business: `{ name, ownerPhone, ownerName?, category?, city? }` |
| GET | `/businesses/{id}` | One business: balance, plan, prices, daily messaging limit and quality, usage by day |
| PUT | `/businesses/{id}/rates` | This business's own selling prices |
| POST | `/businesses/{id}/transfer` | `{ amountPaise, direction: "to_business" \| "from_business", note? }`: give credit from your wallet, or take unused credit back |
| POST | `/businesses/{id}/plan` | `{ planId }`: start a plan (AI call minutes), paid from your wallet |
| POST | `/businesses/{id}/pause` | `{ paused: true, reason }` or `{ paused: false }` |
| GET | `/businesses/{id}/api-keys` | The business's API keys (prefix only) |
| POST | `/businesses/{id}/api-keys` | `{ name }`: make an API key for the business (shown once). It works at once |
| DELETE | `/businesses/{id}/api-keys/{keyId}` | Revoke it |
| POST | `/payments/{requestId}/approve` | Confirm a business's payment to you. The credit moves from your wallet, or the plan starts |
| POST | `/payments/{requestId}/reject` | `{ reason }`: the payment didn't arrive (the business sees the reason) |
| POST | `/topups` | `{ amountPaise, method, paymentReference }`: tell NeuraTalk you paid for wholesale credit. NeuraTalk confirms it against the bank |
| PUT | `/webhook` | `{ url }` (https), or `{ url: null }` to remove it. Returns the signing secret once |
| POST | `/webhook/test` | Send a test event |

Errors look like `{ "success": false, "code": "…", "error": "plain sentence" }`.

| Code | Status | Meaning |
|---|---|---|
| `MISSING_PARTNER_KEY` | 401 | No key was sent |
| `INVALID_PARTNER_KEY` | 401 | The key is wrong or revoked |
| `NOT_AN_API_ENDPOINT` | 404 | That path is not part of the API |
| `BELOW_WHOLESALE` | 400 | A selling price is below your wholesale price |
| `NOT_ENOUGH_PARTNER_CREDIT` | 402 | Your wallet doesn't have enough credit |
| `PERSONAL_NUMBER` | 409 | The number is someone's personal NeuraTalk |
| `ALREADY_A_BUSINESS` | 409 | The number already runs a business |
| `PARTNER_PAUSED` | 403 | NeuraTalk has paused your partner account |
| `RATE_LIMITED` | 429 | More than 120 requests a minute on this key |

## 3. How money works (same model as a WhatsApp Solution Partner)

1. You buy **wholesale credit** from NeuraTalk (`/topups`, then NeuraTalk confirms the payment). It lands in your partner wallet.
2. You give credit to your businesses (`/transfer`). Your businesses pay **you**, using the UPI/bank details in your panel. You confirm each payment with `/payments/{id}/approve`.
3. Each delivered message is charged to the business at **your selling price**. The difference between your selling price and your wholesale price is **your earning**. Earnings are added to your wallet each day (ledger kind `earnings`).
4. If a message never reaches the customer, the business gets its money back and your share is taken back. Codes count as undelivered after 10 minutes, other messages after 30 days.

## 4. Sign-up link (like WhatsApp Embedded Signup)

Share `https://neuratalk.in/p/<your-link-name>/join`.

1. The business signs in with its mobile number and enters its name.
2. Its NeuraTalk Business is created under you, and it sees "Managed by <your brand>".
3. You get a `business.joined` webhook.

A number already used for personal chats can't become a business, the same rule as WhatsApp Business.

## 5. Partner webhook

Set it with `PUT /webhook`. NeuraTalk sends a `POST` with JSON:

```json
{ "event": "payment.pending", "partnerId": 5, "createdAt": "2026-11-27T13:17:07.942Z", "data": { "requestId": 10, "businessId": 5, "pricePaise": 60000, "paymentReference": "UTR123…" } }
```

| Event | When |
|---|---|
| `business.created` | You created a business (panel or API) |
| `business.joined` | A business signed up with your sign-up link |
| `payment.pending` | One of your businesses says it paid you (check your bank, then approve or reject) |
| `topup.approved` | NeuraTalk confirmed your wholesale payment |
| `earnings.settled` | A day's earnings were added to your wallet |
| `test` | You pressed "Send test" |

Headers:
- `X-NeuraTalk-Event`: the event name.
- `X-NeuraTalk-Signature`: the hex HMAC-SHA256 of the **raw body**, using your secret. Check it before you trust the event; the SDKs have `verifyWebhookSignature` / `verify_webhook_signature`.

Each event is sent once, with a 5-second timeout. Answer with any 2xx code.

## 6. Example (curl)

```bash
KEY=ntk_ptr_...
# create a business and give it ₹1,000
curl -s -X POST https://neuratalk.in/api/v1/partner/businesses -H "X-Partner-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Sri Sai Sweets","ownerPhone":"+919876543210","city":"Guntur"}'
curl -s -X POST https://neuratalk.in/api/v1/partner/businesses/123/transfer -H "X-Partner-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"amountPaise":100000,"direction":"to_business"}'
# make a key for the business, then send a template for it
curl -s -X POST https://neuratalk.in/api/v1/partner/businesses/123/api-keys -H "X-Partner-Key: $KEY" -H "Content-Type: application/json" -d '{"name":"Billing app"}'
curl -s -X POST https://neuratalk.in/api/v1/messaging/messages -H "X-API-Key: ntk_ent_..." -H "Content-Type: application/json" \
  -d '{"phone":"+919812345678","templateVersionId":42,"variables":{"name":"Ravi","order":"A-17"}}'
```

## SDKs

### TypeScript / JavaScript

Package `sdks/typescript`, `@neuratalk/sdk` 1.1. Needs Node 18 or later.

```ts
import { PartnerClient, BusinessClient, verifyWebhookSignature } from "@neuratalk/sdk";

const partner = new PartnerClient({ partnerKey: process.env.NEURATALK_PARTNER_KEY! });
const { business } = await partner.createBusiness({ name: "Sri Sai Sweets", ownerPhone: "+919876543210" });
await partner.giveCredit(business.id, 100_000);
await partner.setBusinessRates(business.id, { marketingPaise: 50, utilityPaise: 15, otpPaise: null });
const { key } = await partner.createBusinessApiKey(business.id);

const biz = new BusinessClient({ apiKey: key });
await biz.sendTemplate({ phone: "+919812345678" }, 42, { name: "Ravi", order: "A-17" });
```

### Python

Package `sdks/python`, `neuratalk` 1.1. Needs Python 3.8 or later and `requests`.

```python
from neuratalk import PartnerClient, BusinessClient

partner = PartnerClient(os.environ["NEURATALK_PARTNER_KEY"])
biz = partner.create_business("Sri Sai Sweets", owner_phone="+919876543210")["business"]
partner.give_credit(biz["id"], 100_000)
key = partner.create_business_api_key(biz["id"])["key"]
BusinessClient(key).send_template(42, phone="+919812345678", variables={"name": "Ravi", "order": "A-17"})
```

Errors raise `NeuraTalkApiError`, which carries `status` and the error body including `code`.
Both SDKs retry on `429`. They retry server errors only for reads and other safe-to-repeat calls, so a payment or a message is never sent twice.

For other languages (PHP, Java, …), use the endpoints above with any HTTP client, or import [partner_postman_collection.json](partner_postman_collection.json).
