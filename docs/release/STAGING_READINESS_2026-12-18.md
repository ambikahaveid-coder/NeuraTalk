# NeuraTalk — Staging Deployment Package (prepared, NOT deployed)

Date: 18 Dec 2026 · Branch: `aws-target-account-migration` · Base commit: `0b3e0bb` + uncommitted working-tree changes.
Status: **prepared only.** Nothing has been committed, pushed, built into an APK or deployed. Every step below needs the owner's separate approval.

Verification labels used: VERIFIED · FIXED AND TESTED · NEEDS INVESTIGATION · NOT TESTED · BLOCKED.
"Local" means one Windows machine with local Postgres 17, local Redis, a dead LiveKit address and all real providers switched off.

---

## 1. What this release contains

| Area | Change | Local status |
|---|---|---|
| Ghost ringing | Ring stops on hang-up/cancel/answer elsewhere; dead rings never re-delivered; Redis unreadable → ring held back (fail closed) | FIXED AND TESTED (local, 2 servers) |
| Stream login | No login token in any stream URL. All 4 streams (calls, personal chats, business messages, business inbox) use a 30-second single-use ticket bound to user + session + stream | FIXED AND TESTED (local + browser) |
| Stream limit | Max open streams per user (default 5), shared across servers through Redis | FIXED AND TESTED (local, 2 servers) |
| Accept vs hang-up race | Call record changes are now compare-and-set; loser of the race gets 409 `CALL_ENDED` | FIXED AND TESTED (local, 16 races) |
| Joining an ended call | LiveKit webhook removes anyone who joins a room of an ended call and closes the room | FIXED AND TESTED (local, signed webhook); NOT TESTED against real LiveKit |
| LiveKit webhooks | **Existing production bug fixed:** LiveKit sends `application/webhook+json`; the server never read that body, so every real webhook was rejected | FIXED AND TESTED (local) |
| Speech safety | Odia/Italian/Dutch (and unknown codes) never reach any voice provider; text is shown instead | FIXED AND TESTED (unit + local) |
| ElevenLabs admin routes | 5 routes (incl. delete a voice) were open to any signed-in user; now super-admin only | FIXED AND TESTED (unit) |
| Cloud safety guard | `NEURATALK_ENV=local/test/staging` refuses LiveKit hosts that are not explicitly allowed | FIXED AND TESTED (unit + local) |
| Call language | `users.call_language` column (migration 0013), separate from chat language | VERIFIED on disposable DBs |

Pricing and billing rules: **unchanged.**

---

## 2. Staging infrastructure requirements

Staging must be **fully separate** from production. Nothing may be shared.

- **Database:** its own Postgres (never the production RDS). Fresh or restored from an anonymised snapshot, never live customer data.
- **Redis:** its own Redis/Valkey. Do not use the production cluster or a database number on it.
- **LiveKit:** its own LiveKit project with its own keys. Never the production project.
- **App instances:** at least **2**. Several features (ring stop, stream limit, tickets) are only meaningful with 2+ instances.
- **Load balancer:**
  - idle timeout **≥ 60 s** (streams send a heartbeat every 25 s)
  - no sticky sessions needed
  - no response buffering on `/api/*/stream` paths
- **Providers:** test/sandbox keys only, or leave them empty. No real SMS, OTP, payment, PSTN or push to real customers.
- **Push (FCM):** a separate Firebase project, or leave it empty.

## 3. Environment variables (new or changed)

| Variable | Staging value | Meaning |
|---|---|---|
| `NEURATALK_ENV` | `staging` | Turns on the cloud safety guard |
| `LIVEKIT_ALLOWED_HOSTS` | staging LiveKit host only, e.g. `neuratalk-staging-xxxx.livekit.cloud` | Without this, staging refuses LiveKit (treated as not configured) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | staging project only | |
| `SSE_MAX_CONNECTIONS_PER_USER` | `5` (default) | Open streams per user |
| `SSE_TICKET_TTL_SECONDS` | `30` (default) | Ticket lifetime |
| `SSE_LEGACY_QUERY_TOKEN` | **unset** | Set to `allow` only as an emergency rollback; it re-enables `?auth=` tokens in URLs (old behaviour). Replaces the earlier name `SSE_INCOMING_QUERY_TOKEN` |
| `SPEECH_VERIFIED_EXTRA_LANGUAGES` | **unset** | Comma list (or/it/nl) to allow voice later, only after real-voice verification |

Production note: when `NEURATALK_ENV` is `production` or unset, the guard adds no restriction. For production, set `NEURATALK_ENV=production` explicitly.

## 4. LiveKit webhook

In the **staging** LiveKit project, set the webhook URL to:
`https://<staging-host>/api/calls/livekit-webhook`
signed with the staging API key. Without it, the "remove joins into ended calls" protection does not work.
**Production check (read-only):** confirm whether a webhook is configured in the production LiveKit project. Until this fix ships, every production webhook was being rejected (see §1).

## 5. Deployment order

1. **Database (0013).** The server runs `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "call_language" text` itself at startup. Running `migrations/0013_users_call_language.sql` beforehand is optional and safe. It is idempotent, nullable, has no default and no backfill, and old app versions keep working with it.
2. **Server.** Rolling deploy, at least 2 instances.
   - Old web pages still holding `?auth=` stream URLs will get 401 and must reload. The new web reconnects using tickets.
   - Flutter already uses headers, so it is unaffected.
