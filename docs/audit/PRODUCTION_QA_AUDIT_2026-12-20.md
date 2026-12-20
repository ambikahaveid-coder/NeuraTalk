# NeuraTalk: Production QA Audit, 20 Dec 2026

**Scope:** the whole product: web app, admin panels, business platform, chat, calls, credits, API/SDKs, security, dependencies and live site.
**Method:** an isolated local copy with a fresh database. All outside providers were switched off (no real SMS, payments, calls or AI). The suites were real end-to-end tests that drive the server API and, for the screens, a real browser. The live site was checked read-only from outside.
**Code tested:** 2ecdd59 (live) plus the fixes in 5ccbbd7 (local, not pushed).

Statuses: **PASS** tested and working · **FAIL** tested and broken · **BLOCKED** could not test (missing key or access) · **NOT TESTED** · **NEEDS REVIEW**.
Severity: **P0** critical · **P1** high · **P2** medium · **P3** low.

---

## A. Architecture (short)

| Part | Technology | Where |
|---|---|---|
| Server | Node 20, Express 4, TypeScript, Drizzle ORM | AWS ECS Fargate, Sydney (1 task), behind an AWS load balancer |
| Database | PostgreSQL | AWS RDS |
| Cache / live state | Redis (presence, call rings, rate limits, SSE tickets) | AWS |
| Files | S3-compatible storage with per-file access lists | AWS S3 |
| Web | React + Vite (site, NeuraTalk Web, company dashboard, super admin, partner panel) | same server |
| Apps | Flutter: customer app + Business app | Play Store |
| Calls | LiveKit Cloud (audio/video), own translator bot | LiveKit |
| AI | OpenAI / Azure / Sarvam / ElevenLabs (translation, speech, voices) | providers |
| Money | Wallets + credits; UPI + reference approved by admin; Razorpay built but **off** | — |
| SMS / OTP | MSG91 built but **off** (needs DLT) | — |

## B. Feature inventory (what was exercised)

Sign-in (phone OTP, passkeys, linked browsers, two-step PIN, session security) · chats 1:1 and groups (text, media, voice notes, stickers, polls, contacts, view-once, reactions, edit, search, disappearing) · channels, communities, status updates · guest chat without app · calls (1:1, group, conference, call links, call language, ringing over SSE across two servers) · business platform (signup, verification, templates, broadcasts, catalog, orders, forms, bots, AI assistant, groups, credits, GST invoices, enforcement and appeals, partners/white-label, ads) · Business API + SDKs (keys, limits, IP allowlist, safe retries, webhooks, OTP, per-customer private files) · super admin (users, companies, keys, payments, history, force logout, grievances, SIM binding).

## C–H. Test results

### Business platform: fresh database, all 36 suites
| Result | Detail |
|---|---|
| **1373 checks, 1367 PASS** | Identical before and after the dependency upgrade |
| 6 BLOCKED | All 6 are translation checks (no AI keys locally) |

Highlights: signup → credit (UTR) → admin approval → API key → template review → OTP / utility / marketing with PDFs and photos → customer app → ticks, replies, free 24 h answers, webhooks, exact wallet charges (t/176: 52/52). Tenant isolation 43/43, GST invoices 45/45, partners 57/57, API 49/49, enforcement 54/54.

