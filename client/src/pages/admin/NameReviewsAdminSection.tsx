import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, BadgeCheck, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { serverMessage } from "@/lib/server-message";

type Status = "pending" | "approved" | "rejected";
interface Row {
  id: number; oldName: string; newName: string; status: Status; submittedAt: string | null; decidedAt: string | null; reason: string | null;
  requestedBy: string | null; problem: string | null;
  business: { id: number; name: string; logoUrl: string | null; verified: boolean; legalName: string | null; category: string | null; website: string | null };
}

const STATUS_BADGE: Record<Status, { text: string; variant: "default" | "secondary" | "destructive" }> = {
  pending: { text: "Waiting", variant: "default" },
  approved: { text: "Approved", variant: "secondary" },
  rejected: { text: "Not approved", variant: "destructive" },
};

/**
 * Business name changes waiting for review (WhatsApp display name review).
 * Approving makes the new name live; a business with the blue tick loses it
 * and can verify again with the new name.
 */
export function NameReviewsAdminSection() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const list = useQuery<{ reviews: Row[] }>({
    queryKey: ["/api/admin/name-reviews", filter],
    queryFn: async () => (await apiRequest("GET", `/api/admin/name-reviews?status=${filter}`)).json(),
    refetchInterval: 20_000,
  });

  async function decide(id: number, approve: boolean) {
    setBusy(id);
    try {
      const res = await apiRequest("POST", `/api/admin/name-reviews/${id}/${approve ? "approve" : "reject"}`, { note: notes[id]?.trim() || undefined });
      const json = await res.json().catch(() => ({}));
      toast({ title: approve ? (json.verifiedRemoved ? "Approved. Blue tick removed until they verify again" : "Approved: the new name is live") : "Not approved: the business has been told" });
      await qc.invalidateQueries({ queryKey: ["/api/admin/name-reviews"] });
    } catch (e) {
      toast({ title: "Couldn't save", description: serverMessage(e, "Try again."), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  const rows = list.data?.reviews ?? [];
  const waiting = rows.filter((r) => r.status === "pending").length;
  return (
    <div className="space-y-4" data-testid="admin-name-reviews">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Name reviews</h2>
          <p className="text-sm text-muted-foreground">Businesses that changed their display name. Customers see the old name until you approve. Check it matches their shop board, documents or website.</p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant={filter === "pending" ? "default" : "outline"} onClick={() => setFilter("pending")} data-testid="name-reviews-filter-pending">
            Waiting{filter === "pending" && list.data ? ` (${waiting})` : ""}
          </Button>
          <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")} data-testid="name-reviews-filter-all">All</Button>
        </div>
      </div>
      {list.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filter === "pending" ? "Nothing waiting." : "No name changes yet."}</p>
      ) : (
        <div className="grid gap-3">
          {rows.map((r) => (
            <Card key={r.id} data-testid={`admin-name-review-${r.id}`}>
              <CardContent className="py-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {r.business.logoUrl && <img src={r.business.logoUrl} alt="" className="w-7 h-7 rounded-full object-contain bg-white p-0.5 border" />}
                  <span className="text-xs text-muted-foreground">#{r.business.id}{r.business.category ? ` · ${r.business.category}` : ""}</span>
                  {r.business.verified && <Badge variant="outline" className="gap-1"><BadgeCheck className="w-3.5 h-3.5 text-sky-500" />Verified: approving removes the tick</Badge>}
                  <Badge variant={STATUS_BADGE[r.status].variant}>{STATUS_BADGE[r.status].text}</Badge>
                  <span className="text-xs text-muted-foreground ml-auto">{r.requestedBy ? `${r.requestedBy} · ` : ""}{r.submittedAt ? new Date(r.submittedAt).toLocaleString() : ""}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-base">
                  <span className="text-muted-foreground line-through decoration-1">{r.oldName}</span>
                  <ArrowRight className="w-4 h-4 text-muted-foreground" />
                  <span className="font-semibold" data-testid={`admin-name-review-new-${r.id}`}>{r.newName}</span>
                </div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  {r.business.legalName && <p>Legal name: {r.business.legalName}</p>}
                  {r.business.website && <p>Website: <a href={r.business.website} target="_blank" rel="noreferrer" className="underline">{r.business.website}</a></p>}
                  {r.problem && <p className="text-destructive">Rule check now fails: {r.problem}</p>}
                </div>
                {r.status === "pending" ? (
                  <div className="space-y-2">
                    <Textarea rows={2} placeholder="Reason for the business (needed if you don't approve)" value={notes[r.id] ?? ""}
                      onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))} aria-label={`Note for name review ${r.id}`} data-testid={`admin-name-note-${r.id}`} />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => decide(r.id, true)} disabled={busy === r.id} data-testid={`admin-name-approve-${r.id}`}>Approve the name</Button>
                      <Button size="sm" variant="destructive" onClick={() => decide(r.id, false)} disabled={busy === r.id || (notes[r.id]?.trim().length ?? 0) < 5} data-testid={`admin-name-reject-${r.id}`}>Don't approve</Button>
                    </div>
                  </div>
                ) : r.reason && (
                  <p className="text-xs text-muted-foreground">Reason: {r.reason}{r.decidedAt ? ` · ${new Date(r.decidedAt).toLocaleString()}` : ""}</p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
