import { describe, expect, it } from "vitest";
import { androidOriginFromFingerprint, defaultPasskeyName, passkeyConfig } from "../../server/modules/auth/passkey-rules";

const FP = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";

describe("passkey settings", () => {
  it("turns a Play signing fingerprint into the Android app origin", () => {
    expect(androidOriginFromFingerprint(FP)).toBe(`android:apk-key-hash:${Buffer.from(FP.replace(/:/g, ""), "hex").toString("base64url")}`);
    expect(androidOriginFromFingerprint("not-a-fingerprint")).toBeNull();
  });

  it("defaults to neuratalk.in (site + www) and adds Android apps", () => {
    const c = passkeyConfig({ ANDROID_APP_SHA256: `${FP}, bad` });
    expect(c.rpID).toBe("neuratalk.in");
    expect(c.origins).toContain("https://neuratalk.in");
    expect(c.origins).toContain("https://www.neuratalk.in");
    expect(c.origins.filter((o) => o.startsWith("android:"))).toHaveLength(1);
  });

  it("can be pointed at a test site", () => {
    const c = passkeyConfig({ PASSKEY_RP_ID: "localhost", PASSKEY_ORIGINS: "http://localhost:5173" });
    expect(c).toMatchObject({ rpID: "localhost", origins: ["http://localhost:5173"] });
  });

  it("names new passkeys after the device", () => {
    expect(defaultPasskeyName("Chrome on Windows", 0)).toBe("Chrome on Windows");
    expect(defaultPasskeyName("Chrome on Windows", 2)).toBe("Chrome on Windows (3)");
    expect(defaultPasskeyName("Unknown device", 0)).toBe("Passkey");
  });
});
