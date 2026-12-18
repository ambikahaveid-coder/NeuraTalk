#!/usr/bin/env node
// Deploys locally built images to the target AWS account stack (neuratalk-target).
//
// Prerequisites:
//   - `aws login --profile neuratalk-target --region <region>` has been done
//   - images built locally as neuratalk-local:app and neuratalk-local:migrate
//     (docker build --target runner / --target db-migrator)
//   - secret <stack>/PROVIDERS holds provider keys as a JSON object
//
// Usage: node scripts/aws-target-deploy.cjs [--skip-migrate]
// Env:   AWS_PROFILE (default neuratalk-target), AWS_REGION (default ap-southeast-2),
//        PUBLIC_BASE_URL (default http://<load balancer DNS>),
//        NT_STACK (default neuratalk-target = production). Any other value, e.g.
//        neuratalk-staging, deploys to that separate stack in staging mode:
//        NEURATALK_ENV=staging (LiveKit refused unless LIVEKIT_ALLOWED_HOSTS in
//        <stack>/PROVIDERS names it), 2 app instances, and IMAGE_TAG images are
//        read from the production image repository (same code, nothing copied).
"use strict";
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PROFILE = process.env.AWS_PROFILE || "neuratalk-target";
const REGION = process.env.AWS_REGION || "ap-southeast-2";
const PROD_STACK = "neuratalk-target";
const STACK = process.env.NT_STACK || PROD_STACK;
const STAGING = STACK !== PROD_STACK;
const CLUSTER = STACK;
const SERVICE = STACK;
const FAMILY = STACK;
const DESIRED_COUNT = STAGING ? "2" : "1";
const skipMigrate = process.argv.includes("--skip-migrate");

