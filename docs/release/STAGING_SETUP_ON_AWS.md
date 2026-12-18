# Creating staging on the AWS account (separate from production)

Prepared 18 Dec 2026. **Nothing here has been run yet.** Each step creates paid resources or needs the owner, and is listed with who does it.

Staging is a **second copy of the production stack** in the same AWS account (775221584814, Sydney). It shares nothing with production except the read-only image repository, so it runs exactly the code GitHub built.

**Separate in staging:**
- VPC
- Postgres
- Valkey
- Load balancer
- Bucket
- Secrets
- IAM roles
- LiveKit project
- Domain

**Expected extra cost:** about the same as production, roughly ₹4–6k a month, a bit more with 2 app tasks. To stop paying, delete the stack (step 8).

## What changed in the code to allow this

**`infra/aws/target-account-stack.yaml`**
- New parameters: `NamePrefix`, `IamRolePrefix`, `BucketPrefix`, `CreateGitHubDeployAccess`.
- With the defaults, every production name resolves exactly as before. This was checked by substituting the defaults back in and diffing against the old file: only additions.
- The GitHub OIDC provider is one per account, so staging sets `CreateGitHubDeployAccess=false`.

**`scripts/aws-target-deploy.cjs`**
- `NT_STACK=neuratalk-staging` switches to staging mode. In staging mode it:
  - sets `NEURATALK_ENV=staging`
  - runs 2 app tasks
  - refuses to start without `LIVEKIT_ALLOWED_HOSTS`
  - uses only `IMAGE_TAG` images from the production repository
- Without `NT_STACK`, production behaves as before, except that `NEURATALK_ENV=production` is now set explicitly. The guard treats that the same as unset.

**`flutter_app/lib/services/api_service.dart`**
- The server address can be set at build time: `--dart-define=API_BASE_URL=...`.
- With no define, it is `https://neuratalk.in` as before.

## Steps

| # | Who | Step |
|---|---|---|
| 1 | Owner | Create a **new LiveKit project** named e.g. `neuratalk-staging`. Copy its URL, API key and secret. Never reuse the production project. |
| 2 | Owner | `aws login --profile neuratalk-target --region ap-southeast-2` (click Escape Velocity → Sign in in Chrome). |
| 3 | Claude | `aws acm request-certificate --domain-name staging.neuratalk.in --validation-method DNS --profile neuratalk-target --region ap-southeast-2`, then print the validation CNAME. |
| 4 | Owner | Add that validation CNAME at Hostinger. Wait until the certificate shows ISSUED. |
| 5 | Claude | Create secret `neuratalk-staging/PROVIDERS` (details below). |
| 6 | Claude | Create the stack (command below), about 15–20 minutes. |
| 7 | Owner | At Hostinger add CNAME `staging` → the staging load balancer DNS name (Claude prints it). |
| 8 | Claude | Deploy: `NT_STACK=neuratalk-staging IMAGE_TAG=<commit sha> PUBLIC_BASE_URL=https://staging.neuratalk.in node scripts/aws-target-deploy.cjs`. In the staging LiveKit project, set the webhook to `https://staging.neuratalk.in/api/calls/livekit-webhook`. |
| 9 | Claude | Build a staging APK: `flutter build apk --release --flavor customer --dart-define=API_BASE_URL=https://staging.neuratalk.in`. |
| 10 | Both | Run the smoke tests in `STAGING_READINESS_2026-12-18.md` §7, then the two-phone plan in the principal audit §12. |

**Step 5 secret contents:**
- The staging LiveKit keys.
- `LIVEKIT_ALLOWED_HOSTS=<staging livekit host>`.
- Test/sandbox provider keys, or new keys created only for staging.
- Never the production values.

**Step 6 command:**

```
aws cloudformation deploy --profile neuratalk-target --region ap-southeast-2 \
  --template-file infra/aws/target-account-stack.yaml --stack-name neuratalk-staging \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides NamePrefix=neuratalk-staging IamRolePrefix=NeuraTalkStaging \
    BucketPrefix=neuratalk-staging-objects CreateGitHubDeployAccess=false \
    CertificateArn=<arn from step 3>
```

**Deleting staging:** `aws cloudformation delete-stack --stack-name neuratalk-staging`. The bucket must be emptied first. The database takes a final snapshot unless that is turned off.

## Cautions

- **The staging APK has the same package name as the real app.** Installing it replaces the real NeuraTalk on that phone. Use dedicated test phones, or ask for a separate staging package name first.
- **Free Plan limits on this account:**
  - RDS backups are limited to 1 day.
  - CodeBuild quota is 0, which doesn't matter because GitHub builds the images.
  - A second RDS instance and cache may use up the free-plan credits sooner.
- **Never copy production data into staging.** Use test accounts only.
