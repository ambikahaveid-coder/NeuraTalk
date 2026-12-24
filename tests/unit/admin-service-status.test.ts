import { describe, expect, it, vi } from "vitest";

const dbExecute = vi.fn(async () => ({ rows: [{ "?column?": 1 }] }));
vi.mock("../../server/db", () => ({ db: { execute: dbExecute } }));
const ping = vi.fn(async () => "PONG");
vi.mock("../../server/redis", () => ({ getRedisClient: () => ({ ping }) }));
vi.mock("../../server/role-middleware", () => ({ requireAuth: vi.fn(), requireRole: () => vi.fn() }));
vi.mock("../../server/observability", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
const liveKitHealthy = vi.fn(async () => true);
vi.mock("../../server/livekit-service", () => ({ isLiveKitConfigured: () => true, isLiveKitHealthy: liveKitHealthy }));
vi.mock("../../server/firebase-admin", () => ({ isFirebaseAdminConfigured: () => true }));
const msg91Healthy = vi.fn(async () => false);
vi.mock("../../server/msg91-service", () => ({ isMSG91Healthy: msg91Healthy }));

const { describeDatabaseHost, runServiceChecks } = await import("../../server/admin-service-status");

describe("admin service status", () => {
  it("names the real database host instead of a hard-coded 'Neon'", () => {
    expect(describeDatabaseHost("postgres://u:p@neuratalk-db.abc123.ap-southeast-2.rds.amazonaws.com:5432/app")).toBe("PostgreSQL on AWS RDS (ap-southeast-2)");
    expect(describeDatabaseHost("postgres://u:p@ep-x.ap-southeast-1.aws.neon.tech/db")).toBe("PostgreSQL on Neon");
    expect(describeDatabaseHost("postgres://u:p@localhost:54329/db")).toBe("PostgreSQL on this machine");
    expect(describeDatabaseHost("not a url")).toBe("PostgreSQL");
  });

  it("reports a provider whose key is set but whose check fails as NOT working (the old page said 'Working')", async () => {
    const saved = { ...process.env };
    process.env.MSG91_AUTH_KEY = "x";
    process.env.REDIS_URL = "redis://x";
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = "{}";
    delete process.env.OPENAI_API_KEY; delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
    delete process.env.AZURE_SPEECH_KEY; delete process.env.ELEVEN_LABS_API_KEY; delete process.env.ELEVENLABS_API_KEY;
    delete process.env.RAZORPAY_KEY_ID; delete process.env.RAZORPAY_KEY_SECRET; delete process.env.AZURE_TRANSLATOR_KEY;
    try {
      const checks = await runServiceChecks();
      const by = Object.fromEntries(checks.map((c) => [c.id, c]));
      expect(by.msg91.state).toBe("failing");
      expect(by.database.state).toBe("working");
      expect(by.redis.state).toBe("working");
      expect(by.livekit.state).toBe("working");
      expect(by.firebase.state).toBe("working");
      expect(by.openai.state).toBe("off");
      expect(by.razorpay.state).toBe("off");
      expect(by.azure_translator.state).toBe("off");
    } finally {
      process.env = saved;
    }
  });

  it("a database that does not answer is reported as failing, with the reason", async () => {
    dbExecute.mockRejectedValueOnce(new Error("connection refused"));
    const checks = await runServiceChecks();
    const db = checks.find((c) => c.id === "database")!;
    expect(db.state).toBe("failing");
    expect(db.detail).toContain("connection refused");
  });
});
