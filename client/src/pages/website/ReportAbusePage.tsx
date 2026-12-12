import { useState } from "react";
import { GRIEVANCE_RESOLVE_DAYS, IMPERSONATION_REMOVAL_HOURS, URGENT_REMOVAL_HOURS } from "./site-facts";

type Ticket = { ticketRef: string | null; dueBy: string | null; type: string | null };
type Status = { ticketRef: string; type: string; status: string; receivedAt: string; dueBy: string | null; resolvedAt: string | null; outcome: string | null; reply: string | null; appeal: string | null };
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : "");

/** Check a complaint's status with its number (and the email given on the form). */
function ComplaintStatus() {
  const [ref, setRef] = useState("");
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function check(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setStatus(null);
    const res = await fetch(`/api/grievances/${encodeURIComponent(ref.trim())}?email=${encodeURIComponent(email.trim())}`);
    const body = await res.json().catch(() => null);
    if (!res.ok) setError(body?.error || "Couldn't find it.");
    else setStatus(body.grievance);
  }
  return (
    <div className="mt-8 bg-card border rounded-xl p-6" data-testid="complaint-status">
      <h3 className="font-bold mb-3">Check a complaint</h3>
      <form onSubmit={check} className="flex flex-col gap-2 sm:flex-row">
        <input required placeholder="GRV-2612-000123" value={ref} onChange={(e) => setRef(e.target.value.toUpperCase())}
          className="flex-1 px-3 py-2 border rounded-lg bg-background text-sm" data-testid="input-complaint-ref" />
        <input type="email" placeholder="Email you gave" value={email} onChange={(e) => setEmail(e.target.value)}
          className="flex-1 px-3 py-2 border rounded-lg bg-background text-sm" data-testid="input-complaint-email" />
        <button type="submit" className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium" data-testid="button-complaint-check">Check</button>
      </form>
      <p className="text-xs text-muted-foreground mt-2">Reported from the app? Signed in, you can check it the same way without an email.</p>
      {error && <p className="text-sm text-red-600 mt-2" role="alert">{error}</p>}
      {status && (
        <div className="mt-3 text-sm space-y-1" data-testid="complaint-status-result">
          <p><strong>{status.ticketRef}</strong> · {status.type} · <strong>{status.status}</strong></p>
          <p className="text-muted-foreground">Received {when(status.receivedAt)}{status.resolvedAt ? ` · closed ${when(status.resolvedAt)}` : status.dueBy ? ` · we act by ${when(status.dueBy)}` : ""}</p>
          {status.outcome && <p>Outcome: {status.outcome}</p>}
          {status.reply && <p>Our reply: {status.reply}</p>}
          {status.appeal && <p className="text-muted-foreground">{status.appeal}</p>}
        </div>
      )}
    </div>
  );
}

