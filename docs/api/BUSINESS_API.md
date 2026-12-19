# NeuraTalk Business API

For a business's own software: CRM, billing, shop or helpdesk. It works like the WhatsApp Business Cloud API, on NeuraTalk's own platform. Customers read everything inside the NeuraTalk app, in their own language.

## Authentication

- Create an API key in the business dashboard under **Developers**. NeuraTalk activates it after a quick check.
- Send the key in every request as the header `X-API-Key: ntk_ent_…`.
- `GET /api/v1/me` lists every endpoint. "me" is always the key's own business, so a key can never reach another business.
- Requests follow the same rules as the dashboard:
  - **24-hour rule:** free text only to a customer who wrote in the last 24 hours. Otherwise send an approved template.
  - **Templates:** NeuraTalk reviews each one.
  - **Offers:** go only to customers who agreed, within daily limits.
  - **Charges:** paid messages come from your prepaid wallet.
  - **Pause:** NeuraTalk can pause sending. While paused, reading still works and sends answer `PAUSED_BY_NEURATALK`.
- Team, API keys, payments and approvals are dashboard-only.
- **Money:** a messaging key does not need a monthly plan. Each paid message is charged from the wallet (free launch credit counts). A paid send with no credit is refused with `402`. Reading the inbox and free replies always work.

## Safe retries (Idempotency-Key)

Networks time out. To retry without sending the customer the same message twice (or paying twice), put a unique `Idempotency-Key` header (for example a UUID, up to 255 characters) on any `POST`, `PUT`, `PATCH` or `DELETE`:

```
POST /api/v1/messaging/messages
X-API-Key: ntk_ent_…
Idempotency-Key: 6f1c2b7e-4d1a-4c55-9a0e-2f6d8f1b9c3a
```

NeuraTalk keeps the first answer for 24 hours, per API key:

| Retry with the same key | Answer |
|---|---|
| The first request finished | The first answer again, with header `Idempotent-Replayed: true`. Nothing is sent again. |
| The first request is still running | `409 IDEMPOTENCY_IN_PROGRESS` with `Retry-After: 2` |
| Same key, a different request body or path | `422 IDEMPOTENCY_KEY_REUSED` |
| The first request failed on NeuraTalk's side (5xx) | Nothing is kept, so the retry runs normally |

The TypeScript and Python SDKs add the header for you and reuse it on their own retries.
Utility events also have `eventReference`, and they are never sent twice for the same reference.

## Limits and IP allowlist

- **Calls per minute.** Each key has a per-minute limit: 300 for keys made in the dashboard. It is counted across all NeuraTalk servers. Over the limit you get `429` with `Retry-After`. Every answer carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.
- **Calls per day.** Dashboard keys have no daily call cap. How many customers you can message is set by your messaging tier (250 → 2,000 → 10,000 → 100,000 → Unlimited) and your wallet. Need a higher per-minute limit? Ask NeuraTalk, who sets it per key.
- **IP allowlist.** In **Developers**, choose "Limit to my servers' IPs" on a key. List up to 20 addresses or ranges, for example `203.0.113.10` or `203.0.113.0/24`. Calls from any other address get `403 IP_NOT_ALLOWED`, even with the right key. Leave the list empty to allow any address.

## Endpoints

