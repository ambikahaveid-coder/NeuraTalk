import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, FileText, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";
import { openInvoice, rupees, taxCall, type TaxInvoice } from "../messaging/TaxInvoicesCard";

/** Super admin: NeuraTalk's GST details (seller on every invoice) and every invoice issued to businesses. */

type Settings = { gstin: string | null; legalName: string; tradeName: string | null; address: string | null; stateCode: string | null; gstRate: number; sacCode: string | null; invoicePrefix: string | null };

export function TaxInvoicesAdminCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const settings = useQuery<{ settings: Settings | null; states: Record<string, string>; rates: number[]; nextNumberExample: string }>({
    queryKey: ["/api/admin/tax-settings"], queryFn: () => taxCall("GET", "/api/admin/tax-settings"),
  });
  const list = useQuery<{ invoices: TaxInvoice[]; missing: number; settingsReady: boolean; last30d: { taxablePaise: number; taxPaise: number; totalPaise: number } }>({
    queryKey: ["/api/admin/tax-invoices", q], queryFn: () => taxCall("GET", `/api/admin/tax-invoices${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  });
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ gstin: "", legalName: "", tradeName: "", address: "", stateCode: "", gstRate: "18", sacCode: "998422", invoicePrefix: "NT" });

  useEffect(() => {
    const s = settings.data?.settings;
    if (s) setF({ gstin: s.gstin ?? "", legalName: s.legalName ?? "", tradeName: s.tradeName ?? "", address: s.address ?? "", stateCode: s.stateCode ?? "", gstRate: String(s.gstRate ?? 18), sacCode: s.sacCode ?? "998422", invoicePrefix: s.invoicePrefix ?? "NT" });
    else if (settings.data && !s) setEditing(true);
  }, [settings.data]);

  const fail = (e: Error) => toast({ title: "Not done", description: e.message, variant: "destructive" });
  const save = useMutation({
    mutationFn: () => taxCall("PUT", "/api/admin/tax-settings", {
      gstin: f.gstin.trim() || null, legalName: f.legalName, tradeName: f.tradeName || null, address: f.address,
      stateCode: f.stateCode || null, gstRate: Number(f.gstRate), sacCode: f.sacCode, invoicePrefix: f.invoicePrefix,
    }),
    onSuccess: () => { toast({ title: "GST details saved" }); setEditing(false); qc.invalidateQueries({ queryKey: ["/api/admin/tax-settings"] }); qc.invalidateQueries({ queryKey: ["/api/admin/tax-invoices"] }); },
    onError: fail,
  });
  const issueMissing = useMutation({
    mutationFn: () => taxCall<{ issued: number; failed: number }>("POST", "/api/admin/tax-invoices/issue-missing", {}),
    onSuccess: (r) => { toast({ title: `${r.issued} invoice(s) issued`, description: r.failed ? `${r.failed} couldn't be issued; see server logs.` : undefined }); qc.invalidateQueries({ queryKey: ["/api/admin/tax-invoices"] }); },
    onError: fail,
  });

  const s = settings.data?.settings;
  const data = list.data;
  const gstinState = /^\d{2}/.test(f.gstin) ? f.gstin.slice(0, 2) : null;

  return (
    <Card data-testid="card-tax-admin">
      <CardHeader className="flex flex-row items-start justify-between space-y-0 gap-2">
        <div>
          <CardTitle className="text-base flex items-center gap-2"><FileText className="h-4 w-4" /> GST invoices</CardTitle>
          <CardDescription>Every confirmed payment gets a numbered invoice automatically. Check these details with your CA.</CardDescription>
        </div>
        <Button size="sm" variant="outline" data-testid="button-invoices-csv" onClick={async () => {
          const res = await fetch("/api/admin/tax-invoices.csv", { headers: { Authorization: `Bearer ${getAuthToken() ?? ""}` } });
          const url = URL.createObjectURL(await res.blob());
          const a = document.createElement("a"); a.href = url; a.download = "neuratalk-invoices.csv"; a.click(); URL.revokeObjectURL(url);
        }}><Download className="mr-1 h-4 w-4" /> For GST return (CSV)</Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {!editing && s ? (
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3 text-sm" data-testid="text-seller-details">
            <div className="space-y-0.5">
              <p className="font-medium">{s.legalName}{s.tradeName ? ` (${s.tradeName})` : ""}</p>
              <p className="text-muted-foreground">{s.gstin ? `GSTIN ${s.gstin} · GST ${s.gstRate}% · SAC ${s.sacCode}` : "No GSTIN: invoices are issued as Bill of Supply with no GST"}</p>
              <p className="text-muted-foreground">{s.address}</p>
              <p className="text-muted-foreground">Next number: <span className="font-mono">{settings.data?.nextNumberExample}</span></p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setEditing(true)} data-testid="button-edit-seller">Edit</Button>
          </div>
        ) : (
          <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
            {!s && <p className="sm:col-span-2 flex items-center gap-2 text-sm text-amber-600 dark:text-amber-400"><AlertTriangle className="h-4 w-4" /> Fill these in. Until then no invoices are issued.</p>}
            <div className="space-y-1"><Label htmlFor="seller-gstin">GSTIN (leave empty if not registered)</Label>
              <Input id="seller-gstin" value={f.gstin} maxLength={15} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase(), gstRate: e.target.value ? f.gstRate : "0" })} data-testid="input-seller-gstin" /></div>
            <div className="space-y-1"><Label htmlFor="seller-name">Legal name</Label>
              <Input id="seller-name" value={f.legalName} maxLength={120} onChange={(e) => setF({ ...f, legalName: e.target.value })} data-testid="input-seller-name" /></div>
            <div className="space-y-1"><Label htmlFor="seller-trade">Trade name (optional)</Label>
              <Input id="seller-trade" value={f.tradeName} maxLength={120} onChange={(e) => setF({ ...f, tradeName: e.target.value })} /></div>
            <div className="space-y-1"><Label>State</Label>
              <Select value={gstinState ?? f.stateCode} disabled={!!gstinState} onValueChange={(v) => setF({ ...f, stateCode: v })}>
                <SelectTrigger data-testid="select-seller-state"><SelectValue placeholder="Pick state" /></SelectTrigger>
                <SelectContent>{Object.entries(settings.data?.states ?? {}).map(([c, n]) => <SelectItem key={c} value={c}>{n}</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="space-y-1 sm:col-span-2"><Label htmlFor="seller-address">Registered address</Label>
              <Textarea id="seller-address" rows={2} value={f.address} maxLength={400} onChange={(e) => setF({ ...f, address: e.target.value })} data-testid="input-seller-address" /></div>
            <div className="space-y-1"><Label>GST rate</Label>
              <Select value={f.gstRate} onValueChange={(v) => setF({ ...f, gstRate: v })}>
                <SelectTrigger data-testid="select-seller-rate"><SelectValue /></SelectTrigger>
                <SelectContent>{(settings.data?.rates ?? [0, 5, 18, 40]).map((r) => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="space-y-1"><Label htmlFor="seller-sac">SAC code</Label>
              <Input id="seller-sac" value={f.sacCode} maxLength={8} onChange={(e) => setF({ ...f, sacCode: e.target.value.replace(/\D/g, "") })} data-testid="input-seller-sac" /></div>
            <div className="space-y-1"><Label htmlFor="seller-prefix">Invoice prefix (1–4 letters/digits)</Label>
              <Input id="seller-prefix" value={f.invoicePrefix} maxLength={4} onChange={(e) => setF({ ...f, invoicePrefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} data-testid="input-seller-prefix" /></div>
            <div className="flex items-end justify-end gap-2">
              {s && <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
              <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-seller">{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save</Button>
            </div>
          </div>
        )}

        {data && (
          <div className="grid gap-3 sm:grid-cols-3 text-sm">
            <div className="rounded-lg border p-3"><p className="text-muted-foreground">Invoiced (30 days)</p><p className="text-lg font-semibold">{rupees(data.last30d.totalPaise)}</p></div>
            <div className="rounded-lg border p-3"><p className="text-muted-foreground">GST collected (30 days)</p><p className="text-lg font-semibold">{rupees(data.last30d.taxPaise)}</p></div>
            <div className="rounded-lg border p-3 flex items-center justify-between gap-2">
              <div><p className="text-muted-foreground">Payments without invoice</p><p className="text-lg font-semibold" data-testid="text-missing-invoices">{data.missing}</p></div>
              {data.missing > 0 && data.settingsReady && <Button size="sm" onClick={() => issueMissing.mutate()} disabled={issueMissing.isPending} data-testid="button-issue-missing">Issue now</Button>}
            </div>
          </div>
        )}

        <Input placeholder="Search invoice no, business or payment ref" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-invoice-search" />
        {list.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : (data?.invoices ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">No invoices yet.</p>
        ) : (
          <div className="divide-y rounded-lg border max-h-[420px] overflow-auto">
            {data!.invoices.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm" data-testid={`admin-invoice-${inv.id}`}>
                <div>
                  <div className="font-medium">{inv.number} · {inv.businessName} <Badge variant="outline" className="ml-1">{inv.type === "bill_of_supply" ? "Bill of supply" : "Tax invoice"}</Badge></div>
                  <p className="text-xs text-muted-foreground">
                    {new Date(inv.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })} · {rupees(inv.totalPaise)}
                    {inv.taxPaise > 0 ? ` (GST ${rupees(inv.taxPaise)})` : ""}{inv.customerGstin ? ` · GSTIN ${inv.customerGstin}` : ""}{inv.paymentReference ? ` · ref ${inv.paymentReference}` : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => openInvoice(`/api/admin/tax-invoices/${inv.id}/link`).catch(fail)}>Open</Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
