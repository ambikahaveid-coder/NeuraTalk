import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";

/** The business's GST details and its GST invoices for every payment to NeuraTalk. */

export interface TaxInvoice {
  id: number; number: string; businessName?: string; type: "tax_invoice" | "bill_of_supply"; date: string;
  taxablePaise: number; taxPaise: number; totalPaise: number; gstRate: number; customerGstin: string | null; paymentReference: string | null;
}
interface TaxDetails { gstin: string | null; legalName: string; address: string | null; stateCode: string | null }

export async function taxCall<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${getAuthToken()}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : `Request failed (${res.status})`);
  return json as T;
}

export const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Opens the invoice in a new tab from a short-lived link (works without sending the login token). */
export async function openInvoice(linkPath: string) {
  const win = window.open("", "_blank");
  try {
    const { url } = await taxCall<{ url: string }>("GET", linkPath);
    if (win) win.location.href = url; else window.location.href = url;
  } catch (e) {
    win?.close();
    throw e;
  }
}

export default function TaxInvoicesCard({ base }: { base: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const details = useQuery<{ details: TaxDetails | null; states: Record<string, string> }>({
    queryKey: [base, "tax-details"], queryFn: () => taxCall("GET", `${base}/tax-details`),
  });
  const list = useQuery<{ invoices: TaxInvoice[] }>({ queryKey: [base, "invoices"], queryFn: () => taxCall("GET", `${base}/invoices`) });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ gstin: "", legalName: "", address: "", stateCode: "" });

  useEffect(() => {
    const d = details.data?.details;
    if (d) setForm({ gstin: d.gstin ?? "", legalName: d.legalName ?? "", address: d.address ?? "", stateCode: d.stateCode ?? "" });
  }, [details.data]);

  const save = useMutation({
    mutationFn: () => taxCall("PUT", `${base}/tax-details`, { gstin: form.gstin.trim() || null, legalName: form.legalName, address: form.address, stateCode: form.stateCode || null }),
    onSuccess: (r: any) => { toast({ title: "GST details saved", description: r.note }); setEditing(false); qc.invalidateQueries({ queryKey: [base, "tax-details"] }); },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });

  const d = details.data?.details;
  const states = Object.entries(details.data?.states ?? {});
  const invoices = list.data?.invoices ?? [];

  return (
    <Card data-testid="card-tax-invoices">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><FileText className="h-4 w-4" /> GST invoices</CardTitle>
        <CardDescription>You get a GST invoice for every payment NeuraTalk confirms. Add your GSTIN to claim input tax credit.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!editing ? (
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3 text-sm">
            {d ? (
              <div className="space-y-0.5" data-testid="text-tax-details">
                <p className="font-medium">{d.legalName}</p>
                <p className="text-muted-foreground">{d.gstin ? `GSTIN ${d.gstin}` : "No GSTIN (unregistered)"}{d.stateCode && details.data?.states[d.stateCode] ? ` · ${details.data.states[d.stateCode]}` : ""}</p>
                {d.address && <p className="text-muted-foreground">{d.address}</p>}
              </div>
            ) : <p className="text-muted-foreground">Add your billing name and address so invoices carry them.</p>}
            <Button size="sm" variant="outline" onClick={() => setEditing(true)} data-testid="button-edit-tax">{d ? "Edit" : "Add GST details"}</Button>
          </div>
        ) : (
          <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="tax-gstin">GSTIN (optional)</Label>
              <Input id="tax-gstin" value={form.gstin} maxLength={15} placeholder="36ABCDE1234F1Z5" onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} data-testid="input-tax-gstin" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="tax-name">Legal name</Label>
              <Input id="tax-name" value={form.legalName} maxLength={120} onChange={(e) => setForm({ ...form, legalName: e.target.value })} data-testid="input-tax-name" />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="tax-address">Billing address</Label>
              <Textarea id="tax-address" value={form.address} maxLength={400} rows={2} onChange={(e) => setForm({ ...form, address: e.target.value })} data-testid="input-tax-address" />
            </div>
            <div className="space-y-1">
              <Label>State</Label>
              <Select value={form.gstin.length >= 2 && /^\d{2}/.test(form.gstin) ? form.gstin.slice(0, 2) : form.stateCode} disabled={/^\d{2}/.test(form.gstin)} onValueChange={(v) => setForm({ ...form, stateCode: v })}>
                <SelectTrigger data-testid="select-tax-state"><SelectValue placeholder="Pick state" /></SelectTrigger>
                <SelectContent>{states.map(([code, name]) => <SelectItem key={code} value={code}>{name}</SelectItem>)}</SelectContent>
              </Select>
              {/^\d{2}/.test(form.gstin) && <p className="text-xs text-muted-foreground">Taken from your GSTIN.</p>}
            </div>
            <div className="flex items-end justify-end gap-2">
              <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
              <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-tax">{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save</Button>
            </div>
          </div>
        )}

        {list.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">No invoices yet. One appears here when NeuraTalk confirms your payment.</p>
        ) : (
          <div className="divide-y rounded-lg border">
            {invoices.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm" data-testid={`row-invoice-${inv.id}`}>
                <div>
                  <div className="font-medium">{inv.number} <Badge variant="outline" className="ml-1">{inv.type === "bill_of_supply" ? "Bill of supply" : "Tax invoice"}</Badge></div>
                  <p className="text-xs text-muted-foreground">
                    {new Date(inv.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                    {" · "}{rupees(inv.totalPaise)}{inv.taxPaise > 0 ? ` (GST ${rupees(inv.taxPaise)})` : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" data-testid={`button-open-invoice-${inv.id}`}
                  onClick={() => openInvoice(`${base}/invoices/${inv.id}/link`).catch((e: Error) => toast({ title: "Couldn't open", description: e.message, variant: "destructive" }))}>
                  Open / PDF
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
