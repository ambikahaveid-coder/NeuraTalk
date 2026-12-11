/** Business messaging account health (server/modules/messaging/account-health.ts). */
export interface AccountHealth {
  quality: "new" | "high" | "medium" | "low";
  tier: number;
  effectiveLimit: number;
  pinned: boolean;
  usedLast24h: number;
  reachedLast7d: number;
  negative: { blocks: number; optOuts: number; reports: number };
  negativeRatePercent: number;
  nextTier: number | null;
  advice: string;
  /** In force now: restricted (no campaigns; ends by itself at `until` when timed), locked or disabled (nothing can be sent). */
  restriction?: { reason: string; since: string; level: "restricted" | "locked" | "disabled"; until: string | null; actionId: number } | null;
  /** Strikes in the last year (overturned ones don't count). */
  strikes?: number;
  notices?: PolicyNotice[];
  prices?: { marketingPaise: number; utilityPaise: number; otpPaise: number };
}

export interface PolicyNotice {
  id: number;
  action: "warning" | "restricted" | "locked" | "disabled" | "lifted";
  reason: string;
  reportId: number | null;
  createdAt: string;
  /** A timed restriction ends by itself then. */
  expiresAt?: string | null;
  /** Overturned by NeuraTalk after a review. */
  overturnedAt?: string | null;
}

export const NOTICE_LABEL: Record<PolicyNotice["action"], string> = {
  warning: "Warning",
  restricted: "Campaigns paused",
  locked: "Account locked",
  disabled: "Account disabled",
  lifted: "Back to normal",
};

/** "Campaigns paused for 3 days" etc. */
export function noticeTitle(n: PolicyNotice): string {
  if (n.action === "restricted" && n.expiresAt) {
    const days = Math.round((Date.parse(n.expiresAt) - Date.parse(n.createdAt)) / 86_400_000);
    return `Campaigns paused for ${days} day${days === 1 ? "" : "s"}`;
  }
  return NOTICE_LABEL[n.action];
}

/** Review requests (server/modules/messaging/appeals.ts). */
export interface Appeal {
  id: number;
  kind: "template" | "policy";
  targetId: number;
  message: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface AppealsOverview {
  appeals: Appeal[];
  appealable: { policy: number[]; templates: number[] };
  rejectedTemplates: Array<{ versionId: number; templateId: number; name: string; category: string; language: string; content: string; reason: string | null; decidedAt: string | null }>;
}

export const APPEAL_STATUS_LABEL: Record<Appeal["status"], string> = {
  pending: "Review requested · waiting for NeuraTalk",
  approved: "Review approved",
  rejected: "Reviewed · decision stays",
  withdrawn: "Review request withdrawn",
};

/** "Unlimited" is stored as 1,000,000,000 (server/modules/messaging/account-health.ts UNLIMITED_TIER). */
export function limitLabel(n: number): string {
  return n >= 1_000_000_000 ? "Unlimited" : n.toLocaleString("en-IN");
}

/** One template's quality (server/modules/messaging/template-quality.ts). */
export interface TemplateQualityRow {
  templateId: number;
  name: string | null;
  quality: "unknown" | "high" | "medium" | "low";
  status: "active" | "paused" | "disabled";
  pausedUntil: string | null;
  pauseCount: number;
}

export const TEMPLATE_QUALITY_LABEL: Record<TemplateQualityRow["quality"], { text: string; className: string }> = {
  unknown: { text: "Pending", className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200" },
  high: { text: "High", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
  medium: { text: "Medium", className: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  low: { text: "Low", className: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200" },
};

/** "₹0.10" from paise. */
export function rupees(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

export const QUALITY_LABEL: Record<AccountHealth["quality"], { text: string; className: string }> = {
  new: { text: "New", className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200" },
  high: { text: "High", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
  medium: { text: "Medium", className: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  low: { text: "Low", className: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200" },
};
