import { describe, expect, it } from "vitest";
import { ipAllowed, isValidIpEntry, normalizeIp, parseAllowedIps } from "../../server/api-key-ip";

describe("API key IP allowlist", () => {
  it("accepts addresses and CIDR ranges, refuses anything else", () => {
    for (const ok of ["203.0.113.10", "203.0.113.0/24", "10.0.0.0/8", "::1", "2001:db8::/32", "0.0.0.0/0"]) expect(isValidIpEntry(ok)).toBe(true);
    for (const bad of ["abc", "300.1.1.1", "203.0.113.0/33", "::1/129", "1.2.3.4/24/1", "1.2.3.4/x", "", "example.com"]) expect(isValidIpEntry(bad)).toBe(false);
  });

  it("an empty list allows any address", () => {
    expect(ipAllowed(null, "198.51.100.7")).toBe(true);
    expect(ipAllowed([], "198.51.100.7")).toBe(true);
  });

  it("only listed addresses and ranges pass", () => {
    const list = ["203.0.113.10", "198.51.100.0/24", "2001:db8::/32"];
    expect(ipAllowed(list, "203.0.113.10")).toBe(true);
    expect(ipAllowed(list, "203.0.113.11")).toBe(false);
    expect(ipAllowed(list, "198.51.100.200")).toBe(true);
    expect(ipAllowed(list, "198.51.101.1")).toBe(false);
    expect(ipAllowed(list, "2001:db8::42")).toBe(true);
    expect(ipAllowed(list, "2001:db9::1")).toBe(false);
  });

  it("reads IPv4 written as IPv6 (::ffff:) as the plain address", () => {
    expect(normalizeIp("::ffff:203.0.113.10")).toBe("203.0.113.10");
    expect(ipAllowed(["203.0.113.10"], "::ffff:203.0.113.10")).toBe(true);
  });

  it("a missing or broken caller address never passes a non-empty list", () => {
    expect(ipAllowed(["203.0.113.10"], undefined)).toBe(false);
    expect(ipAllowed(["203.0.113.10"], "not-an-ip")).toBe(false);
  });

  it("parses form input: commas, spaces, duplicates, limits", () => {
    expect(parseAllowedIps("203.0.113.10, 198.51.100.0/24  203.0.113.10")).toEqual({ ok: true, list: ["203.0.113.10", "198.51.100.0/24"] });
    expect(parseAllowedIps([])).toEqual({ ok: true, list: null });
    expect(parseAllowedIps(null)).toEqual({ ok: true, list: null });
    const tooMany = parseAllowedIps(Array.from({ length: 21 }, (_, i) => `10.0.0.${i}`));
    expect(tooMany.ok).toBe(false);
    const bad = parseAllowedIps(["203.0.113.10", "nope"]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("nope");
  });
});
