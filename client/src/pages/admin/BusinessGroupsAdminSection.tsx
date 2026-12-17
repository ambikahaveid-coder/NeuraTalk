import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { serverMessage } from "@/lib/server-message";

type Row = { id: number; subject: string; businessId: number; business: string; suspended: boolean; suspendedReason: string | null; createdAt: string; participants: number; messages: number };

/**
 * NeuraTalk's view of every business group (WhatsApp: Meta can suspend a group,
 * webhook group_suspend / group_suspend_cleared). A suspended group is read-only
 * and nobody can join; the business sees the reason.
 */
export function BusinessGroupsAdminSection() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const list = useQuery<{ groups: Row[] }>({
    queryKey: ["/api/admin/business-groups", q],
    queryFn: async () => (await apiRequest("GET", `/api/admin/business-groups${q ? `?q=${encodeURIComponent(q)}` : ""}`)).json(),
  });

  async function set(id: number, suspend: boolean) {
    try {
      await apiRequest("POST", `/api/admin/business-groups/${id}/${suspend ? "suspend" : "unsuspend"}`, suspend ? { reason: reasons[id]?.trim() } : {});
      toast({ title: suspend ? "Group suspended" : "Suspension cleared" });
      await qc.invalidateQueries({ queryKey: ["/api/admin/business-groups"] });
    } catch (e) {
      toast({ title: "Couldn't update", description: serverMessage(e, "Try again."), variant: "destructive" });
    }
  }

  return (
    <div className="space-y-4" data-testid="admin-business-groups">
      <div>
        <h2 className="text-xl font-semibold">Business groups</h2>
        <p className="text-sm text-muted-foreground">Groups that verified businesses run with up to 8 customers. Suspend a group after abuse reports: nobody can post or join until you clear it.</p>
      </div>
      <div className="relative max-w-sm">
        <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-muted-foreground" />
        <Input className="pl-8" placeholder="Search group or business" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search business groups" />
      </div>
      {list.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : (list.data?.groups ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">No business groups.</p>
      ) : (
        <div className="grid gap-3">
          {list.data!.groups.map((g) => (
            <Card key={g.id} data-testid={`admin-group-${g.id}`}>
              <CardContent className="py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium flex items-center gap-2">{g.subject}{g.suspended && <Badge variant="destructive">Suspended</Badge>}</div>
                  <p className="text-xs text-muted-foreground">{g.business} (#{g.businessId}) · {g.participants} of 8 people · {g.messages} messages · since {new Date(g.createdAt).toLocaleDateString()}</p>
                  {g.suspended && g.suspendedReason && <p className="text-xs text-destructive mt-1">Reason: {g.suspendedReason}</p>}
                </div>
                {g.suspended ? (
                  <Button variant="outline" size="sm" onClick={() => set(g.id, false)} data-testid={`admin-group-unsuspend-${g.id}`}>Clear suspension</Button>
                ) : (
                  <div className="flex gap-2">
                    <Input className="h-8 w-48" placeholder="Reason (business sees it)" value={reasons[g.id] ?? ""} onChange={(e) => setReasons((r) => ({ ...r, [g.id]: e.target.value }))} aria-label={`Reason to suspend ${g.subject}`} />
                    <Button variant="destructive" size="sm" disabled={!reasons[g.id]?.trim()} onClick={() => set(g.id, true)} data-testid={`admin-group-suspend-${g.id}`}>Suspend</Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