| Method | Path | What |
|---|---|---|
| GET | /api/v1/me/conversations | Conversations (`?limit`, `?offset`, `?assignment=all`) |
| POST | /api/v1/me/chats | Start a chat by phone: `{ phone, message }` (24-hour rule) or `{ phone, templateVersionId, variables }` |
| GET | /api/v1/me/conversations/:id | One conversation |
| GET | /api/v1/me/conversations/:id/messages | History. Customer messages carry `translatedContent` in your language. Reading marks them read (blue ticks); add `?markRead=false` to read without that. |
| POST | /api/v1/me/conversations/:id/read | Mark the customer's messages as read (blue ticks), e.g. once a person in your CRM has seen them |
| POST | /api/v1/me/conversations/:id/messages | Send (24-hour rule): `{ content }`, `{ content, buttons:[…≤3] }` (quick reply, website, call, copy code — below), `{ content, requestLocation:true }`, `{ content, list:{…} }` (list menu, below), `{ contact:{name,phone,organization?,email?} }`, `{ sticker:{url,mimeType:"image/webp"\|"image/png",sizeBytes≤500 KB} }` (upload with /media first), `{ location:{latitude,longitude,name} }`, `{ attachment:{url,mimeType,sizeBytes,title} }`, `{ replyToMessageId }` |
| POST | /api/v1/me/conversations/:id/payment-request | `{ amountPaise, note?, orderId? }`: ask the customer to pay by UPI (see Payments) |
| POST | /api/v1/me/conversations/:id/template | `{ templateVersionId, variables }`, any time |
| POST | /api/v1/me/conversations/:id/products | `{ itemIds:[…≤10] }`: product cards |
| POST | /api/v1/me/conversations/:id/form | `{ formId }` |
| POST | /api/v1/me/conversations/:id/typing | Show "typing…" |
| POST | /api/v1/me/conversations/:id/messages/:mid/reaction | `{ emoji }` |
| PATCH | /api/v1/me/conversations/:id/labels | `{ labels:[…] }` |
| GET | /api/v1/me/conversations/:id/window | Is the 24-hour window open, and until when |
| POST | /api/v1/me/media | `{ name, size, contentType }`. Returns `uploadURL` (PUT the file there) and `objectPath` (send as `attachment.url`). |
| GET, POST | /api/v1/me/customers | List or add customers |
| POST | /api/v1/me/customers/import | Add many |
| GET, PUT | /api/v1/me/customers/:id | Read or update a customer |
| POST | /api/v1/me/customers/:id/archive | Archive |
| GET, POST | /api/v1/me/customers/:id/consent | Read or record consent (`utility`, `marketing`, `authentication`) |
| GET, POST | /api/v1/me/broadcast-templates | Templates and review status, or create (goes to review) |
| GET | /api/v1/me/sendable-templates | Approved templates |
| GET, POST | /api/v1/me/catalog | Catalog: `name`, `pricePaise`, `salePricePaise` (lower than the price; customers see the price struck through and orders charge the sale price), `itemCode`, `link` (https), `collection`, `description`, `imageUrl`, `isAvailable` |
| PATCH, DELETE | /api/v1/me/catalog/:id | Change or remove an item |
| GET | /api/v1/me/orders | Orders |
| PATCH | /api/v1/me/orders/:id | `{ status }` |
| GET | /api/v1/me/assistant | AI receptionist: on/off, plan, call minutes left |
| GET | /api/v1/me/assistant/inbox | What it handled: `summary`, `lead` (order/booking request), `handoff` (needs a person), the conversation |
| GET, POST | /api/v1/me/ads | Your click-to-chat ads (views, chats, spend), or create one `{ headline, body, button?, dailyBudgetPaise }` (NeuraTalk reviews it) |
| PATCH | /api/v1/me/ads/:id | `{ action: "pause" \| "resume" \| "end" }`, or a new budget/words (new words go back to review) |
| GET | /api/v1/me/sms-settings | SMS for customers without NeuraTalk: on/off, which kinds, price, last 30 days |
| GET | /api/v1/me/sms-messages | SMS sent for you (number masked, status, opened) |
| GET | /api/v1/me/payment-settings | Your UPI ID (set it in the dashboard → Payments (UPI)) |
| GET | /api/v1/me/payment-requests | Requests and status: `requested`, `customer_paid`, `paid`, `cancelled` (`?status=`) |
| PATCH | /api/v1/me/payment-requests/:id | `{ status: "paid" }` once the money is in your bank, or `"cancelled"` |
| GET, POST | /api/v1/me/forms | Forms |
| PUT, DELETE | /api/v1/me/forms/:id | Change or remove a form |
| GET | /api/v1/me/forms/:id/responses | Answers |
| GET, POST | /api/v1/me/auto-responders | Auto-reply bots |
| PUT, DELETE | /api/v1/me/auto-responders/:id | Change or remove a bot |
| GET, PATCH | /api/v1/me/profile | Business profile (same as the dashboard and the Business app): `name`, `about` (one line, ≤139), `description`, `industry` (category), `website`, `website2`, `email` (shown to customers), `address`, `addressCity`, … |
| GET | /api/v1/me/account | Account summary |
| GET | /api/v1/me/messaging-stats | Last 30 days: sent, delivered, read, received |
| GET | /api/v1/me/credits | Wallet, plan, prices, spending (read-only) |

## List menus (like WhatsApp list messages)

