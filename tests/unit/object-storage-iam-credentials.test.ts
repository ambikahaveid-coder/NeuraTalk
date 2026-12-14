import { afterEach, describe, expect, it, vi } from "vitest";
import { isObjectStorageConfigured } from "../../server/ai_integrations/object_storage/objectStorage";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isObjectStorageConfigured", () => {
  it("accepts ECS task-role credentials without static S3 keys", () => {
    vi.stubEnv("OBJECT_STORAGE_S3_BUCKET", "neuratalk-test-bucket");
    vi.stubEnv("OBJECT_STORAGE_S3_REGION", "ap-south-1");
    vi.stubEnv("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "/v2/credentials/example");
    vi.stubEnv("OBJECT_STORAGE_S3_ACCESS_KEY", "");
    vi.stubEnv("OBJECT_STORAGE_S3_SECRET", "");

    expect(isObjectStorageConfigured()).toBe(true);
  });

  it("does not treat a partial static S3 key pair as configured", () => {
    vi.stubEnv("OBJECT_STORAGE_S3_BUCKET", "neuratalk-test-bucket");
    vi.stubEnv("OBJECT_STORAGE_S3_REGION", "ap-south-1");
    vi.stubEnv("OBJECT_STORAGE_S3_ACCESS_KEY", "access-key");
    vi.stubEnv("OBJECT_STORAGE_S3_SECRET", "");
    vi.stubEnv("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "");
    vi.stubEnv("AWS_CONTAINER_CREDENTIALS_FULL_URI", "");
    vi.stubEnv("AWS_PROFILE", "");
    vi.stubEnv("AWS_ACCESS_KEY_ID", "");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "");

    expect(isObjectStorageConfigured()).toBe(false);
  });
});
