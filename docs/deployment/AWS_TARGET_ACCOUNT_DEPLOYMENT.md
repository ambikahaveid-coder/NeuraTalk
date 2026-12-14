# NeuraTalk target AWS account deployment

The target-account stack is defined in `infra/aws/target-account-stack.yaml`. It creates a new, empty PostgreSQL database in `ap-south-1`; it does not copy data from Neon or the old AWS account.

## Bootstrap the AWS stack

1. Sign in to AWS account `775221584814` and select **Asia Pacific (Mumbai) `ap-south-1`**.
2. Open **CloudFormation** and choose **Create stack → With new resources (standard)**.
3. Choose **Upload a template file** and select `infra/aws/target-account-stack.yaml`.
4. Set the stack name to `neuratalk-target`. Leave the database and cache defaults unchanged.
5. On the permissions page, acknowledge the named IAM resources (`CAPABILITY_NAMED_IAM`), then create the stack.
6. Wait for `CREATE_COMPLETE`. If creation fails, use the CloudFormation Events error; do not retry by creating a second stack with the same resource names.

This provisions a single-AZ ECS/Fargate app foundation, private RDS PostgreSQL and Valkey, private S3 storage, Secrets Manager entries, and a GitHub OIDC deployment role restricted to this repository's `aws-target-account-migration` branch.

## Deploy the application

The workflow file must first be present on the repository's default branch. Merge the target-only changes with a commit subject containing `[target-account-migration]`; the old production deploy job explicitly skips that marked push. Then run **GitHub → Actions → Deploy NeuraTalk to target AWS account** from the dedicated `aws-target-account-migration` branch and explicitly enable `confirm_deploy`. The workflow runs checks, builds separate application and database-migration images, initializes the blank schema and least-privilege app DB role, then deploys one ECS task and checks `/api/health` and `/readyz`.

Do not push directly to `neuratalk-clean-release` or omit the marker from the merge subject. The target workflow does not modify DNS.

## Before production use

- The load balancer currently serves HTTP only. Keep the ALB URL for staging/health verification; configure TLS and separately approve any DNS cutover before production use.
- Firebase Admin, LiveKit, and other provider credentials are not fabricated or copied from the old account. Their dependent login/calling features need valid provider secrets configured securely before they can work.
- AWS Free Plan credits are finite and are not a hard spend cap. The managed resources continue to incur usage while running; monitor billing and stop resources before credits expire if ongoing spend is not approved.
