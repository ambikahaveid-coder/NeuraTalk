import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { History, KeyRound, Loader2, LogOut } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";

/** Super admin: "who did what, when" for a company or a user, and sign a user out everywhere. */

type Event = { at: string; kind: string; title: string; byId: number | null; by: string | null; detail: string | null };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken() ?? ""}` }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || data?.message || `Request failed (${res.status})`);
  return data as T;
}
const when = (s: string) => new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const KIND: Record<string, string> = {
  account: "Account", verification: "Blue tick", name: "Name", enforcement: "Action", appeal: "Review", template: "Template",
  log: "Log", session: "Sign-in", suspension: "Suspension",
};

function Timeline({ events: all, testid }: { events: Event[]; testid: string }) {
  // Decisions (approvals, suspensions, reviews, sign-outs…) first; plain log rows only when asked.
  const decisions = all.filter((e) => e.kind !== "log" || /force logout|rotat|revok|passkey/i.test(e.title));
  const [everything, setEverything] = useState(false);
  const events = everything || decisions.length === 0 ? all : decisions;
  if (!all.length) return <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>;
  return (
    <div className="space-y-2">
    <div className="flex gap-1">
      <Button size="sm" variant={!everything ? "default" : "outline"} className="h-7" onClick={() => setEverything(false)} data-testid={`${testid}-decisions`}>Decisions ({decisions.length})</Button>
      <Button size="sm" variant={everything ? "default" : "outline"} className="h-7" onClick={() => setEverything(true)} data-testid={`${testid}-all`}>All activity ({all.length})</Button>
    </div>
    <ol className="space-y-3 max-h-[55vh] overflow-y-auto pr-1" data-testid={testid}>
      {events.map((e, i) => (
        <li key={i} className="border-l-2 pl-3 text-sm" data-testid={`${testid}-event`}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={e.kind === "log" ? "outline" : "secondary"} className="text-[10px]">{KIND[e.kind] ?? e.kind}</Badge>
            <span className="font-medium">{e.title}</span>
          </div>
          <div className="text-xs text-muted-foreground">{when(e.at)}{e.by ? ` · by ${e.by}` : ""}</div>
          {e.detail && <div className="text-xs mt-0.5 break-words">{e.detail}</div>}
        </li>
      ))}
    </ol>
    </div>
  );
}

export function CompanyHistoryButton({ orgId, name }: { orgId: number; name: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery<{ events: Event[]; company: { status: string; dataRetentionDays: number | null } }>({
    queryKey: ["/api/admin/history/company", orgId], enabled: open,
    queryFn: () => call("GET", `/api/admin/history/company/${orgId}`),
  });
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid={`button-company-history-${orgId}`}><History className="w-3 h-3 mr-1" />History</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{name}: history</DialogTitle>
            <DialogDescription>Who approved, suspended, verified or changed this company, and when.{q.data?.company?.dataRetentionDays ? ` Keeps call data ${q.data.company.dataRetentionDays} days.` : ""}</DialogDescription>
          </DialogHeader>
          {q.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : q.error ? <p className="text-destructive text-sm">{(q.error as Error).message}</p> : <Timeline events={q.data?.events ?? []} testid="company-history" />}
        </DialogContent>
      </Dialog>
    </>
  );
}

type UserH = { user: { name: string; phone: string | null; role: string }; signedIn: { phones: number; browsers: number }; sim: { status: string } | null; events: Event[] };

export function UserHistoryButton({ userId, name }: { userId: number; name: string }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const q = useQuery<UserH>({ queryKey: ["/api/admin/history/user", userId], enabled: open, queryFn: () => call("GET", `/api/admin/history/user/${userId}`) });
  const out = useMutation({
    mutationFn: () => call<{ terminatedCount: number }>("POST", `/api/admin/users/${userId}/force-logout`, { reason }),
    onSuccess: (r) => { toast({ title: r.terminatedCount ? `Signed out of ${r.terminatedCount} device${r.terminatedCount === 1 ? "" : "s"}` : "Wasn't signed in anywhere" }); setReason(""); q.refetch(); },
    onError: (e: Error) => toast({ title: "Couldn't sign out", description: e.message, variant: "destructive" }),
  });
  const keys = useQuery<{ passkeys: { id: number; name: string }[] }>({ queryKey: ["/api/admin/users/passkeys", userId], enabled: open, queryFn: () => call("GET", `/api/admin/users/${userId}/passkeys`) });
  const dropKeys = useMutation({
    mutationFn: () => call<{ removed: number }>("DELETE", `/api/admin/users/${userId}/passkeys`, { reason }),
    onSuccess: (r) => { toast({ title: `Removed ${r.removed} passkey${r.removed === 1 ? "" : "s"}` }); keys.refetch(); q.refetch(); },
    onError: (e: Error) => toast({ title: "Couldn't remove passkeys", description: e.message, variant: "destructive" }),
  });
  const keyCount = keys.data?.passkeys.length ?? 0;
  const d = q.data;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid={`button-user-history-${userId}`}><History className="w-3 h-3 mr-1" />History</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>
              {d ? `${d.user.role}${d.user.phone ? ` · ${d.user.phone}` : ""} · signed in on ${d.signedIn.phones} phone${d.signedIn.phones === 1 ? "" : "s"} and ${d.signedIn.browsers} browser${d.signedIn.browsers === 1 ? "" : "s"}${d.sim ? ` · SIM: ${d.sim.status.replace(/_/g, " ")}` : ""}` : "Loading…"}
            </DialogDescription>
          </DialogHeader>
          {q.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : q.error ? <p className="text-destructive text-sm">{(q.error as Error).message}</p> : <Timeline events={d?.events ?? []} testid="user-history" />}
          <DialogFooter className="flex-col sm:flex-row gap-2 sm:items-center">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (e.g. phone stolen)" className="sm:flex-1" data-testid="input-force-logout-reason" />
            <Button variant="destructive" onClick={() => out.mutate()} disabled={out.isPending || (d ? d.signedIn.phones + d.signedIn.browsers === 0 : false)} data-testid="button-force-logout">
              {out.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <LogOut className="w-4 h-4 mr-1" />}Sign out everywhere
            </Button>
            <Button variant="outline" onClick={() => dropKeys.mutate()} disabled={dropKeys.isPending || keyCount === 0} data-testid="button-remove-passkeys" title="If someone else got into this account">
              {dropKeys.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <KeyRound className="w-4 h-4 mr-1" />}Remove passkeys ({keyCount})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
