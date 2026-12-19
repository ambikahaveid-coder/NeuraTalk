# @neuratalk/sdk

Official JavaScript/TypeScript SDK for the NeuraTalk API. Ships as a single dual ESM/CJS package — this covers both the "JavaScript SDK" and "TypeScript SDK" deliverables, since a modern TS-authored package compiled to plain JS with `.d.ts` types *is* the JS SDK, not a separate one.

## Business messaging and partners (v1.1)

```ts
import { BusinessClient, PartnerClient } from "@neuratalk/sdk";

// A business's own key (like the WhatsApp Cloud API): docs/api/BUSINESS_API.md
const biz = new BusinessClient({ apiKey: process.env.NEURATALK_API_KEY! });
await biz.sendTemplate({ phone: "+919812345678" }, 42, { name: "Ravi", order: "A-17" });
await biz.sendText({ customerId: 7 }, "Your order is ready", { buttons: [{ type: "quick_reply", id: "ok", title: "OK" }] });
const challenge = await biz.sendOtp({ phone: "+919812345678" }, "login");

// Resellers (X-Partner-Key): docs/api/PARTNER_API.md
const partner = new PartnerClient({ partnerKey: process.env.NEURATALK_PARTNER_KEY! });
const { business } = await partner.createBusiness({ name: "Sri Sai Sweets", ownerPhone: "+919876543210" });
await partner.giveCredit(business.id, 100_000); // paise
const { key } = await partner.createBusinessApiKey(business.id);
```

## Install

```bash
npm install @neuratalk/sdk
```

## Authenticate

```ts
import { NeuraTalkClient } from "@neuratalk/sdk";

const client = new NeuraTalkClient(); // unauthenticated, for login/OTP endpoints

// Password login
const { token } = await client.login("myusername", "mypassword");

// Or OTP login (auto-registers new users)
await client.requestOtp("+919876543210", "mobile");
const { token: otpToken } = await client.verifyOtp("+919876543210", "mobile", "123456");

const authed = client.withToken(token);
```

## Make a call

```ts
const session = await authed.createCall({
  calleeIdentifier: "+919876543210",
  callType: "voice",
  myLanguage: "en",
  theirLanguage: "es",
});

// session.livekitUrl / session.livekitToken — hand these to a LiveKit client SDK
```

## Search and export transcripts

```ts
const page = await authed.searchTranscripts("invoice", { limit: 20 });
for (const segment of page.results) {
  console.log(segment.originalText, "->", segment.translatedText);
}

const pdfBytes = await authed.exportTranscript(session.callId, "pdf");
```

## Verify a webhook

```ts
import { verifyWebhookSignature } from "@neuratalk/sdk";

app.post("/webhooks/neuratalk", express.raw({ type: "*/*" }), (req, res) => {
  const valid = verifyWebhookSignature(req.body, req.header("X-NeuraTalk-Signature") ?? "", process.env.WEBHOOK_SECRET!);
  if (!valid) return res.status(401).end();
  // ... handle event
  res.status(200).end();
});
```

## Error handling

Every non-2xx response throws `NeuraTalkApiError` with `.status` and `.body` (the parsed JSON error payload — shape varies by module, see the OpenAPI spec's per-endpoint error schemas). Network failures throw `NeuraTalkNetworkError`.

```ts
import { NeuraTalkApiError } from "@neuratalk/sdk";

try {
  await authed.createCall({ calleeIdentifier: "+91...", callType: "voice" });
} catch (e) {
  if (e instanceof NeuraTalkApiError && e.status === 402) {
    console.log("Insufficient balance");
  }
  throw e;
}
```

## Retries

Network errors and `429`/`500`/`502`/`503`/`504` responses are retried automatically with exponential backoff (respecting a `Retry-After` header when present). Configure via `maxRetries`/`retryBaseDelayMs` in the constructor. Disable by setting `maxRetries: 0`.

**Safe retries for sends.** With `BusinessClient` (X-API-Key), every write (`POST`/`PATCH`/`PUT`/`DELETE`) carries one `Idempotency-Key` header, and the same key is reused on each retry. NeuraTalk keeps the first answer for 24 hours, so a timed-out send that is retried reaches the customer once and is charged once. That is why writes are retried too (on network errors, `5xx`, and `409 IDEMPOTENCY_IN_PROGRESS`). `PartnerClient` writes are not retried on `5xx`.

## Versioning

There is currently no URL-based API versioning on the NeuraTalk server (all routes are flat `/api/...`) — this SDK is versioned at the package level instead. A breaking server change will ship as a new SDK major version.

## Building from source

```bash
npm install
npm run build   # emits dist/esm (ESM + .d.ts) and dist/cjs (CommonJS)
npm run typecheck
```
