# NeuraTalk — Production Release Plan (BLOCKED, not executed)

Date: 18 Dec 2026 · Branch `aws-target-account-migration` · Release commit: `<RELEASE_SHA>` (`git rev-parse HEAD` after the release commit).
Production today:
- AWS account 775221584814, region ap-southeast-2 (Sydney)
- stack/cluster/service `neuratalk-target`, 1 Fargate task
- `https://neuratalk.in`

**Status: BLOCKED.** Nothing in this document has been run. It needs the owner's explicit final approval after every gate in §1 is closed.

## 1. Gates (all must be closed)

| # | Gate | Status |
|---|---|---|
| 1 | New credentials supplied and configured by the administrator (§2) | OPEN |
| 2 | Credentials that were in plaintext local `.env` files rotated/revoked. **Production's secret `neuratalk-target/PROVIDERS` was copied from that same local `.env`**, so those keys are production keys | OPEN |
| 3 | Production secret destinations verified (correct ARNs, no staging/local values) | OPEN |
| 4 | Production LiveKit project and webhook verified (URL `https://neuratalk.in/api/calls/livekit-webhook`, signed with the new key) | OPEN |
| 5 | Staging verification complete. **No staging environment exists yet** (see STAGING_READINESS_2026-12-18.md) | OPEN |
| 6 | Migration 0013 reviewed: additive, nullable, no default, idempotent. Verified on disposable DBs | DONE (local) |
| 7 | Backup and rollback documented (§5, §6) | DONE |
| 8 | Release versions identified: server/web = release commit; app = 2.0.13+37 | DONE |
| 9 | APK decision documented: new APKs required | DONE |
| 10 | No unresolved critical security issue. Open: credential exposure (gate 2) | OPEN |

## 2. Credentials the administrator must supply (names only)

| Provider | Variables |
|---|---|
| LiveKit (new project or rotated key) | `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_DOMAIN` |
| OpenAI | `OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_API_KEY` (`AI_INTEGRATIONS_OPENAI_BASE_URL` if used) |
| Azure Speech / Translator | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`, `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION` |
| Deepgram | `DEEPGRAM_API_KEY` |
| ElevenLabs | `ELEVENLABS_API_KEY` (same value as legacy `ELEVEN_LABS_API_KEY`), `ELEVENLABS_VOICE_ID` |
| Sarvam | `SARVAM_API_KEY` |
| MSG91 | `MSG91_AUTH_KEY`, `MSG91_VOICE_CALLER_ID` |
| Firebase | `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_PROJECT_ID` (the `VITE_FIREBASE_*` web config is public by design, no rotation needed) |
| App | `SESSION_SECRET` (rotating it logs everyone out; plan for that), `SUPER_ADMIN_SECRET` |
| Postgres / Redis | Production values live only in AWS Secrets Manager (`DatabaseUrlSecretArn`, `RedisUrlSecretArn`). Not in any local file. No rotation needed unless exposed |
| Old/unused, revoke | `UPSTASH_REDIS_REST_TOKEN` and the Upstash `REDIS_URL` (old Redis); the Neon `DATABASE_URL` (old DB); `TWILIO_AUTH_TOKEN` (in `server/.env`) |
| AWS | No long-lived AWS keys found locally. GitHub uses OIDC role `NeuraTalkTargetDeployRole`. Nothing to rotate |

After rotation, remove every real key from local `.env`, `server/.env` and `tmp/e2e-env/.env`.

## 3. Deploy commands (after approval; the owner signs in to AWS first)

```bash
# 0. Images: built automatically by GitHub (build-aws-target-images.yml) when the branch is pushed.
#    Confirm the run for <RELEASE_SHA> is green and both tags exist:
aws ecr describe-images --profile neuratalk-target --region ap-southeast-2 \
  --repository-name neuratalk-target --image-ids imageTag=<RELEASE_SHA> imageTag=<RELEASE_SHA>-migrate

# 1. Backup: manual RDS snapshot (Free Plan keeps automated backups for 1 day only)
aws rds create-db-snapshot --profile neuratalk-target --region ap-southeast-2 \
  --db-instance-identifier <prod-db-id> --db-snapshot-identifier neuratalk-pre-<RELEASE_SHA:0:12>

# 2. Record the current task definition for rollback
aws ecs describe-services --profile neuratalk-target --region ap-southeast-2 \
  --cluster neuratalk-target --services neuratalk-target --query 'services[0].taskDefinition'

# 3. Deploy (runs the migrator, then rolls the service)
aws login --profile neuratalk-target --region ap-southeast-2
IMAGE_TAG=<RELEASE_SHA> PUBLIC_BASE_URL=https://neuratalk.in node scripts/aws-target-deploy.cjs
```

The migrator applies nothing destructive. The app itself runs `ALTER TABLE users ADD COLUMN IF NOT EXISTS call_language text` at startup; this is metadata-only on Postgres 11+.

Recommended before deploying: add `NEURATALK_ENV=production` to the task environment so the guard's mode is explicit. When unset it behaves the same.

## 4. Expected impact

- About 1–3 minutes of rolling replacement. With 1 task, open streams and calls in progress will drop and reconnect.
- Web pages opened before the deploy will lose live updates until they are reloaded: the old `?auth=` URLs now get 401. Emergency switch: `SSE_LEGACY_QUERY_TOKEN=allow`.
- App 2.0.12 keeps working. 2.0.13 adds the fixes described in the release notes.
- LiveKit webhooks start being accepted for the first time (`application/webhook+json` fix). Expect new log lines for room/participant events.

## 5. Health checks after deploy

1. `curl -s https://neuratalk.in/api/health` returns 200, and `curl -s https://neuratalk.in/readyz` returns ready.
2. CloudWatch, log group of the stack, prefix `app`: no `LiveKit target refused`, no crash loop, `ECS services-stable` reached.
3. Two **test** accounts:
   - sign in on the web
   - every stream URL has `?ticket=`
   - a call between the two rings and stops on hang-up
   - Odia chat has no Listen button
4. LiveKit dashboard → webhooks: deliveries return 200.

## 6. Rollback

```bash
# App: point the service back at the previous task definition recorded in step 2
aws ecs update-service --profile neuratalk-target --region ap-southeast-2 \
  --cluster neuratalk-target --service neuratalk-target --task-definition <previous-task-def-arn>
aws ecs wait services-stable --profile neuratalk-target --region ap-southeast-2 \
  --cluster neuratalk-target --services neuratalk-target
```

- Database: no rollback needed. The previous version ignores `users.call_language`. Drop it only if truly required, and only after the old version is serving: `ALTER TABLE "users" DROP COLUMN IF EXISTS "call_language";`
- Streams only: set `SSE_LEGACY_QUERY_TOKEN=allow` in the task environment and redeploy the same image.
- App: users can stay on 2.0.12. If 2.0.13 has a fault, stop distributing it; 2.0.12 remains compatible.
