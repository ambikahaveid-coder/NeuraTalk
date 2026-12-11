/**
 * Business display name review (like WhatsApp: a new name waits for review,
 * customers keep seeing the old one) and the blue tick checklist.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, CheckCircle2, Circle, Clock, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";

export interface NameReview {
  id: number; oldName: string; newName: string; status: "pending" | "approved" | "rejected" | "withdrawn";
  submittedAt: string | null; decidedAt: string | null; reason: string | null;
}

interface Eligibility {
  eligible: boolean; daysOnNeuraTalk: number;
  items: Array<{ id: string; label: string; ok: boolean; help: string }>;
}

async function call<T = any>(method: string, path: string): Promise<T> {
  const res = await fetch(path, { method, headers: { Authorization: `Bearer ${getAuthToken()}` } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
  return json as T;
}

/** Shown under the name field: the name waiting for review, or the last decision. */
export function NameReviewNote({ businessId, review, currentName }: { businessId: number; review: NameReview | null | undefined; currentName: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const withdraw = useMutation({
    mutationFn: () => call("DELETE", `/api/business/${businessId}/name-review`),
    onSuccess: () => {
      toast({ title: "Name change withdrawn" });
      queryClient.invalidateQueries({ queryKey: ["/api/business", businessId, "profile"] });
      queryClient.invalidateQueries({ queryKey: ["/api/business", businessId, "verification"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't withdraw", description: e.message, variant: "destructive" }),
  });
  if (!review) {
    return <p className="text-xs text-muted-foreground mt-1">A new name is checked by NeuraTalk before customers see it.</p>;
  }
  if (review.status === "pending") {
    return (
      <div className="mt-2 rounded-md border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 p-2 text-xs flex items-start gap-2" data-testid="name-review-pending">
        <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="flex-1">
          <p><strong>“{review.newName}”</strong> is waiting for NeuraTalk's review. Customers see “{currentName}” until it's approved.</p>
        </div>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={withdraw.isPending} onClick={() => withdraw.mutate()} data-testid="button-withdraw-name">
          {withdraw.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Withdraw"}
        </Button>
      </div>
    );
  }
  if (review.status === "rejected") {
    return (
      <div className="mt-2 rounded-md border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 p-2 text-xs flex items-start gap-2" data-testid="name-review-rejected">
        <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
        <p>“{review.newName}” wasn't approved{review.reason ? `: ${review.reason}` : "."} You can pick another name.</p>
      </div>
    );
  }
  if (review.status === "approved") {
    return (
      <div className="mt-2 rounded-md border border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10 p-2 text-xs flex items-start gap-2" data-testid="name-review-approved">
        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
        <p>Your new name “{review.newName}” is live.</p>
      </div>
    );
  }
  return null;
}

/** Blue tick status and what's still needed before asking for it. */
export function BlueTickCard({ businessId }: { businessId: number }) {
  const q = useQuery<{ status: "verified" | "pending" | "rejected" | "not_requested"; eligibility: Eligibility; request: { reason: string | null } | null }>({
    queryKey: ["/api/business", businessId, "verification"],
    queryFn: () => call("GET", `/api/business/${businessId}/verification`),
  });
  const d = q.data;
  return (
    <Card data-testid="card-blue-tick">
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2"><BadgeCheck className="w-4 h-4 text-sky-500" />Blue tick</CardTitle>
        <CardDescription>
          The blue tick shows customers NeuraTalk checked your business documents. It also lets you keep up to 6,000 templates.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : !d ? <p className="text-sm text-muted-foreground">Couldn't load.</p> : (
          <>
            <p className="text-sm font-medium" data-testid="blue-tick-status">
              {d.status === "verified" ? "Your business is verified ✔"
                : d.status === "pending" ? "Your documents are with NeuraTalk for review."
                : d.status === "rejected" ? `Not approved yet${d.request?.reason ? `: ${d.request.reason}` : ""}`
                : d.eligibility.eligible ? "You can ask for the blue tick." : "Before you ask for the blue tick:"}
            </p>
            {d.status !== "verified" && (
              <ul className="space-y-1.5" data-testid="blue-tick-checklist">
                {d.eligibility.items.map((i) => (
                  <li key={i.id} className="flex items-start gap-2 text-sm" data-testid={`tick-item-${i.id}`} data-ok={i.ok ? "1" : "0"}>
                    {i.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" /> : <Circle className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />}
                    <span>{i.label}{!i.ok && <span className="block text-xs text-muted-foreground">{i.help}</span>}</span>
                  </li>
                ))}
              </ul>
            )}
            {d.status !== "verified" && d.status !== "pending" && (
              <p className="text-xs text-muted-foreground">
                Send your GST / Udyam / shop licence and PAN from the NeuraTalk Business app: Tools → Verification.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
