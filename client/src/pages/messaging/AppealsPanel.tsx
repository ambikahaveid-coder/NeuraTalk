import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, Scale, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { serverMessage } from "@/lib/server-message";
import { APPEAL_STATUS_LABEL, type Appeal, type AppealsOverview } from "@/lib/account-health";

/** The business's review requests and what it can still ask NeuraTalk to review. */
export function useAppeals(base: string, enabled = true) {
  return useQuery<AppealsOverview>({
    queryKey: [base, "appeals"],
    queryFn: async () => (await apiRequest("GET", `${base}/appeals`)).json(),
    enabled,
    retry: false,
  });
}

const STATUS_STYLE: Record<Appeal["status"], { icon: JSX.Element; className: string }> = {
  pending: { icon: <Clock className="w-3.5 h-3.5" />, className: "text-amber-700 dark:text-amber-300" },
  approved: { icon: <CheckCircle2 className="w-3.5 h-3.5" />, className: "text-emerald-700 dark:text-emerald-300" },
  rejected: { icon: <XCircle className="w-3.5 h-3.5" />, className: "text-red-700 dark:text-red-300" },
  withdrawn: { icon: <XCircle className="w-3.5 h-3.5" />, className: "text-muted-foreground" },
};

/**
 * "Request review" for one decision (a rejected template or a NeuraTalk notice), like
 * WhatsApp Manager / Business Support Home. Once asked, shows the review's status
 * and NeuraTalk's note. Each decision can be reviewed once.
 */
export function AppealControl({ base, kind, targetId, what, overview }: {
  base: string; kind: "template" | "policy"; targetId: number; what: string; overview: AppealsOverview | undefined;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const existing = overview?.appeals.find((a) => a.kind === kind && a.targetId === targetId);
  const canAppeal = kind === "policy" ? overview?.appealable.policy.includes(targetId) : overview?.appealable.templates.includes(targetId);
  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: [base, "appeals"] }),
    qc.invalidateQueries({ queryKey: [base, "messaging", "health"] }),
  ]);
  const submit = useMutation({
    mutationFn: async () => (await apiRequest("POST", `${base}/appeals`, { kind, targetId, message: message.trim() })).json(),
    onSuccess: async () => {
      toast({ title: "Review requested", description: "NeuraTalk will look at it and tell you the decision." });
      setOpen(false); setMessage("");
      await refresh();
    },
    onError: (e) => toast({ title: "Couldn't send", description: serverMessage(e, "Try again."), variant: "destructive" }),
  });
  const withdraw = useMutation({
    mutationFn: async () => (await apiRequest("DELETE", `${base}/appeals/${existing!.id}`)).json(),
    onSuccess: async () => { toast({ title: "Request withdrawn" }); await refresh(); },
    onError: (e) => toast({ title: "Couldn't withdraw", description: serverMessage(e, "Try again."), variant: "destructive" }),
  });

  if (existing) {
    const style = STATUS_STYLE[existing.status];
    return (
      <span className={`inline-flex flex-wrap items-center gap-1 text-xs ${style.className}`} data-testid={`appeal-status-${kind}-${targetId}`}>
        {style.icon} {APPEAL_STATUS_LABEL[existing.status]}
        {existing.decisionNote && <span className="text-muted-foreground">— “{existing.decisionNote}”</span>}
        {existing.status === "pending" && (
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => withdraw.mutate()} disabled={withdraw.isPending} data-testid={`appeal-withdraw-${kind}-${targetId}`}>Withdraw</Button>
        )}
      </span>
    );
  }
  if (!canAppeal) return null;
  return (
    <>
      <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setOpen(true)} data-testid={`button-appeal-${kind}-${targetId}`}>
        <Scale className="w-3.5 h-3.5" /> Request review
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request a review</DialogTitle>
            <DialogDescription>
              {what}. Tell NeuraTalk why you think the decision is wrong, or what you've changed. A person at NeuraTalk
              reviews it and you get a notification. Each decision can be reviewed once.
            </DialogDescription>
          </DialogHeader>
          <Label htmlFor={`appeal-${kind}-${targetId}`}>Why should NeuraTalk look again?</Label>
          <Textarea id={`appeal-${kind}-${targetId}`} rows={5} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)}
            placeholder={kind === "template" ? "e.g. This is an order update customers asked for, not an offer." : "e.g. These customers opted in at our shop; we've stopped the offer that caused reports."}
            data-testid="input-appeal-message" />
          <p className="text-xs text-muted-foreground">{message.trim().length}/2000 · at least 20 characters</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => submit.mutate()} disabled={submit.isPending || message.trim().length < 20} data-testid="button-appeal-submit">
              {submit.isPending ? "Sending…" : "Send for review"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