```json
{ "content": "What would you like?",
  "list": { "button": "View menu", "sections": [
    { "title": "Tiffins", "rows": [ { "id": "idli", "title": "Idli", "description": "2 pcs" }, { "id": "dosa", "title": "Masala dosa" } ] },
    { "title": "Meals", "rows": [ { "id": "thali", "title": "Andhra thali" } ] } ] } }
```

- Button up to 20 characters. Up to 10 options in all. Option titles up to 24 characters, descriptions up to 72. Ids use letters, numbers, `-` and `_`.
- The customer picks one option. It arrives as their reply: the option's title as `content`, with `metadata.buttonReply = { messageId, buttonId }`. You get it in the `message.received` webhook, and auto-reply bots react to it.
- A list goes with text only: no buttons, files or location in the same message.

## Buttons

| Type | Fields | What the customer gets |
|---|---|---|
| `quick_reply` | `id`, `title` (≤25) | Taps it; the title comes back as their reply (`metadata.buttonReply`) |
| `url` | `title`, `url` (https, ≤2000) | Opens the link |
| `call` | `title`, `phone` | Dials the number |
| `copy_code` | `code` (≤20, no spaces), `title` (default "Copy code") | Copies a coupon or code |

- A chat message: up to 3 buttons. A template: up to 10 (up to 10 quick replies, 2 websites, 1 call, 1 copy code).
- Quick replies stay together: before or after the other buttons, not split by them.
- With more than 3 buttons, customers see 2 and **See all options** for the rest (as on WhatsApp).
- Errors name the field, e.g. `buttons.0.code: A code has no spaces`.

## Asking for the customer's location

```json
{ "content": "Please share your location for delivery", "requestLocation": true }
```

The customer sees a **Send location** button. Their location arrives as a `location` message with `replyToMessageId` set to your request, and `metadata.location = { latitude, longitude }`. Also works on `POST /api/v1/messaging/messages` (by phone number), together with `list`.

## Payments (UPI)

