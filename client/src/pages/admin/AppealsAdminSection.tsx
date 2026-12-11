import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { serverMessage } from "@/lib/server-message";
import { NOTICE_LABEL, type PolicyNotice } from "@/lib/account-health";

type Status = "pending" | "approved" | "rejected" | "withdrawn";
interface Row {
  id: number; kind: "template" | "policy"; targetId: number; message: string; status: Status; decisionNote: string | null;
  createdAt: string; decidedAt: string | null; requestedBy: string | null;
  business: { id: number; name: string; verified: boolean };
  target: null | {
    // policy
    action?: PolicyNotice["action"]; reason?: string; createdAt?: string; expiresAt?: string | null; overturned?: boolean;
    // template
    name?: string; category?: string; language?: string; content?: string; decidedAt?: string | null;
  };
}

const STATUS_BADGE: Record<Status, { text: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  pending: { text: "Waiting", variant: "default" },
  approved: { text: "Approved", variant: "secondary" },
  rejected: { text: "Decision stays", variant: "destructive" },
  withdrawn: { text: "Withdrawn", variant: "outline" },
};

/**
 * Review requests from businesses (WhatsApp: "Request review" on a rejected template
 * or an account restriction). Approving a template approves it; approving a notice
 * overturns it (no longer in force, no longer a strike).
 */
export function AppealsAdminSection() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const list = useQuery<{ appeals: Row[]; pending: number }>({
    queryKey: ["/api/admin/appeals", filter],
    queryFn: async () => (await apiRequest("GET", `/api/admin/appeals?status=${filter}`)).json(),
    refetchInterval: 20_000,
  });

  async function decide(id: number, approve: boolean) {
    setBusy(id);
    try {
      await apiRequest("POST", `/api/admin/appeals/${id}/${approve ? "approve" : "reject"}`, { note: notes[id]?.trim() || undefined });
      toast({ title: approve ? "Approved: the business has been told" : "Decision kept: the business has been told" });
      await qc.invalidateQueries({ queryKey: ["/api/admin/appeals"] });
    } catch (e) {
      toast({ title: "Couldn't save", description: serverMessage(e, "Try again."), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  const rows = list.data?.appeals ?? [];
  return (
    <div className="space-y-4" data-testid="admin-appeals">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Review requests</h2>
          <p className="text-sm text-muted-foreground">Businesses asking you to look again at a rejected template or a warning, pause, lock or disable. Each decision can be reviewed once.</p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant={filter === "pending" ? "default" : "outline"} onClick={() => setFilter("pending")} data-testid="appeals-filter-pending">
            Waiting{list.data ? ` (${list.data.pending})` : ""}
          </Button>
          <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")} data-testid="appeals-filter-all">All</Button>
        </div>
      </div>
      {list.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filter === "pending" ? "Nothing waiting." : "No review requests yet."}</p>
      ) : (
        <div className="grid gap-3">
          {rows.map((a) => (
            <Card key={a.id} data-testid={`admin-appeal-${a.id}`}>
              <CardContent className="py-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium flex items-center gap-1">{a.business.name}{a.business.verified && <BadgeCheck className="w-4 h-4 text-primary" aria-label="Verified" />}</span>
                  <span className="text-xs text-muted-foreground">#{a.business.id}</span>
                  <Badge variant="outline">{a.kind === "template" ? "Rejected template" : "Account decision"}</Badge>
                  <Badge variant={STATUS_BADGE[a.status].variant}>{STATUS_BADGE[a.status].text}</Badge>
                  <span className="text-xs text-muted-foreground ml-auto">{a.requestedBy ? `${a.requestedBy} · ` : ""}{new Date(a.createdAt).toLocaleString()}</span>
                </div>
                {a.target && a.kind === "policy" && (
                  <div className="rounded-md bg-muted/50 p-3 text-sm">
                    <p className="font-medium">{NOTICE_LABEL[a.target.action!]} · {new Date(a.target.createdAt!).toLocaleDateString()}{a.target.expiresAt ? ` · until ${new Date(a.target.expiresAt).toLocaleString()}` : ""}{a.target.overturned ? " · overturned" : ""}</p>
                    <p className="text-muted-foreground">Your reason: {a.target.reason}</p>
                  </div>
                )}
                {a.target && a.kind === "template" && (
                  <div className="rounded-md bg-muted/50 p-3 text-sm space-y-1">
                    <p className="font-medium">{a.target.name} · {a.target.category} · {a.target.language}</p>
                    <p className="whitespace-pre-wrap">{a.target.content}</p>
                    {a.target.reason && <p className="text-muted-foreground">Rejected because: {a.target.reason}</p>}
                  </div>
                )}
                <div className="text-sm">
                  <p className="text-xs font-medium text-muted-foreground">The business says</p>
                  <p className="whitespace-pre-wrap" data-testid={`admin-appeal-message-${a.id}`}>{a.message}</p>
                </div>
                {a.status === "pending" ? (
                  <div className="space-y-2">
                    <Textarea rows={2} placeholder="Note for the business (needed to keep the decision)" value={notes[a.id] ?? ""}
                      onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))} aria-label={`Note for review ${a.id}`} data-testid={`admin-appeal-note-${a.id}`} />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => decide(a.id, true)} disabled={busy === a.id} data-testid={`admin-appeal-approve-${a.id}`}>
                        {a.kind === "template" ? "Approve the template" : "Overturn the decision"}
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => decide(a.id, false)} disabled={busy === a.id || (notes[a.id]?.trim().length ?? 0) < 5} data-testid={`admin-appeal-reject-${a.id}`}>
                        Keep the decision
                      </Button>
                    </div>
                  </div>
                ) : a.decisionNote && (
                  <p className="text-xs text-muted-foreground">Your note: {a.decisionNote}{a.decidedAt ? ` · ${new Date(a.decidedAt).toLocaleString()}` : ""}</p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
