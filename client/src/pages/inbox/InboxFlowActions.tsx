import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, FileText, Loader2, PhoneCall } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useAuthedObjectUrl } from "@/lib/authed-media";
import { callPermissionLabel, type CallPermission } from "@/components/BusinessFlowCards";

/**
 * Inbox composer actions for WhatsApp-style forms (Flows) and call permission:
 * "Send a form" and "Ask to call", plus the customer's call permission.
 */
export function InboxFlowActions({ businessId, conversationId, customerId, typed, onSent }: {
  businessId: number; conversationId: number; customerId: number | null; typed: string; onSent: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [formsOpen, setFormsOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const permKey = ["/api/business", businessId, "customers", customerId, "call-permission"];
  const perm = useQuery<{ permission: CallPermission & { canRequest: boolean } }>({
    queryKey: permKey,
    enabled: customerId != null,
    queryFn: async () => (await apiRequest("GET", `/api/business/${businessId}/customers/${customerId}/call-permission`)).json(),
  });
  const forms = useQuery<{ forms: Array<{ id: number; title: string; fields: unknown[]; screens?: unknown[]; responses?: number }> }>({
    queryKey: ["/api/business", businessId, "forms"],
    enabled: formsOpen,
    queryFn: async () => (await apiRequest("GET", `/api/business/${businessId}/forms`)).json(),
  });
  const problem = (e: unknown, fallback: string) => {
    const text = String((e as Error)?.message ?? "");
    const m = /"error":"([^"]+)"/.exec(text);
    return m?.[1] ?? fallback;
  };

  const askToCall = async () => {
    setBusy("call");
    try {
      await apiRequest("POST", `/api/business/${businessId}/conversations/${conversationId}/call-permission`, typed.trim() ? { text: typed.trim() } : {});
      toast({ title: "Asked to call", description: "The customer can allow calls for 7 days or always." });
      onSent();
    } catch (e) {
      toast({ title: "Not sent", description: problem(e, "Could not ask. Try again."), variant: "destructive" });
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: permKey });
    }
  };
  const sendForm = async (formId: number) => {
    setBusy(`form-${formId}`);
    try {
      await apiRequest("POST", `/api/business/${businessId}/conversations/${conversationId}/form`, { formId });
      setFormsOpen(false);
      onSent();
    } catch (e) {
      toast({ title: "Form not sent", description: problem(e, "Could not send. Try again."), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const p = perm.data?.permission;
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Ask the customer for permission to call"
        title={`Calls: ${callPermissionLabel(p)}${p && p.status === "none" && !p.canRequest ? " — you can ask again later (1 a day, 2 a week)" : ""}`}
        disabled={busy === "call" || (p ? p.status !== "none" || !p.canRequest : false)}
        onClick={askToCall}
        data-testid="button-inbox-ask-call"
      >
        {busy === "call" ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneCall className={p && p.status !== "none" ? "w-4 h-4 text-green-600" : "w-4 h-4"} />}
      </Button>
      <Button variant="ghost" size="icon" aria-label="Send a form" onClick={() => setFormsOpen(true)} data-testid="button-inbox-send-form">
        <ClipboardList className="w-4 h-4" />
      </Button>
      <Dialog open={formsOpen} onOpenChange={setFormsOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Send a form</DialogTitle></DialogHeader>
          {forms.isLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (forms.data?.forms ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No forms yet. Make one in Messaging → Forms.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {forms.data!.forms.map((f) => (
                <Button key={f.id} variant="outline" className="justify-start h-auto py-2" disabled={!!busy} onClick={() => sendForm(f.id)} data-testid={`inbox-form-${f.id}`}>
                  {busy === `form-${f.id}` ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ClipboardList className="w-4 h-4 mr-2" />}
                  <span className="text-left">
                    <span className="block font-medium">{f.title}</span>
                    <span className="block text-xs text-muted-foreground">{f.fields.length} questions{(f.screens?.length ?? 0) > 1 ? ` · ${f.screens!.length} screens` : ""} · {f.responses ?? 0} answers</span>
                  </span>
                </Button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A photo or document a customer sent in a form, opened with the viewer's login. */
export function FormFileAnswer({ label, path, kind }: { label: string; path: string; kind: "photo" | "document" }) {
  const { url } = useAuthedObjectUrl(path);
  if (kind === "photo") {
    return (
      <div>
        <p className="text-muted-foreground">{label}</p>
        {url ? <a href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt={label} className="mt-1 max-h-40 rounded border object-contain" /></a> : <Loader2 className="w-4 h-4 animate-spin" />}
      </div>
    );
  }
  return url
    ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline"><FileText className="w-3.5 h-3.5" />{label}: open file</a>
    : <span className="text-muted-foreground">{label}: loading…</span>;
}