1. Save your UPI ID once (dashboard → Payments (UPI), or the app's Tools → Payments).
2. Send a request: `POST /conversations/:id/payment-request { "amountPaise": 25050, "note": "2 idli + dosa" }`.
3. The customer sees a card with a **Pay with UPI app** button (on a phone) or a QR code (on a computer). The standard `upi://pay` link carries your UPI ID, the amount and the reference `NT<id>`.
4. The money goes from the customer's bank straight to yours. NeuraTalk never holds or moves it.
5. UPI apps don't report back, so the customer taps **I've paid** and may add the 12-digit UTR. The status becomes `customer_paid`.
6. Check your bank or UPI app, then `PATCH /payment-requests/:id { "status": "paid" }`. The customer gets "Payment received" in the chat.

## SMS for customers without NeuraTalk

Turn it on in the dashboard (Messaging → SMS) or the app (Tools → SMS) and pick the kinds: updates, codes, offers. Then:

- An update, code or offer to a customer who isn't on NeuraTalk goes ahead instead of being refused (`NOT_ON_NEURATALK`).
- They get one SMS: "<Your business> sent you a message on NeuraTalk. Read it: neuratalk.in/m/…". The link shows the full message for 30 days.
- Each SMS is charged from your wallet (₹0.25 now). If it can't be sent, the charge is refunded.
- The delivery shows as sent (and as read once they open the link). The `message.sent` webhook has `channel: "sms"`.
- **Photos, videos and PDFs** (for example a lab report, bill or ticket in a template header) open on that link page. A file opens only with that link's own code and only until the link expires, and it is never cached.
- **Codes (OTP):** `POST /api/v1/messaging/otp` to a customer without NeuraTalk sends **the code itself** in the SMS, so phones can autofill it: "123456 is your <Business> verification code. It is valid for 10 minutes. Do not share it. - NeuraTalk". Verify it as usual with `POST /api/v1/messaging/otp/:id/verify`. The price is the OTP price plus one SMS. If the SMS can't be sent you get `503 OTP_SMS_NOT_SENT` and pay nothing. If codes aren't turned on you get `503 OTP_NOT_DELIVERABLE`, also without a charge. Customers who have NeuraTalk get the code in the app instead.
- **Offers (marketing)** by SMS follow TRAI's promotional rules: they go only between 9 AM and 9 PM India time, on NeuraTalk's promotional template. Outside those hours the offer isn't sent by SMS.
- **Your own words never go in the SMS.** India's DLT rules need every SMS text registered, so the SMS carries only your business name and a link, or the code.
- SMS goes out only after NeuraTalk's SMS templates are approved under TRAI DLT. Until then, `GET /sms-settings` shows `available: false`.

## Click-to-chat ads

Your ad shows as "Sponsored" in customers' Business messages (app and web) after NeuraTalk approves it. A tap opens a chat with you. You pay per new chat started (₹2 now, once per person a day) from your wallet, never more than your daily budget. Showing the ad is free.

## Also available

- `POST /api/v1/messaging/messages`: send by phone number (template or text).
- `GET /api/v1/messaging/messages/:id`: delivery status.
- `POST /api/v1/messaging/otp` and `/otp/:id/verify`: login codes.
- `POST /api/v1/messaging/utility-events`: updates that are safe to retry.
- `GET/POST /api/v1/send`: one-line URL. See [SIMPLE_SEND_API.md](SIMPLE_SEND_API.md).
- **Webhooks** (dashboard → Developers, or by API at `GET/POST /api/v1/me/webhooks`, `PATCH/DELETE /api/v1/me/webhooks/:id`, `POST /api/v1/me/webhooks/:id/rotate`): `message.received`, `message.sent`, `message.delivered`, `message.read`, `message.failed`, `call.*`. Each is signed with your secret (`X-NeuraTalk-Signature` = HMAC-SHA256 of the raw body).

## Prices and limits (same model as WhatsApp Business)

- **You pay per delivered message, by kind:** offers (marketing), updates (utility) or codes (OTP). A message that never reaches the customer is refunded: a code after 10 minutes, anything else after 30 days.
- **Replies** inside the 24-hour window are free up to a monthly allowance.
- **After an ad:** every message to a customer who started a chat from your ad is free for 72 hours.
- **Daily limit:** how many new customers you can message a day. It goes 250 → 2,000 → 10,000 → 100,000 → Unlimited as your quality stays high. A verified business starts at 2,000.
- **Template pausing:** a template that many customers block or report is paused for 3 hours, then 6 hours, then turned off. The API answers `409 TEMPLATE_PAUSED` / `TEMPLATE_DISABLED`, and you are not charged.

## More message types (WhatsApp parity)

All sent to `POST /api/v1/me/conversations/:id/messages`, inside the 24-hour window:

| Message | Body | Limits |
|---|---|---|
| Media carousel | `{ content, carousel: { cards: [{ media: { url: "/objects/…", mimeType }, body?, buttons }] } }` | 2–10 cards; card text up to 160 characters; per card one website button or up to 2 quick replies, the same on every card |
| Several contacts | `{ contacts: [{ name, phone, email?, organization? }] }` | Up to 257, sent on their own |
| Address request (India) | `{ content, requestAddress: true }` | The customer fills in name, phone, house/floor/building, street, landmark, city, state and a 6-digit PIN code. The answer arrives as `message.received` with `address` |

**Products:** `POST /api/v1/me/conversations/:id/products` with `{ itemIds?, sections?: [{ title, itemIds }], header?, text?, layout?: "list" | "carousel" }`.
- Up to 30 products.
- Up to 10 sections; section titles up to 24 characters.
- A carousel shows 2–10 products.

**Voice messages** play in the customer's chat. The first time the customer plays one, the business sees **Played**, and its server gets `message.played`.

**Time-to-live:** add `ttlSeconds` when sending a template (`/api/v1/messaging/messages`, `/api/v1/me/conversations/:id/template`) or a code (`/api/v1/messaging/otp`). If the message hasn't reached the phone by then, it is dropped (never shown later) and refunded, and your server gets `message.failed` with `reason: "expired"`.

| Kind | Allowed range | Default |
|---|---|---|
| Codes | 30–900 s | 10 minutes |
| Updates | 30–43,200 s (12 h) | 30 days |
| Offers | 43,200–2,592,000 s (12 h to 30 days) | 30 days |

**Template analytics:** `GET /api/v1/me/template-analytics?days=1–90&templateIds=…` (up to 10 ids). Gives, per template and per day:
- sent, delivered, read and not delivered;
- quick-reply taps and website-button clicks. Website buttons go through a NeuraTalk short link that counts the tap and forwards to your address.

**Block customers:** `POST` / `DELETE` / `GET /api/v1/me/block-users` with `{ customerIds?, phones? }`.
- Up to 1,000 per request; your block list holds up to 64,000.
- Only customers who wrote to you in the last 24 hours can be blocked here.
- A blocked customer's messages don't reach you.

**Chat suggestions:** set in `PUT /api/business/:id/messaging-settings` (dashboard or Business app → Chat suggestions).
- Ice breakers: up to 4 questions of 80 characters, no emoji, shown when a customer first opens your chat.
- Commands: up to 30, shown when the customer types "/". Names up to 32 characters; hints up to 256.

**More webhook events:**
- `template.status_update`: approved, rejected (with the reason), recategorized, paused, turned off, or turned back on.
- `template.quality_update`
- `account.update`: limit upgraded, warning, restriction.
- `customer.preferences`: offers stopped or resumed.
- `message.played`

## Template layouts

Create with `POST /api/v1/me/broadcast-templates` (or the dashboard → Messaging → Templates → Layout). A template has at most one of these. NeuraTalk reviews the layout together with the text.

| Layout | Field | Rules |
|---|---|---|
| Carousel | `carousel: { cards: [...] }` | 2–10 cards. Each card is an uploaded photo or video (all cards the same kind), text up to 160 characters, and one website button or 1–2 quick replies, the same on every card. No header, footer, top photo or buttons on the template itself. |
| Limited-time offer | `offer: { text, validHours? }` | Marketing only. `text` up to 16 characters. The message is up to 600 characters. There is no footer and no text header. It needs a website button; a copy code is up to 15 characters. |
| Location header | `headerLocation: { latitude, longitude, name?, address? }` | A map pin above the text. No text header or photo. |

When you send (`POST /api/v1/messaging/messages`, or from the inbox):

- `offerExpiresAt` is an ISO time from 1 minute to 30 days ahead. Without it, the offer ends `validHours` after sending, which is also how broadcasts work. Customers see a countdown. Once the offer ends, the chat shows "Offer ended" and the code can't be copied.
- `location` replaces the template's saved pin for this one send.
- `headerMediaUrl` sends **this customer's own file** in a photo, video or PDF header, such as their lab report, bill, admit card or account statement. Upload it first with `POST /api/v1/me/media`, then send the returned `/objects/...` path. The file must match the header: a PDF header takes a PDF, a photo header takes JPG, PNG or WebP, and a video header takes MP4. Only this customer and your team can open it; anyone else gets 403. Errors: `MEDIA_TYPE`, `MEDIA_TOO_LARGE`, `MEDIA_NOT_FOUND`, `MEDIA_NOT_OWNED` (403, the file was uploaded by someone else), `NO_MEDIA_HEADER`.
- Without `headerMediaUrl`, the customer gets the template's sample file. That file is the same for everyone and can be opened by anyone who has its link, so use it only for things like an offer poster. Never put personal documents in a template sample.

Website buttons on carousel cards are tracked links (link clicks in template analytics), like other template buttons. Quick-reply taps on a card come back as `message.received` with `buttonReply`.

## Calling customers (call permission)

Like the WhatsApp Calling API, a business can call a customer only after the customer allows it:

- **Ask**: `POST /api/v1/me/conversations/:id/call-permission` `{ text? }` inside the 24-hour window, or send an approved template created with `callPermission: true` (no buttons; not for broadcasts). The customer sees *Allow for 7 days*, *Always allow* and *Don't allow*.
- **Limits**: 1 request per customer in 24 hours, 2 in 7 days (`429 CALL_PERMISSION_LIMIT`). A connected call resets both.
- **Check**: `GET /api/v1/me/customers/:id/call-permission` gives `status` (`none` / `temporary` / `permanent`), `expiresAt` and `canRequest`. Answers also come as the `call_permission.reply` webhook (`response`, `isPermanent`, `expiresAt`, `source`: `user_action` / `automatic` / `callback`).
- **Calling** without permission is refused with `NO_CALL_PERMISSION`. Up to 100 connected calls per 24 hours per business (`CALL_LIMIT_REACHED`).
- **Missed calls**: after 2 unanswered calls in a row the customer is asked whether to keep allowing calls; after 4 the permission is turned off automatically.
- **Customers can change it any time** from the business profile.
- **Call-back permission** (messaging settings `callbackPermission: true`): when a customer calls you, you may call them back for 7 days.

## Forms (like WhatsApp Flows)

`POST /api/v1/me/forms` `{ name, title, intro?, screens?, fields }`, then `POST /api/v1/me/conversations/:id/form` `{ formId }`.

- Up to 8 screens (`screens: [{ title }]`, each field has `screen: 1..8`; every screen needs a question) and up to 50 questions.
- Field types: `text`, `long_text`, `number`, `date`, `phone`, `email`, `choice` (one, up to 12 options), `dropdown` (one, up to 200), `checkboxes` (several, up to 20), `opt_in` (a tick box, text up to 300, optional `https://` terms `link`), `photo` and `document` (the customer uploads; your team can open the file).
- Answers arrive as `message.received` with `formResponse` and in `GET /forms/:id/responses` (CSV in the dashboard). Checkboxes come as `value` (joined) and `values` (list). Each form message can be answered once.

## Groups (like the WhatsApp Groups API)

Only **verified businesses** (blue tick) can make groups (`403 NOT_VERIFIED` otherwise).

- **Create**: `POST /api/v1/me/groups` `{ subject (≤128), description? (≤2048), joinApprovalMode?: "auto_approve" | "approval_required" }`. The answer has the group and its `inviteLink.url`. Up to 10,000 groups per business.
- **People join only with the invite link**, up to 8 besides the business. You can't add anyone yourself. With `approval_required`, people ask to join; see `GET /groups/:id/join-requests`, let them in with `POST /groups/:id/join-requests` `{ requestIds }` or decline with `DELETE` and the same body.
- **Manage**: `GET /groups`, `GET /groups/:id` (participants with name and phone, requests, link), `PATCH /groups/:id` `{ subject?, description?, joinApprovalMode?, iconUrl? }` (photo: JPEG/PNG up to 5 MB, uploaded first), `GET` / `POST /groups/:id/invite-link` (POST makes a new link; the old one stops working), `DELETE /groups/:id/participants` `{ userIds }` (up to 8 at a time; removed people can't rejoin with the link), `DELETE /groups/:id` (everyone is removed).
- **Messages**: `GET /groups/:id/messages`, `POST /groups/:id/messages` `{ content }` or an uploaded file (`attachmentUrl`, `attachmentMime`, `attachmentTitle`, `attachmentSize`). Text and media only: no calls, view-once, buttons, lists, templates or catalog messages in groups. Customers' messages arrive as `message.received` with `groupId`.
- **Webhooks**: `group.lifecycle_update` (`group_create` with `inviteLink`, `group_delete`), `group.participants_update` (`group_participants_add` with `reason` `invite_link` / `join_request_approved`, `group_join_request_created`, `group_join_request_revoked`, `group_participants_remove` with `initiatedBy` `business` / `participant`), `group.settings_update`, `group.status_update` (`group_suspend` with `reason`, `group_suspend_cleared`).
- **Privacy**: the business sees each participant's name and phone; participants see each other's names, not emails. NeuraTalk can suspend a group after reports: nobody can post or join until it's cleared.

## Account health, enforcement and review requests

Like WhatsApp's policy enforcement, NeuraTalk acts on a business that breaks the messaging rules, step by step:

- **Warning**, then **campaigns paused** for 1, 3, 7 or 30 days (no templates, campaigns or broadcasts; replies to customers who wrote first, order updates and codes still go; a timed pause ends by itself), then **locked** (nothing can be sent: replies, templates, codes, groups or calls fail with `403 ACCOUNT_LOCKED`), then **disabled** (`403 ACCOUNT_DISABLED`, permanent unless a review is approved).
- Each step counts as a **strike** for a year. `GET /api/v1/me/messaging/health` gives `restriction` (`level`, `reason`, `until`, `actionId`), `strikes` and `notices`. Changes arrive as the `account.update` webhook (`ACCOUNT_WARNING`, `ACCOUNT_RESTRICTED` with `until`, `ACCOUNT_LOCKED`, `ACCOUNT_DISABLED`, `RESTRICTION_LIFTED`, `APPEAL_APPROVED`, `APPEAL_REJECTED`).
- **Request a review** (within 90 days, once per decision): `POST /api/v1/me/appeals` `{ kind: "policy", targetId: <notice id>, message }` or `{ kind: "template", targetId: <template version id>, message }` for a rejected template. `GET /appeals` lists your requests and what you can still appeal; `DELETE /appeals/:id` withdraws a pending one.
- An **approved** review overturns the notice (no longer in force, no longer a strike) or approves the template (`template.status_update` with `appeal`). A **rejected** review keeps the decision, with NeuraTalk's note.

## Template limits

As on WhatsApp Business: a business keeps up to **250** templates, or **6,000** with the blue tick. NeuraTalk can set a different number for one business.

- `GET /api/v1/me/broadcast-templates` returns `limit` `{ used, max, verified, custom, standard }`.
- Creating a template when every slot is used fails with `403 TEMPLATE_LIMIT` (with `used` and `max`).
- `DELETE /api/v1/me/broadcast-templates/:id` deletes a template. It can't be sent any more, a review it was waiting for is cancelled, and messages already sent stay as they are. Its name can't be used again for 30 days (`400 NAME_RECENTLY_DELETED`).

## Business name review

Like WhatsApp's display name review, a new business name is checked before customers see it.

- `PATCH /api/v1/me/profile { name }` checks the name against the rules at once. A name that breaks one is refused with `400 NAME_NOT_ALLOWED` and the reason. The rules: 3–80 characters, no emoji, no website address, no "NeuraTalk"/"WhatsApp" or other app names, not only a kind of business ("Shop"), no ALL CAPITALS except short forms, simple marks only.
- A name that passes waits for review. The response has `pendingName`, and customers keep seeing the old name. Other fields in the same request save at once. Capital-letter or spacing fixes apply straight away.
- `GET /api/v1/me/name-review` returns the waiting name or the last decision (with `reason`). `DELETE /api/v1/me/name-review` withdraws a waiting name.
- The decision arrives as the `account.update` webhook: `DISPLAY_NAME_APPROVED` or `DISPLAY_NAME_REJECTED`, with `requestedName`, `reason` and `verifiedRemoved`. An approved new name removes the blue tick, because the tick vouched for the old name. The business can then ask for the tick again.

## Blue tick checklist

`GET /api/v1/me/verification` returns `status` and `eligibility.items`. Before a business can send its documents, these must be ✔:

1. The profile has a logo and a description.
2. No name change is waiting for review.
3. The account is in good standing (not paused, locked or disabled).
4. Two-step verification is on for the person who sends the documents.

If any item is missing, the request fails with `400 NOT_ELIGIBLE`.

## GST invoices

Every payment NeuraTalk confirms (credit or plan) gets a GST tax invoice automatically. The price you paid
already includes GST; the invoice splits it into taxable value + CGST/SGST (same state as NeuraTalk) or IGST
(other state). Numbers look like `NT/2627/00001`: at most 16 characters, a new series every April.

- `PUT /api/v1/me/tax-details` `{ gstin, legalName, address, stateCode }`: add your GSTIN to claim input tax
  credit. The GSTIN's check digit is verified. New invoices use these details; issued ones never change.
- `GET /api/v1/me/invoices`, then `GET /api/v1/me/invoices/:id/link` for a 15-minute link to open or print it.

## Webhook deliveries

`GET /api/v1/me/webhooks/:id/deliveries?status=failed` lists failed and given-up deliveries with the HTTP code
and error. `POST /api/v1/me/webhooks/:id/deliveries/:deliveryId/retry` sends one again immediately.
`POST /api/v1/me/webhooks/:id/rotate` makes a new signing secret (the old one stops working at once).

## SDKs

TypeScript/JavaScript (`sdks/typescript`, `BusinessClient`) and Python (`sdks/python`, `BusinessClient`) wrap these endpoints, with retries and typed errors:

```ts
const biz = new BusinessClient({ apiKey: process.env.NEURATALK_API_KEY! });
await biz.sendTemplate({ phone: "+919812345678" }, 42, { name: "Ravi" });
```

Resellers: see [PARTNER_API.md](PARTNER_API.md). A partner can make API keys for its businesses and send messages for them with this API.

## Not offered (honest)

- **The text of your message in an SMS.** Customers without NeuraTalk (if you turn SMS on) get one fixed, regulator-approved SMS with your business name and a link to read the message; India's DLT rules don't allow free-form business SMS.
- **Card or netbanking checkout in chat.** Payment requests are UPI only, paid straight to you, and confirmed by you (no automatic payment confirmation).
