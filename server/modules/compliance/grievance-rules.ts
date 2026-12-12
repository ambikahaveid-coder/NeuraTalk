/**
 * Grievance timelines (pure, unit tested).
 *
 * IT (Intermediary Guidelines) Rules 2021 as amended by the IT Amendment Rules
 * 2026 (notified 10 Feb 2026, in force 20 Feb 2026):
 *  - every complaint is acknowledged (we do it instantly with a complaint number);
 *  - resolved within 7 days (was 15);
 *  - content that exposes a person's private area, shows them in a sexual act,
 *    or is a deepfake of them: removed within 2 hours of the complaint;
 *  - impersonation and other urgent removal requests: 36 hours (was 72);
 *  - a lawful order from a court / the government: acted on within 3 hours (was 36).
 * The super admin can only make these SHORTER (never longer than the law).
 */

export type SlaClass = "standard" | "urgent" | "ncii" | "gov_order";

export interface GrievancePolicy {
  resolveDays: number;
  urgentHours: number;
  nciiHours: number;
  govOrderHours: number;
}

/** The legal maximums. Settings may be stricter, never looser. */
export const LEGAL_MAX: GrievancePolicy = { resolveDays: 7, urgentHours: 36, nciiHours: 2, govOrderHours: 3 };

export function clampPolicy(p: Partial<GrievancePolicy> | null | undefined): GrievancePolicy {
  const pick = (v: unknown, max: number, min: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? Math.min(Math.floor(n), max) : max;
  };
  return {
    resolveDays: pick(p?.resolveDays, LEGAL_MAX.resolveDays, 1),
    urgentHours: pick(p?.urgentHours, LEGAL_MAX.urgentHours, 1),
    nciiHours: pick(p?.nciiHours, LEGAL_MAX.nciiHours, 1),
    govOrderHours: pick(p?.govOrderHours, LEGAL_MAX.govOrderHours, 1),
  };
}

const NCII = /(child[ _](abuse|sexual|porn)|csam|intimate|nud(e|ity)|naked|sexual|sex[ _]video|private[ _](part|area|photo|image)|revenge porn|morphed|deep[ _]?fake|ncii)/i;
const URGENT = /(imperson|pretend|fake (account|profile)|voice clon|posing as|identity theft)/i;

/** Which clock a complaint runs on, from its category / description text. */
export function slaClassFor(category: string, description?: string | null): SlaClass {
  const text = `${category} ${description ?? ""}`;
  if (/gov(ernment)?[_ ]order|court order/i.test(category)) return "gov_order";
  if (NCII.test(text)) return "ncii";
  if (URGENT.test(text)) return "urgent";
  return "standard";
}

/** When the complaint must be resolved (or the content removed) by. */
export function dueAt(slaClass: SlaClass, from: Date, policy: GrievancePolicy): Date {
  const h = 3_600_000;
  switch (slaClass) {
    case "ncii": return new Date(from.getTime() + policy.nciiHours * h);
    case "gov_order": return new Date(from.getTime() + policy.govOrderHours * h);
    case "urgent": return new Date(from.getTime() + policy.urgentHours * h);
    default: return new Date(from.getTime() + policy.resolveDays * 24 * h);
  }
}

/** GRV-2612-000123: year+month, then the report id. */
export function ticketRef(id: number, at: Date = new Date()): string {
  const ist = new Date(at.getTime() + 330 * 60_000);
  return `GRV-${String(ist.getUTCFullYear() % 100).padStart(2, "0")}${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${String(id).padStart(6, "0")}`;
}

export const SLA_LABEL: Record<SlaClass, string> = {
  standard: "Complaint",
  urgent: "Urgent (impersonation)",
  ncii: "Intimate image / deepfake / child safety",
  gov_order: "Court / government order",
};
