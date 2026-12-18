/**
 * External-service safety guard.
 *
 * Local and test runs once loaded a .env whose LiveKit settings pointed at a
 * real cloud project, so test calls could create rooms there. This guard
 * makes the destination explicit:
 *
 *   NEURATALK_ENV=local | test  -> LiveKit only on this machine / a private
 *                                  network, or a host listed in
 *                                  LIVEKIT_ALLOWED_HOSTS. Anything else is
 *                                  refused (LiveKit is treated as not set up).
 *   NEURATALK_ENV=staging       -> LIVEKIT_ALLOWED_HOSTS must name staging's
 *                                  own LiveKit host; anything else is refused.
 *   NEURATALK_ENV=production,
 *   or not set                  -> unchanged behaviour (no new restriction).
 *
 * Under vitest (VITEST / NODE_ENV=test) the environment counts as "test".
 * Only host names are logged, never keys, secrets or tokens.
 */
import { logger } from "./observability";

export type DeploymentEnv = "production" | "staging" | "local" | "test" | "unspecified";

export function deploymentEnv(): DeploymentEnv {
  const raw = String(process.env.NEURATALK_ENV ?? "").trim().toLowerCase();
  if (raw === "production" || raw === "staging" || raw === "local" || raw === "test") return raw;
  if (process.env.VITEST || String(process.env.NODE_ENV ?? "").toLowerCase() === "test") return "test";
  return "unspecified";
}

function hostOf(url: string): string | null {
  try {
    return new URL(url.replace(/^ws(s?):/i, "http$1:")).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return null;
  }
}

export function isLocalOrPrivateHost(host: string): boolean {
  if (host === "localhost" || host === "::1" || host.endsWith(".localhost")) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function allowedHosts(): Set<string> {
  return new Set(
    String(process.env.LIVEKIT_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

export type TargetDecision = { allowed: true } | { allowed: false; reason: string; host: string | null };

/** May this process talk to the LiveKit server at `url`? */
export function checkLiveKitTarget(url: string): TargetDecision {
  const env = deploymentEnv();
  if (env === "production" || env === "unspecified") return { allowed: true };
  const host = hostOf(url);
  if (!host) return { allowed: false, reason: "LiveKit URL is not a valid URL", host: null };
  const listed = allowedHosts();
  if (listed.has(host)) return { allowed: true };
  if (env === "staging") {
    return { allowed: false, reason: "staging must list its own LiveKit host in LIVEKIT_ALLOWED_HOSTS", host };
  }
  if (isLocalOrPrivateHost(host)) return { allowed: true };
  return { allowed: false, reason: `${env} runs may only use a local LiveKit (or one listed in LIVEKIT_ALLOWED_HOSTS)`, host };
}

const warned = new Set<string>();

/** Logs (once per host) and returns false when the target is refused. */
export function liveKitTargetPermitted(url: string): boolean {
  const decision = checkLiveKitTarget(url);
  if (decision.allowed) return true;
  const key = `${decision.host}|${decision.reason}`;
  if (!warned.has(key)) {
    warned.add(key);
    logger.error("ExternalSafety", `LiveKit target refused: host=${decision.host ?? "invalid"} env=${deploymentEnv()} -- ${decision.reason}. LiveKit is treated as not configured.`);
  }
  return false;
}
