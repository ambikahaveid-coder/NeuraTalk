import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Clock, Gavel, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";

/** Super admin: every complaint with its legal deadline (IT Rules 2021 as amended 2026). */

type G = {
  id: number; ticketRef: string; slaClass: string; slaLabel: string; category: string; description: string | null; status: string;
  createdAt: string; dueAt: string | null; overdue: boolean; minutesLeft: number | null; actionTaken: string | null; resolution: string | null;
  resolvedAt: string | null; reportedEntityType: string | null; reportedEntityId: number | null; reporterEmail: string | null;
  orderAuthority: string | null; orderReference: string | null; metDeadline: boolean | null;
};
type Policy = { resolveDays: number; urgentHours: number; nciiHours: number; govOrderHours: number };
type Data = { grievances: G[]; summary: { open: number; overdue: number; due_soon: number; urgent_open: number; closed_30d: number; met_30d: number }; policy: Policy; legalMax: Policy };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken() ?? ""}` }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || data?.message || `Request failed (${res.status})`);
  return data as T;
}
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");
const left = (m: number | null) => (m === null ? "" : m < 0 ? `${Math.abs(m) >= 120 ? `${Math.round(-m / 60)} h` : `${-m} min`} late` : m >= 2880 ? `${Math.round(m / 1440)} days left` : m >= 120 ? `${Math.round(m / 60)} h left` : `${m} min left`);
const ACTIONS: Array<[string, string]> = [
  ["content_removed", "Content removed"], ["account_suspended", "Account suspended"], ["account_warned", "Account warned"],
  ["business_restricted", "Business restricted"], ["no_violation", "No rule was broken"], ["referred_to_police", "Referred to the police"],
];

export function GrievancesAdminSection() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [view, setView] = useState<"open" | "closed" | "all">("open");
  const q = useQuery<Data>({ queryKey: ["/api/admin/grievances", view], queryFn: () => call("GET", `/api/admin/grievances?view=${view}`), refetchInterval: 60_000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ["/api/admin/grievances"] });
  const fail = (e: Error) => toast({ title: "Not done", description: e.message, variant: "destructive" });

  const [deciding, setDeciding] = useState<G | null>(null);
  const [action, setAction] = useState("content_removed");
  const [reply, setReply] = useState("");
  const decide = useMutation({
    mutationFn: () => call("POST", `/api/admin/grievances/${deciding!.id}/decide`, { action, reply }),
    onSuccess: () => { toast({ title: "Closed. The person was told." }); setDeciding(null); setReply(""); refresh(); },
    onError: fail,
  });

  const [order, setOrder] = useState({ authority: "", orderReference: "", description: "", receivedAt: "" });
  const [orderOpen, setOrderOpen] = useState(false);
  const addOrder = useMutation({
    mutationFn: () => call<{ ticketRef: string; dueAt: string }>("POST", "/api/admin/grievances/orders", {
      authority: order.authority, orderReference: order.orderReference, description: order.description,
      ...(order.receivedAt ? { receivedAt: new Date(order.receivedAt).toISOString() } : {}),
    }),
    onSuccess: (r) => { toast({ title: `Order logged as ${r.ticketRef}`, description: `Act by ${when(r.dueAt)}.` }); setOrderOpen(false); setOrder({ authority: "", orderReference: "", description: "", receivedAt: "" }); refresh(); },
    onError: fail,
  });

  const [policy, setPolicy] = useState<Policy | null>(null);
  useEffect(() => { if (q.data?.policy) setPolicy(q.data.policy); }, [q.data?.policy]);
  const savePolicy = useMutation({ mutationFn: () => call("PUT", "/api/admin/grievances/policy", policy), onSuccess: () => { toast({ title: "Timelines saved" }); refresh(); }, onError: fail });

  const s = q.data?.summary;
  const list = q.data?.grievances ?? [];
  return (
    <div className="space-y-4" data-testid="grievances-admin">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">Grievances</h2>
          <p className="text-sm text-muted-foreground">Every report is a complaint with a legal deadline: resolve in {q.data?.policy.resolveDays ?? 7} days; intimate images / deepfakes / child abuse in {q.data?.policy.nciiHours ?? 2} h; impersonation in {q.data?.policy.urgentHours ?? 36} h; court or government orders in {q.data?.policy.govOrderHours ?? 3} h.</p>
        </div>
        <Button size="sm" onClick={() => setOrderOpen(true)} data-testid="button-add-order"><Gavel className="mr-1 h-4 w-4" /> Log a court / government order</Button>
      </div>

      {s && (
        <div className="grid gap-3 sm:grid-cols-4 text-sm">
          <div className={`rounded-lg border p-3 ${s.overdue > 0 ? "border-destructive bg-destructive/5" : ""}`}><p className="text-muted-foreground">Past deadline</p><p className="text-2xl font-semibold" data-testid="text-overdue">{s.overdue}</p></div>
          <div className="rounded-lg border p-3"><p className="text-muted-foreground">Due in 2 hours</p><p className="text-2xl font-semibold">{s.due_soon}</p></div>
          <div className="rounded-lg border p-3"><p className="text-muted-foreground">Open (urgent)</p><p className="text-2xl font-semibold">{s.open} <span className="text-sm text-muted-foreground">({s.urgent_open})</span></p></div>
          <div className="rounded-lg border p-3"><p className="text-muted-foreground">On time (30 days)</p><p className="text-2xl font-semibold">{s.closed_30d ? `${Math.round((s.met_30d / s.closed_30d) * 100)}%` : "—"}</p></div>
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Complaints</CardTitle>
          <div className="flex gap-1">{(["open", "closed", "all"] as const).map((v) => (
            <Button key={v} size="sm" variant={view === v ? "default" : "outline"} onClick={() => setView(v)} data-testid={`grievance-view-${v}`}>{v === "open" ? "Open" : v === "closed" ? "Closed" : "All"}</Button>
          ))}</div>
        </CardHeader>
        <CardContent>
          {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : list.length === 0 ? <p className="text-sm text-muted-foreground">Nothing here.</p> : (
            <div className="divide-y rounded-lg border">
              {list.map((g) => (
                <div key={g.id} className="p-3 text-sm space-y-1" data-testid={`grievance-${g.id}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium">{g.ticketRef}</span>
                    <Badge variant={g.slaClass === "standard" ? "outline" : "destructive"}>{g.slaLabel}</Badge>
                    <span className="text-muted-foreground">{g.category}</span>
                    {g.status === "pending" || g.status === "reviewing" ? (
                      <span className={`ml-auto flex items-center gap-1 ${g.overdue ? "text-destructive font-semibold" : g.minutesLeft !== null && g.minutesLeft < 120 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`} data-testid={`grievance-clock-${g.id}`}>
                        {g.overdue ? <AlertTriangle className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />} {left(g.minutesLeft)} · due {when(g.dueAt)}
                      </span>
                    ) : (
                      <span className="ml-auto text-muted-foreground">{g.actionTaken ? ACTIONS.find(([a]) => a === g.actionTaken)?.[1] : g.status} · {when(g.resolvedAt)} {g.metDeadline === false && <Badge variant="destructive" className="ml-1">late</Badge>}</span>
                    )}
                  </div>
                  {g.orderAuthority && <p className="text-xs">Order: {g.orderAuthority} · {g.orderReference}</p>}
                  {g.description && <p className="text-muted-foreground line-clamp-2">{g.description}</p>}
                  <p className="text-xs text-muted-foreground">Received {when(g.createdAt)}{g.reportedEntityType ? ` · about ${g.reportedEntityType}${g.reportedEntityId ? ` #${g.reportedEntityId}` : ""}` : ""}{g.reporterEmail ? ` · reply to ${g.reporterEmail}` : ""}</p>
                  {(g.status === "pending" || g.status === "reviewing") && (
                    <Button size="sm" variant="outline" className="h-7" onClick={() => { setDeciding(g); setAction(g.slaClass === "standard" ? "account_warned" : "content_removed"); }} data-testid={`button-decide-${g.id}`}>Record action and close</Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {policy && q.data && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Timelines</CardTitle>
            <CardDescription>You can make these shorter, never longer than the law (max {q.data.legalMax.resolveDays} days / {q.data.legalMax.urgentHours} h / {q.data.legalMax.nciiHours} h / {q.data.legalMax.govOrderHours} h).</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-5 items-end">
            {([["resolveDays", "Resolve (days)"], ["urgentHours", "Impersonation (hours)"], ["nciiHours", "Intimate / deepfake (hours)"], ["govOrderHours", "Govt / court order (hours)"]] as Array<[keyof Policy, string]>).map(([k, label]) => (
              <div key={k} className="space-y-1"><Label htmlFor={`policy-${k}`} className="text-sm">{label}</Label>
                <Input id={`policy-${k}`} inputMode="numeric" value={policy[k]} onChange={(e) => setPolicy({ ...policy, [k]: Number(e.target.value.replace(/\D/g, "")) || 0 })} data-testid={`input-policy-${k}`} /></div>
            ))}
            <Button onClick={() => savePolicy.mutate()} disabled={savePolicy.isPending} data-testid="button-save-policy">Save</Button>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!deciding} onOpenChange={(o) => !o && setDeciding(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Close {deciding?.ticketRef}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label>What you did</Label>
              <Select value={action} onValueChange={setAction}>
                <SelectTrigger data-testid="select-grievance-action"><SelectValue /></SelectTrigger>
                <SelectContent>{ACTIONS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="space-y-1"><Label htmlFor="admingriev-reply-the-person-who-complaine-1">Reply (the person who complained sees this)</Label>
              <Textarea id="admingriev-reply-the-person-who-complaine-1" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} data-testid="input-grievance-reply" /></div>
            <p className="text-xs text-muted-foreground">Do the action itself (remove content, suspend, restrict) in its own screen first; this records it against the complaint.</p>
          </div>
          <DialogFooter><Button onClick={() => decide.mutate()} disabled={decide.isPending || reply.trim().length < 10} data-testid="button-confirm-decide">Close complaint</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={orderOpen} onOpenChange={setOrderOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Court / government order</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label htmlFor="grievances-issued-by-s1">Issued by</Label><Input id="grievances-issued-by-s1" value={order.authority} onChange={(e) => setOrder({ ...order, authority: e.target.value })} placeholder="e.g. MeitY (Sec 69A) / District Court, Guntur" data-testid="input-order-authority" /></div>
            <div className="space-y-1"><Label htmlFor="grievances-order-number-and-date-s2">Order number and date</Label><Input id="grievances-order-number-and-date-s2" value={order.orderReference} onChange={(e) => setOrder({ ...order, orderReference: e.target.value })} data-testid="input-order-ref" /></div>
            <div className="space-y-1"><Label htmlFor="grievances-when-it-reached-us-the-clock-s-s3">When it reached us (the clock starts here)</Label><Input id="grievances-when-it-reached-us-the-clock-s-s3" type="datetime-local" value={order.receivedAt} onChange={(e) => setOrder({ ...order, receivedAt: e.target.value })} data-testid="input-order-received" /></div>
            <div className="space-y-1"><Label htmlFor="grievances-what-must-be-removed-or-blocke-s4">What must be removed or blocked</Label><Textarea id="grievances-what-must-be-removed-or-blocke-s4" rows={3} value={order.description} onChange={(e) => setOrder({ ...order, description: e.target.value })} data-testid="input-order-description" /></div>
          </div>
          <DialogFooter><Button onClick={() => addOrder.mutate()} disabled={addOrder.isPending} data-testid="button-save-order">Log order</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
