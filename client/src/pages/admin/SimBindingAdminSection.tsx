import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, LogOut, Smartphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";

/** Super admin: SIM binding (DoT Telecom Cyber Security rules) — is each account's SIM still in the phone? */

type Mode = "off" | "monitor" | "notify" | "enforce";
type Policy = {
  mode: Mode; checkHours: number; graceHours: number; grandfatherCutoff: string; grandfatherUntil: string | null;
  allowIos: boolean; linkedMaxHours: number; maxLinkedDevices: number;
};
type Problem = { userId: number; name: string | null; phone: string | null; status: string; platform: string | null; lastCheckAt: string | null; lastOkAt: string | null; existing: boolean };
type Data = { policy: Policy; counts: Record<string, number>; problems: Problem[] };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken() ?? ""}` }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || data?.message || `Request failed (${res.status})`);
  return data as T;
}
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

const MODES: Array<[Mode, string, string]> = [
  ["off", "Off", "No SIM checks at all."],
  ["monitor", "Watch only", "Phones report their SIM; nobody is shown anything. Use this to see the numbers first."],
  ["notify", "Warn people", "People with a missing or different SIM see a banner, and their browser logins are signed out."],
  ["enforce", "Block", "New accounts without the SIM cannot send messages or start calls. Existing accounts are only warned until the date below."],
];
const STATUS: Record<string, string> = { no_sim: "No SIM", number_mismatch: "Different number", sim_changed: "SIM changed", ok: "Not checked lately" };

export function SimBindingAdminSection() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const q = useQuery<Data>({ queryKey: ["/api/admin/sim-binding"], queryFn: () => call<Data>("GET", "/api/admin/sim-binding") });
  const [form, setForm] = useState<Policy | null>(null);
  useEffect(() => { if (q.data?.policy) setForm(q.data.policy); }, [q.data?.policy]);

  const save = useMutation({
    mutationFn: (p: Partial<Policy>) => call<{ policy: Policy }>("PUT", "/api/admin/sim-binding", p),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["/api/admin/sim-binding"] }); toast({ title: "SIM rules saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const signOut = useMutation({
    mutationFn: (userId: number) => call<{ signedOut: number }>("POST", `/api/admin/users/${userId}/sign-out-linked`),
    onSuccess: (r) => toast({ title: r.signedOut ? `Signed out ${r.signedOut} linked device${r.signedOut === 1 ? "" : "s"}` : "No linked devices were signed in" }),
    onError: (e: Error) => toast({ title: "Could not sign out", description: e.message, variant: "destructive" }),
  });

  if (q.isLoading || !form) return <div className="flex justify-center p-10"><Loader2 className="w-6 h-6 animate-spin" /></div>;
  if (q.error) return <p className="text-destructive">{(q.error as Error).message}</p>;
  const c = q.data!.counts;
  const tiles: Array<[string, number | undefined, string]> = [
    ["Linked", c.linked, "SIM checked and matches"], ["Problem", c.problem, "No SIM / different number"],
    ["Not checked lately", c.stale, "Phone hasn't reported in time"], ["iPhone", c.ios, "iOS can't read the SIM"],
    ["Never checked", c.notChecked, "Old app version or web only"],
  ];
  const set = <K extends keyof Policy>(k: K, v: Policy[K]) => setForm({ ...form, [k]: v });

  return (
    <div className="space-y-6" data-testid="sim-admin">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {tiles.map(([label, n, hint]) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-2xl font-semibold" data-testid={`sim-count-${label.toLowerCase().replace(/\s+/g, "-")}`}>{n ?? 0}</div>
            <div className="text-sm font-medium">{label}</div>
            <div className="text-xs text-muted-foreground">{hint}</div>
          </CardContent></Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Smartphone className="w-5 h-5" /> SIM binding rules</CardTitle>
          <CardDescription>
            India's telecom rules ask messaging apps to work only while the SIM of the registered number is in the phone, and to sign out
            browser logins regularly. Android apps can read the SIM; iPhones cannot, so they are allowed or not by the switch below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label>What happens</Label>
            <Select value={form.mode} onValueChange={(v) => set("mode", v as Mode)}>
              <SelectTrigger className="max-w-sm" data-testid="select-sim-mode"><SelectValue /></SelectTrigger>
              <SelectContent>{MODES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">{MODES.find((m) => m[0] === form.mode)?.[2]}</p>
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label htmlFor="sim-check">Check every (hours, max 24)</Label>
              <Input id="sim-check" type="number" min={1} max={24} value={form.checkHours} onChange={(e) => set("checkHours", Number(e.target.value))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-grace">Extra time before "not checked" (hours)</Label>
              <Input id="sim-grace" type="number" min={0} max={48} value={form.graceHours} onChange={(e) => set("graceHours", Number(e.target.value))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-linked-hours">Sign out browser logins after (hours, 0 = keep)</Label>
              <Input id="sim-linked-hours" data-testid="input-sim-linked-hours" type="number" min={0} max={720} value={form.linkedMaxHours} onChange={(e) => set("linkedMaxHours", Number(e.target.value))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-max-devices">Most browser logins per account</Label>
              <Input id="sim-max-devices" data-testid="input-sim-max-devices" type="number" min={1} max={10} value={form.maxLinkedDevices} onChange={(e) => set("maxLinkedDevices", Number(e.target.value))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-gf-until">Existing accounts: only warn until (blank = always warn only)</Label>
              <Input id="sim-gf-until" data-testid="input-sim-grandfather-until" type="date" value={form.grandfatherUntil ? form.grandfatherUntil.slice(0, 10) : ""}
                onChange={(e) => set("grandfatherUntil", e.target.value ? new Date(`${e.target.value}T23:59:59+05:30`).toISOString() : null)} />
              <p className="text-xs text-muted-foreground">"Existing" = joined before {when(form.grandfatherCutoff)}.</p>
            </div>
            <div className="flex items-center gap-3 pt-6">
              <Switch id="sim-ios" checked={form.allowIos} onCheckedChange={(v) => set("allowIos", v)} data-testid="switch-sim-ios" />
              <Label htmlFor="sim-ios">Allow iPhones (they can't prove the SIM)</Label>
            </div>
          </div>
          <Button onClick={() => save.mutate(form)} disabled={save.isPending} data-testid="button-sim-save">
            {save.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save rules
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Accounts with a SIM problem</CardTitle>
          <CardDescription>Phone numbers are partly hidden. If someone reports a lost or stolen phone, sign out their browser logins here.</CardDescription>
        </CardHeader>
        <CardContent>
          {q.data!.problems.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="sim-problems-empty">No problems right now.</p> : (
            <div className="divide-y" data-testid="sim-problems">
              {q.data!.problems.map((p) => (
                <div key={p.userId} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="flex-1 min-w-[12rem]">
                    <div className="font-medium">{p.name ?? `User ${p.userId}`} <span className="text-muted-foreground text-sm">{p.phone}</span></div>
                    <div className="text-xs text-muted-foreground">Last check {when(p.lastCheckAt)} · last OK {when(p.lastOkAt)}{p.platform ? ` · ${p.platform}` : ""}</div>
                  </div>
                  <Badge variant={p.status === "ok" ? "secondary" : "destructive"}>{STATUS[p.status] ?? p.status}</Badge>
                  {p.existing && <Badge variant="outline">Existing account</Badge>}
                  <Button size="sm" variant="outline" onClick={() => signOut.mutate(p.userId)} disabled={signOut.isPending} data-testid={`button-sim-signout-${p.userId}`}>
                    <LogOut className="w-4 h-4 mr-1" /> Sign out browser logins
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