### Consumer side
| Area | Suites | Result |
|---|---|---|
| Chat basics, features, extras | 52, 64, 70, 137, 142 | PASS (22, 15, 59, 17, 8) |
| Two-step PIN, stickers | 71 | PASS 37/37 |
| Channels, communities | 74, 75 | PASS 33/33, 34/34 |
| Media in chats and groups (access lists) | 09, 10 | PASS (others' files blocked) |
| Linked browsers, QR sign-in | 73 | PASS 22/22 |
| Session security | 79 | PASS 17/17 |
| Guest chat + free credit | 171 | PASS 34/34 |
| Live location, @usernames, call links, events | 134 | PASS 77/77 |
| Grievances, SIM binding | 130 | PASS 67/67 |
| Admin history, force logout, key rotation | 132 | PASS 32/32 |
| Status updates | 139 | 38 PASS, 1 BLOCKED (voice transcription needs AI) |
| 23 languages | 156 | 10 PASS, 4 BLOCKED (translation needs AI) |
| Voice note speech | 11 | BLOCKED (needs speech key) |
| App OTP bridge page | 17 | PASS 6/6 |

### Calls
| Check | Result |
|---|---|
| Ring reaches the callee over SSE | PASS (142–201 ms) |
| Ghost ringing, tickets, connection limits, two servers, Redis restart (159) | PASS 49/49 |
| Accept-vs-hang-up race ×16, ended-call room check (160) | PASS 31/31 |
| Call language rules (158) | PASS 41/41 |
| Free calls, block by id (86, 141) | PASS 6/6, 6/6 |
| Real audio/video quality, network drops, phones | **BLOCKED**: LiveKit is a dead address locally by design; needs a two-phone test |

### Admin web screens (real browser)
| Check | Result |
|---|---|
| Create/edit user, add minutes, create company, suspend + reactivate, API key and plan dialogs at 1366×768 and 1440×900 (151, 153) | PASS |
| Admin deletes a user (with confirm) | PASS |
| NeuraTalk Web: send a message, saved in DB | PASS |
| 3 old test steps (team popup, "Amit" chat, old DB column) | Stale tests, superseded; the same features pass in the newer steps |

### Money
| Check | Result |
|---|---|
| Credit by UPI + reference → admin approval → wallet | PASS |
| Per-message charges exact; free inside 24 h; refunds on failed SMS | PASS |
| Pay-first rules, free AI minutes, GST invoice numbering | PASS |
| Online payment (Razorpay) | **BLOCKED / not live**: off in production |

### Unit tests and build
| Check | Result |
|---|---|
| Unit tests | 1096/1096 PASS on the final run. One earlier run had 1 failure that did not repeat in 3 later runs (NEEDS REVIEW, likely timing) |
| TypeScript check | 0 errors |
| Production build | PASS |

## I. Security

New probe t/177 (29/29 after fixes):
- All 84 admin read routes refuse no-login and ordinary users.
- Another person can't read, post into, or search someone else's chat, or read their UPI id.
- Role escalation through the profile is ignored. A company signup can't take over an existing account.
- SQL/script/odd input never crashes the server, and tables stay intact. A 5 MB body is refused.
- Tampered and "alg none" tokens are refused. nosniff is set, there's no X-Powered-By, and CORS rejects random sites.

Live site (read-only): HTTPS forced, HSTS preload, strict CSP, X-Frame-Options, certificate valid to Jul 2027, admin 401 without login, no source maps. Secrets in git: none found (only public Firebase web keys and a Razorpay *key id*).

## J. Performance (local)

Chat send ≈ 30 ms, chat list ≈ 20 ms warm (2.4 s only on the first request after a restart), call ring over SSE 142–201 ms. No load test was rerun in this audit.

## K–M. Bugs found, cause, fix

| # | Sev | Bug | Root cause | Fix | Verified |
|---|---|---|---|---|---|
| 1 | **P1** | Anyone with no company could open **anyone's personal invoice** (name, amounts, GST) | `invoice.organizationId !== user.organizationId` is false when both are empty | One rule in `server/invoice-access.ts` | unit 6/6, probe: 403 for others, 200 for owner |
| 2 | **P1** (yesterday) | Template file was the same, public file for every customer | Template media is public | Per-customer private file (`headerMediaUrl`) | live in 2ecdd59, journey 52/52 |
| 3 | **P2** | A company admin with an empty company id could view and sign out any person with no company | Same empty-equals-empty check | Refuse when the admin's company is empty | probe: 403 |
| 4 | **P2** | Random **502** errors under traffic | Node closes idle connections at 5 s, the AWS load balancer keeps them 60 s | keepAliveTimeout 65 s, headersTimeout 66 s | code + AWS guidance; seen locally as ECONNRESET |
| 5 | **P2** | Known vulnerabilities in express, body-parser, path-to-regexp, ws, multer, undici (mostly denial of service) | Old versions | Upgraded within the same major versions | full fresh sweeps identical |
| 6 | **P2** | undici 8 needs Node ≥ 22.19 but the image runs Node 20 (8.14 crashed at start; 8.0.2 ran by luck) | Wrong major version for the runtime | undici 7.30.5 (supports Node 20) | server starts; calls + speech code compile |
| 7 | P3 | Conference call while already on a call returned 500 with a raw code | Missing error mapping | 409 "You're already on a call" | code (same as group calls) |
| 8 | P3 | Chat search answered short queries before the access check (no data leaked) | Order of checks | Access check first | probe: 403 |
| 9 | P3 | Admin transcript export path open to non-admins (their own calls only) | No role check | Admins only | probe |
| 10 | P3 | ElevenLabs "not set up" answered 500 | Error mapping | 503 | API sweep |
| 11 | Test harness | 45 test scripts pointed at localhost:5173 (another project); t/17 and t/73 opened pages there during this audit (read-only) | Old default | All moved to 5174 | reran 17 (6/6) and 73 (22/22) on 5174 |

## N. Regression after fixes

On a fresh database with the final code: business sweep 1373 checks (only the same 6 translation checks BLOCKED). Consumer suites as listed above. Suites 70, 71 and 141 failed once inside the long chain, from leftover rate-limit counters and signed-out test logins, and passed on their own (59/59, 37/37, 6/6). Other results: 159 49/49, 160 31/31, 175 26/26, 176 52/52, 177 29/29, SDK TypeScript 19/19, SDK Python 17/17. Suite 174 had 3 checks that depend on customer ids from a specific earlier run (test assumption); it was 41/41 on 19 Dec.

## O. Remaining risks

| Sev | Risk | Status |
|---|---|---|
| P1 | Real calls (audio, video, drops, own-voice) not verified on phones in this audit | BLOCKED: needs a two-phone test |
| P1 | Translation and speech not verified (no AI keys locally) | BLOCKED: verify on live with test accounts |
| P1 | Keys not rotated; one shared super-admin password; no staging | Open |
| P1 | Data in Sydney; no VAPT / ISO / SOC 2 | Open (blocks banks) |
| P2 | Online payments (Razorpay) and SMS (MSG91/DLT) off | Open: manual UPI approval works |
| P2 | Backups, alarms, autoscaling not rechecked: the AWS login expired during the audit | BLOCKED |
| P2 | 62 remaining dependency advisories (6 critical: build tools, Firebase/gRPC chain, vite, cross-spawn); drizzle-orm 0.39 → 0.45 needs its own test pass | Open |
| P3 | Times stored as `timestamp without time zone`: correct only while the DB runs in UTC (the local test DB in India time shows bubble times +5½ h) | NEEDS REVIEW: confirm prod DB timezone = UTC |
| P3 | Enterprise analytics export answers 501 "not built" | Open (honest) |
| P3 | One intermittent unit test failure (did not repeat) | NEEDS REVIEW |

## P. Production readiness

- **Web app, business platform, API/SDKs, admin:** ready for small and medium businesses. Everything that could be tested end to end passes, and the bugs found are fixed (fixes need a deploy).
- **Calls and translation:** working in code and in the two-server tests. They still need a real-phone test before any big promise.
- **Banks and large enterprises:** **not ready.** Reasons: India data location, security certification, key rotation, staging, uptime/SLA.