3. **Web.** Deploy right after the server. New web needs the server's `/api/realtime/stream-ticket`; old web on a new server only loses streams until a reload.
4. **Flutter.** These changes need a new app build (not done):
   - Listen button hidden for or/it/nl
   - "This call has ended." message
   - lock-screen accept no longer loses another queued call

   Older app versions keep working.

## 6. Health checks and logging

- `GET /api/health` → 200 on every instance.
- Log lines to watch:
  - `LiveKit target refused` (guard; should **never** appear in staging when configured correctly)
  - `join into ended call <id> refused`
  - `CALL_UPDATE_CONFLICT`
  - 429 on stream endpoints
  - `TTS_UNAVAILABLE`
- Logs never contain tickets, tokens or keys (only host names).

## 7. Staging smoke tests (after deploy, with test accounts only)

1. Sign in on web; open Chats, Business messages, Business inbox, and Calls. Browser dev-tools: every stream URL has `?ticket=` and **no** `auth=`.
2. Paste an old `...stream?auth=<token>` URL → 401.
3. A calls B (two test accounts, two devices). B rings. A hangs up → B stops ringing within ~2 s, on whichever instance B is connected to.
4. B accepts at the same moment A hangs up (repeat 10×) → each call ends up either connected or "This call has ended.", never half-connected.
5. Open 6 tabs as one user → the 6th stream gets 429.
6. Stop one instance during a call → client reconnects with a new ticket.
7. Chat in Odia/Italian/Dutch → text shown, no Listen button, `/api/audio/speech` returns 422.
8. Join a room using an old pass after the call ended → removed within seconds (needs webhook, §4).
9. `/api/voice/elevenlabs/voices` as a normal user → 403.
10. Billing: one 2-minute AI call → exactly one deduction; hang up twice → still one.

## 8. Security checks before staging sign-off

- [ ] Staging `.env` has no production DB URL, Redis URL, LiveKit keys or provider keys.
- [ ] `NEURATALK_ENV=staging` and `LIVEKIT_ALLOWED_HOSTS` names only the staging host.
- [ ] `SSE_LEGACY_QUERY_TOKEN` unset.
- [ ] LiveKit webhook signed and pointing at staging.
- [ ] No real phone numbers or customers in staging data.

## 9. Rollback plan

| Problem | Action |
|---|---|
| Streams fail for old clients | Set `SSE_LEGACY_QUERY_TOKEN=allow` and restart (temporary; tokens in URLs come back) |
| Any serious regression | Redeploy the previous server image + web build. Leave the `call_language` column; older code ignores it |
| Column must be removed | Only after the old version is back: `ALTER TABLE "users" DROP COLUMN IF EXISTS "call_language";` (rollback and re-apply VERIFIED on a disposable DB) |
| Guard blocks LiveKit by mistake | Fix `LIVEKIT_ALLOWED_HOSTS`, or unset `NEURATALK_ENV` (removes the guard) |

## 10. Production migration: read-only checklist (do not execute without approval)

1. Read-only: `SELECT column_name FROM information_schema.columns WHERE table_name='users' AND column_name='call_language';` to see whether it is already present.
2. Read-only: `SELECT count(*) FROM users;` and check the DB size and a recent snapshot time.
3. Take a manual RDS snapshot first (needs approval).
4. ADD COLUMN with no default is metadata-only in Postgres 11+ (instant, brief lock). Run it outside peak hours anyway.
5. Afterwards: column nullable, row count unchanged, `/api/health` OK.

## 11. Credential rotation (recommendation only, nothing rotated)

- `tmp/e2e-env/.env` and the local `.env` contain **real cloud LiveKit keys** (the `*.livekit.cloud` project named in those files). Local tests on 17 Dec likely created about 7 rooms there (see final report).
  - **Recommend:** rotate that LiveKit API key/secret, or confirm the project is dev-only.
  - Remove the cloud keys from both local files and use a local/dev LiveKit.
- The same local files hold real OpenAI, Azure Speech/Translator, Deepgram, ElevenLabs, Sarvam, MSG91 and Firebase service-account credentials in plain text.
  - **Recommend:** rotate any that are production keys.
  - Keep local files on sandbox keys only.

## 12. Manual Android device test plan (needs approval and two phones)

Use a fresh build from this branch (not built), two test accounts, and staging only.
1. Locked phone rings → caller hangs up → ringing stops, no missed-call ghost.
2. Lock-screen Accept after the caller already hung up → "This call has ended.", the app is not stuck.
3. Two calls arrive close together; accept the 2nd from the lock screen → the 1st is not lost.
4. Chat language Odia → no Listen button; Telugu → Listen works.
5. Kill the app during a call and reopen → no ghost ring.
6. Airplane mode for 30 s during a chat → messages resume.

## 13. Real-voice verification plan for 20 languages (needs approval, uses paid providers)

For each of the 20 voice languages: synthesize two fixed sentences with the production TTS path in **staging**. A native speaker scores intelligibility (1–5). Record the provider, voice and cost.
Only after or/it/nl each pass with a native speaker, add them to `SPEECH_VERIFIED_EXTRA_LANGUAGES`.
