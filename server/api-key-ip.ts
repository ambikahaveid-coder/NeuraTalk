/**
 * IP allowlist for API keys: plain helpers (no database), used by api-key-auth.
 * An entry is an IPv4/IPv6 address or a CIDR range (203.0.113.0/24).
 */
import net from "net";

/** Caller IP as a plain address ("::ffff:1.2.3.4" → "1.2.3.4"). */
export function normalizeIp(ip: string | undefined | null): string {
  const s = String(ip ?? "").trim();
  return s.startsWith("::ffff:") && s.includes(".") ? s.slice(7) : s;
}

/** Valid allowlist entry: an IPv4/IPv6 address, or a CIDR range like 203.0.113.0/24. */
export function isValidIpEntry(entry: string): boolean {
  const [addr, bits, extra] = entry.split("/");
  if (extra !== undefined) return false;
  const family = net.isIP(addr);
  if (!family) return false;
  if (bits === undefined) return true;
  if (!/^\d{1,3}$/.test(bits)) return false;
  return Number(bits) <= (family === 4 ? 32 : 128);
}

/** Check an allowlist from a form or API body: up to 20 IPs / CIDR ranges, empty = any address. */
export function parseAllowedIps(input: unknown): { ok: true; list: string[] | null } | { ok: false; error: string } {
  if (input === null || input === undefined || input === "") return { ok: true, list: null };
  const items = (Array.isArray(input) ? input : String(input).split(/[\s,]+/)).map((v) => String(v).trim()).filter(Boolean);
  if (items.length > 20) return { ok: false, error: "Up to 20 addresses or ranges per key." };
  const bad = items.find((v) => !isValidIpEntry(v));
  if (bad) return { ok: false, error: `"${bad.slice(0, 60)}" is not an IP address or range (like 203.0.113.10 or 203.0.113.0/24).` };
  return { ok: true, list: items.length ? Array.from(new Set(items)) : null };
}

export function ipAllowed(allowed: string[] | null | undefined, rawIp: string | undefined | null): boolean {
  if (!allowed || allowed.length === 0) return true;
  const ip = normalizeIp(rawIp);
  const family = net.isIP(ip);
  if (!family) return false;
  const list = new net.BlockList();
  for (const entry of allowed) {
    if (!isValidIpEntry(entry)) continue;
    const [addr, bits] = entry.split("/");
    const type = net.isIP(addr) === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(bits), type);
  }
  return list.check(ip, family === 6 ? "ipv6" : "ipv4");
}
