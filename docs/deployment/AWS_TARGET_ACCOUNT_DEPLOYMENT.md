# NeuraTalk target AWS account deployment

Live since 2026-12-17: **https://neuratalk.in** runs from AWS account `775221584814` ("Escape Velocity"), region **Sydney `ap-southeast-2`**.

The account is an AWS-managed project. Its organization policy blocks every region except `ap-southeast-2`, so Mumbai cannot be used unless the project's region is changed in AWS Settings. The account is on the AWS Free Plan: RDS backups are limited to 1 day, and the CodeBuild concurrency quota is 0.

## Sign in

```
aws login --profile neuratalk-target --region ap-southeast-2
```

The browser opens. Choose **Escape Velocity → Sign in**. The session expires after a few hours; run the command again when the CLI reports `signin:CreateOAuth2Token`.

## What is where

| Piece | Location |
|---|---|
| Infrastructure | CloudFormation stack `neuratalk-target`, from `infra/aws/target-account-stack.yaml`. It holds the VPC, ALB, ECS cluster, RDS PostgreSQL, Valkey, S3, ECR and the IAM roles. |
| HTTPS | ACM certificate for `neuratalk.in` and `www.neuratalk.in`, passed in as the stack parameter `CertificateArn`. HTTP redirects to HTTPS. |
| DNS | Hostinger. `www` is a CNAME to the ALB, `@` is an ALIAS to the ALB, and two `_…` CNAMEs validate the ACM certificate. Keep all four. |
| Provider keys | Secrets Manager `neuratalk-target/PROVIDERS` (JSON), injected key by key into the app task. |
| Build-time web config | Secrets Manager `neuratalk-target/BUILD_VITE`. |
| Images | Built by GitHub Actions `build-aws-target-images.yml` on push to `aws-target-account-migration`, then pushed to ECR `neuratalk-target:<commit sha>`. |

## Deploy a new version

1. Push to `aws-target-account-migration` on `origin`, then wait for **Build images for target AWS account** to succeed.
2. Run:
   ```
   IMAGE_TAG=<full commit sha> PUBLIC_BASE_URL=https://neuratalk.in node scripts/aws-target-deploy.cjs
   ```
   This runs the schema migration task and updates the ECS service. It then checks `/api/health` and `/readyz`. Add `--skip-migrate` to skip the migration.

To change a provider key, update `neuratalk-target/PROVIDERS` and redeploy. Tasks read secrets only when they start.

## Known gaps

- The database started **empty** on 2026-12-17. Users, chats and payments from the old account (`132597215158`, locked since 2 Dec 2026) were not copied.
- `deploy-prod.yml` (push to `neuratalk-clean-release`) still targets the old account and will fail. Do not rely on it.
- `/readyz` reports `degraded` only because MSG91 is not configured, which is by choice.
- The data is in Australia, not India. The privacy and policy pages that say "stored in India / Mumbai" need updating.