export default function ReportAbusePage() {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    type: "",
    description: "",
    evidence: "",
    reporterEmail: "",
  });

  const abuseTypes = [
    "Spam or Unwanted Calls",
    "Business Sending Unwanted or Misleading Messages",
    "Harassment or Threats",
    "Voice Cloning / Impersonation Without Consent",
    "Fraud or Scam",
    "Hate Speech or Discrimination",
    "Copyright / Intellectual Property Violation",
    "Illegal Content or Activity",
    "Privacy Violation / Unauthorised Recording",
    "AI Misuse (Deepfake, Synthetic Voice Fraud)",
    "Intimate or Sexual Images of Me Shared Without Consent",
    "Child Sexual Abuse Material",
    "Other",
  ];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/abuse/report-public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: form.type, description: form.description, evidence: form.evidence, reporterEmail: form.reporterEmail }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || "Could not send the report.");
      setTicket({ ticketRef: body?.ticketRef ?? null, dueBy: body?.dueBy ?? null, type: body?.type ?? null });
      setSubmitted(true);
    } catch (err: any) {
      setError(`${err.message} You can also email support@mindwhile.com.`);
    } finally {
      setSending(false);
    }
  }

  if (submitted) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-card border rounded-xl p-8 text-center">
          <div className="text-5xl mb-4">✅</div>
          <h2 className="text-2xl font-bold mb-3">Report Submitted</h2>
          <p className="text-muted-foreground mb-2">
            Thank you for helping keep NeuraTalk safe. We take all reports seriously.
          </p>
          {ticket?.ticketRef && (
            <div className="rounded-lg border bg-muted/40 p-3 mb-4 text-sm" data-testid="complaint-number">
              <p>Your complaint number: <strong className="font-mono">{ticket.ticketRef}</strong></p>
              {ticket.dueBy && <p className="text-muted-foreground">We act on it by {when(ticket.dueBy)}{ticket.type && ticket.type !== "Complaint" ? ` (${ticket.type})` : ""}.</p>}
              <p className="text-muted-foreground">Save it. You can check the status on this page{form.reporterEmail ? " with your email" : ""}.</p>
            </div>
          )}
          <p className="text-sm text-muted-foreground mb-6">
            Our team reviews every report. If you left an email, we'll write to you about it.
          </p>
          <a href="/" className="inline-block px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 transition-colors">
            Return to Home
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <section className="py-16 px-4 bg-gradient-to-br from-primary/10 via-background to-accent/10">
        <div className="max-w-4xl mx-auto text-center">
          <h1 className="text-4xl font-bold mb-6">Report Abuse</h1>
          <p className="text-muted-foreground">
            Help us keep NeuraTalk safe for everyone. All reports are reviewed by our Trust &amp; Safety team.
          </p>
        </div>
      </section>

      <section className="py-12 px-4">
        <div className="max-w-2xl mx-auto">
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 mb-8">
            <p className="text-sm text-amber-700 dark:text-amber-300">
              <strong>Emergency:</strong> If you are in immediate danger or this involves a criminal matter,
              contact law enforcement directly. For cybercrime in India: <strong>cybercrime.gov.in</strong> or call <strong>1930</strong>.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="bg-card border rounded-xl p-8 space-y-6">
            <div>
              <label className="block text-sm font-medium mb-2">Type of Abuse *</label>
              <select
                required
                className="w-full px-3 py-2 border rounded-lg bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
              >
                <option value="">Select abuse type...</option>
                {abuseTypes.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium mb-2">Description *</label>
              <textarea
                required
                rows={5}
                placeholder="Describe what happened in as much detail as possible. Include dates, times, phone numbers involved, and any other relevant information."
                className="w-full px-3 py-2 border rounded-lg bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>

            <div>
              <label className="block text-sm font-medium mb-2">Evidence / Screenshots</label>
              <textarea
                rows={3}
                placeholder="Paste links, call IDs, or describe any evidence you have. (File uploads: email evidence to support@mindwhile.com)"
                className="w-full px-3 py-2 border rounded-lg bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                value={form.evidence}
                onChange={(e) => setForm({ ...form, evidence: e.target.value })}
              />
              <p className="text-xs text-muted-foreground mt-1">
                To attach files or recordings as evidence, email them to support@mindwhile.com referencing your report.
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium mb-2">Your Email (optional)</label>
              <input
                type="email"
                placeholder="your@email.com — for updates on this report"
                className="w-full px-3 py-2 border rounded-lg bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                value={form.reporterEmail}
                onChange={(e) => setForm({ ...form, reporterEmail: e.target.value })}
              />
              <p className="text-xs text-muted-foreground mt-1">
                Anonymous reports are accepted. Providing your email lets us follow up with you.
              </p>
            </div>

            <div className="bg-muted rounded-lg p-4 text-sm text-muted-foreground">
              <p className="font-medium text-foreground mb-1">What happens after you report:</p>
              <ul className="space-y-1">
                <li>• You get a complaint number at once. Every complaint is resolved within {GRIEVANCE_RESOLVE_DAYS} days.</li>
                <li>• Intimate or sexual images, deepfakes and child abuse material: removed within {URGENT_REMOVAL_HOURS} hours. Impersonation: within {IMPERSONATION_REMOVAL_HOURS} hours.</li>
                <li>• We may contact you for more information if you provided an email.</li>
                <li>• We will not share your identity with the reported party without your consent.</li>
                <li>• False or malicious reports may result in action against the reporter's account.</li>
              </ul>
            </div>

            <button
              type="submit"
              disabled={sending}
              className="w-full py-3 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition-colors disabled:opacity-60"
              data-testid="button-report-submit"
            >
              {sending ? "Sending…" : "Submit Report"}
            </button>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
          </form>

          <ComplaintStatus />

          <div className="mt-8 bg-card border rounded-xl p-6">
            <h3 className="font-bold mb-3">Other Ways to Report</h3>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><strong>Email:</strong> support@mindwhile.com</li>
              <li><strong>Legal notices:</strong> support@mindwhile.com</li>
              <li><strong>Law enforcement requests:</strong> support@mindwhile.com (include official letterhead)</li>
              <li><strong>Grievance Officer (India):</strong> support@mindwhile.com</li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