function aws(args, { json = true, input } = {}) {
  const out = execFileSync(
    "aws",
    [...args, "--profile", PROFILE, "--region", REGION, ...(json ? ["--output", "json"] : [])],
    { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "inherit"] },
  );
  return json && out.trim() ? JSON.parse(out) : out;
}
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: "inherit", ...opts });
}
function tmpJson(name, value) {
  const file = path.join(os.tmpdir(), `neuratalk-${name}-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(value));
  return `file://${file.replace(/\\/g, "/")}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const stack = aws(["cloudformation", "describe-stacks", "--stack-name", STACK]).Stacks[0];
  const o = Object.fromEntries(stack.Outputs.map((x) => [x.OutputKey, x.OutputValue]));
  const providers = aws(["secretsmanager", "describe-secret", "--secret-id", `${STACK}/PROVIDERS`]);
  const providerKeys = Object.keys(
    JSON.parse(aws(["secretsmanager", "get-secret-value", "--secret-id", providers.ARN]).SecretString),
  );
  if (STAGING && !providerKeys.includes("LIVEKIT_ALLOWED_HOSTS")) {
    throw new Error(`${STACK}/PROVIDERS must contain LIVEKIT_ALLOWED_HOSTS naming the staging LiveKit host only.`);
  }
  console.log(`Target stack: ${STACK}${STAGING ? " (STAGING)" : " (PRODUCTION)"}`);
  const baseUrl = process.env.PUBLIC_BASE_URL || `http://${o.LoadBalancerDnsName}`;
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  // IMAGE_TAG: use images already in ECR (built by the GitHub workflow
  // build-aws-target-images.yml) instead of pushing local ones.
  const prebuilt = process.env.IMAGE_TAG;
  const tag = prebuilt || `${sha.slice(0, 12)}-${Date.now()}`;
  if (STAGING && !prebuilt) throw new Error("Staging deploys use IMAGE_TAG (images built by GitHub into the production repository).");

  // The task execution role must be able to read the provider secret.
  const execRoleName = o.TaskExecutionRoleArn.split("/").pop();
  aws(
    [
      "iam", "put-role-policy", "--role-name", execRoleName, "--policy-name", "ReadNeuraTalkProviderSecret",
      "--policy-document",
      tmpJson("policy", {
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: providers.ARN }],
      }),
    ],
    { json: false },
  );

  // Staging runs the exact images GitHub built into the production repository.
  const repoUri = STAGING ? o.EcrRepositoryUri.replace(/\/[^/]+$/, `/${PROD_STACK}`) : o.EcrRepositoryUri;
  if (prebuilt) {
    console.log(`\n== Using prebuilt images ${repoUri}:${tag}`);
    aws(["ecr", "describe-images", "--repository-name", PROD_STACK, "--image-ids", `imageTag=${tag}`, `imageTag=${tag}-migrate`]);
  } else {
    console.log(`\n== Pushing images ${o.EcrRepositoryUri}:${tag}`);
    const registry = o.EcrRepositoryUri.split("/")[0];
    const password = aws(["ecr", "get-login-password"], { json: false }).trim();
    run("docker", ["login", "--username", "AWS", "--password-stdin", registry], { input: password, stdio: ["pipe", "inherit", "inherit"] });
    run("docker", ["tag", "neuratalk-local:app", `${o.EcrRepositoryUri}:${tag}`]);
    run("docker", ["tag", "neuratalk-local:migrate", `${o.EcrRepositoryUri}:${tag}-migrate`]);
    run("docker", ["push", `${o.EcrRepositoryUri}:${tag}`]);
    run("docker", ["push", `${o.EcrRepositoryUri}:${tag}-migrate`]);
  }

  const network = {
    awsvpcConfiguration: {
      subnets: o.PublicSubnetIds.split(","),
      securityGroups: [o.AppSecurityGroupId],
      assignPublicIp: "ENABLED",
    },
  };
  const logs = (prefix) => ({
    logDriver: "awslogs",
    options: { "awslogs-group": o.AppLogGroupName, "awslogs-region": REGION, "awslogs-stream-prefix": prefix },
  });

  if (!skipMigrate) {
    console.log("\n== Running database schema migration");
    const migrateDef = aws([
      "ecs", "register-task-definition", "--cli-input-json",
      tmpJson("migrate-td", {
        family: `${FAMILY}-migrate`,
        networkMode: "awsvpc",
        requiresCompatibilities: ["FARGATE"],
        cpu: "1024",
        memory: "2048",
        executionRoleArn: o.TaskExecutionRoleArn,
        taskRoleArn: o.TaskRoleArn,
        containerDefinitions: [{
          name: "neuratalk",
          image: `${repoUri}:${tag}-migrate`,
          essential: true,
          environment: [{ name: "APP_DATABASE_USER", value: "neuratalk_app" }],
          secrets: [
            { name: "DATABASE_URL", valueFrom: `${o.DatabaseAdminUrlSecretArn}:url::` },
            { name: "APP_DATABASE_PASSWORD", valueFrom: `${o.AppDatabaseCredentialsSecretArn}:password::` },
            { name: "REDIS_URL", valueFrom: `${o.RedisUrlSecretArn}:url::` },
            { name: "SESSION_SECRET", valueFrom: o.SessionSecretArn },
          ],
          logConfiguration: logs("migration"),
        }],
      }),
    ]).taskDefinition.taskDefinitionArn;
    const task = aws([
      "ecs", "run-task", "--cluster", CLUSTER, "--launch-type", "FARGATE",
      "--task-definition", migrateDef, "--network-configuration", tmpJson("net", network),
    ]).tasks[0].taskArn;
    for (;;) {
      const t = aws(["ecs", "describe-tasks", "--cluster", CLUSTER, "--tasks", task]).tasks[0];
      if (t.lastStatus === "STOPPED") {
        const code = t.containers.find((c) => c.name === "neuratalk")?.exitCode;
        if (code !== 0) throw new Error(`Migration failed (exit ${code}, ${t.stoppedReason}). See log group ${o.AppLogGroupName}, prefix migration.`);
        console.log("Migration finished OK");
        break;
      }
      process.stdout.write(`  migration ${t.lastStatus}...\n`);
      await sleep(15000);
    }
  }

  console.log("\n== Deploying application");
  const env = {
    NODE_ENV: "production",
    NEURATALK_ENV: STAGING ? "staging" : "production",
    PORT: "5000",
    AWS_REGION: REGION,
    APP_BASE_URL: baseUrl,
    BASE_URL: baseUrl,
    FRONTEND_URL: baseUrl,
    ALLOWED_ORIGINS: baseUrl,
    ENABLE_STARTUP_SEEDING: "true",
    REDIS_REQUIRED_STARTUP: "true",
    OBJECT_STORAGE_S3_BUCKET: o.ObjectStorageBucketName,
    OBJECT_STORAGE_S3_REGION: REGION,
  };
  const appDef = aws([
    "ecs", "register-task-definition", "--cli-input-json",
    tmpJson("app-td", {
      family: FAMILY,
      networkMode: "awsvpc",
      requiresCompatibilities: ["FARGATE"],
      cpu: "1024",
      memory: "2048",
      executionRoleArn: o.TaskExecutionRoleArn,
      taskRoleArn: o.TaskRoleArn,
      containerDefinitions: [{
        name: "neuratalk",
        image: `${repoUri}:${tag}`,
        essential: true,
        portMappings: [{ containerPort: 5000, protocol: "tcp" }],
        environment: Object.entries(env).map(([name, value]) => ({ name, value })),
        secrets: [
          { name: "DATABASE_URL", valueFrom: `${o.DatabaseUrlSecretArn}:url::` },
          { name: "REDIS_URL", valueFrom: `${o.RedisUrlSecretArn}:url::` },
          { name: "SESSION_SECRET", valueFrom: o.SessionSecretArn },
          ...providerKeys.map((k) => ({ name: k, valueFrom: `${providers.ARN}:${k}::` })),
        ],
        logConfiguration: logs("app"),
        healthCheck: {
          command: ["CMD-SHELL", "wget -qO- http://localhost:5000/healthz >/dev/null || exit 1"],
          interval: 30, timeout: 10, retries: 3, startPeriod: 60,
        },
      }],
    }),
  ]).taskDefinition.taskDefinitionArn;

  const existing = aws(["ecs", "describe-services", "--cluster", CLUSTER, "--services", SERVICE]).services?.[0];
  if (existing?.status === "ACTIVE") {
    aws(["ecs", "update-service", "--cluster", CLUSTER, "--service", SERVICE, "--task-definition", appDef, "--desired-count", DESIRED_COUNT]);
  } else {
    aws([
      "ecs", "create-service", "--cluster", CLUSTER, "--service-name", SERVICE,
      "--task-definition", appDef, "--desired-count", DESIRED_COUNT, "--launch-type", "FARGATE",
      "--deployment-configuration", "maximumPercent=200,minimumHealthyPercent=100,deploymentCircuitBreaker={enable=true,rollback=true}",
      "--health-check-grace-period-seconds", "90",
      "--network-configuration", tmpJson("net", network),
      "--load-balancers", `targetGroupArn=${o.TargetGroupArn},containerName=neuratalk,containerPort=5000`,
    ]);
  }
  console.log("Waiting for the service to become stable...");
  aws(["ecs", "wait", "services-stable", "--cluster", CLUSTER, "--services", SERVICE], { json: false });

  const url = baseUrl;
  for (const p of ["/api/health", "/readyz"]) {
    const res = await fetch(url + p);
    console.log(`${p} -> ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  console.log(`\nDeployed ${sha} to ${url}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
