import { useState } from "react";
import { ClipboardList, CheckCircle2, ExternalLink, FileUp, ImagePlus, Loader2, Phone, PhoneOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useUpload } from "@/hooks/use-upload";
import { cn } from "@/lib/utils";

/**
 * Customer side of business forms (like WhatsApp Flows) and call permission
 * requests, used by the web business chat. The server re-checks everything
 * (forms.ts checkAnswer, call-permissions.ts).
 */

export type FlowField = {
  id: string; label: string;
  type: "text" | "long_text" | "number" | "date" | "choice" | "dropdown" | "checkboxes" | "opt_in" | "phone" | "email" | "photo" | "document";
  required?: boolean; options?: string[]; screen?: number; link?: string;
};
export type FlowForm = { id: number; title: string; intro?: string | null; fields: FlowField[]; screens?: Array<{ title: string }> };
export type FlowAnswers = Record<string, string | string[] | boolean>;

/** Problems on one screen (same rules as the server), or null. */
export function screenProblem(fields: FlowField[], answers: FlowAnswers): string | null {
  for (const f of fields) {
    const v = answers[f.id];
    const empty = v === undefined || v === "" || v === false || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (f.required) return f.type === "opt_in" ? "Please tick the box to agree." : `"${f.label}" is required.`;
      continue;
    }
    const s = typeof v === "string" ? v.trim() : "";
    if (f.type === "number" && !/^-?\d+(\.\d+)?$/.test(s)) return `"${f.label}" must be a number.`;
    if (f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return `"${f.label}" must be an email address.`;
    if (f.type === "phone" && !(s.replace(/\D/g, "").length >= 10 && s.replace(/\D/g, "").length <= 15)) return `"${f.label}" must be a phone number.`;
  }
  return null;
}

export function FormMessageCard({ form, submitted, onSubmit }: { form: FlowForm; submitted: boolean; onSubmit?: (answers: FlowAnswers) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border bg-card p-3 space-y-2" data-testid="form-card">
      <div className="flex items-center gap-2">
        <ClipboardList className="w-4 h-4 text-primary shrink-0" />
        <p className="font-semibold text-sm">{form.title}</p>
      </div>
      {form.intro && <p className="text-xs text-muted-foreground">{form.intro}</p>}
      {submitted ? (
        <p className="flex items-center gap-1.5 text-sm text-green-600 dark:text-green-400" data-testid="form-sent"><CheckCircle2 className="w-4 h-4" />Sent</p>
      ) : (
        <Button size="sm" variant="secondary" className="w-full" disabled={!onSubmit} onClick={() => setOpen(true)} data-testid="button-form-open">Fill in</Button>
      )}
      {open && onSubmit && <FormFillDialog form={form} onClose={() => setOpen(false)} onSubmit={onSubmit} />}
    </div>
  );
}

function FormFillDialog({ form, onClose, onSubmit }: { form: FlowForm; onClose: () => void; onSubmit: (answers: FlowAnswers) => Promise<void> }) {
  const screens = Math.max(1, form.screens?.length ?? 0);
  const [screen, setScreen] = useState(1);
  const [answers, setAnswers] = useState<FlowAnswers>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { uploadFile, isUploading } = useUpload();
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const fields = form.fields.filter((f) => (f.screen ?? 1) === screen);
  const set = (id: string, v: FlowAnswers[string]) => { setAnswers((a) => ({ ...a, [id]: v })); setError(null); };
  const last = screen === screens;

  const next = async () => {
    const problem = screenProblem(fields, answers);
    if (problem) { setError(problem); return; }
    if (!last) { setScreen(screen + 1); return; }
    setBusy(true);
    try {
      await onSubmit(answers);
      onClose();
    } catch (e) {
      setError((e as Error).message || "Could not send. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="form-dialog">
        <DialogHeader>
          <DialogTitle>{form.screens?.[screen - 1]?.title || form.title}</DialogTitle>
          {screens > 1 && <p className="text-xs text-muted-foreground" data-testid="form-step">Step {screen} of {screens}</p>}
        </DialogHeader>
        {screen === 1 && form.intro && <p className="text-sm text-muted-foreground">{form.intro}</p>}
        <div className="space-y-4">
          {fields.map((f) => {
            const label = `${f.label}${f.required ? " *" : ""}`;
            const v = answers[f.id];
            if (f.type === "opt_in") {
              return (
                <label key={f.id} className="flex items-start gap-2 text-sm" data-testid={`form-field-${f.id}`}>
                  <Checkbox checked={v === true} onCheckedChange={(c) => set(f.id, c === true)} aria-label={f.label} />
                  <span>{label}{f.link && <> <a href={f.link} target="_blank" rel="noopener noreferrer" className="text-primary underline inline-flex items-center gap-0.5">Read<ExternalLink className="w-3 h-3" /></a></>}</span>
                </label>
              );
            }
            return (
              <div key={f.id} className="space-y-1.5" data-testid={`form-field-${f.id}`}>
                <p className="text-sm font-medium">{label}</p>
                {f.type === "choice" && (
                  <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={f.label}>
                    {(f.options ?? []).map((o) => (
                      <label key={o} className={cn("flex items-center gap-2 rounded-md border px-3 py-2 text-sm cursor-pointer", v === o && "border-primary bg-primary/5")}>
                        <input type="radio" name={f.id} checked={v === o} onChange={() => set(f.id, o)} />{o}
                      </label>
                    ))}
                  </div>
                )}
                {f.type === "checkboxes" && (
                  <div className="flex flex-col gap-1.5">
                    {(f.options ?? []).map((o) => {
                      const list = Array.isArray(v) ? v : [];
                      return (
                        <label key={o} className="flex items-center gap-2 text-sm">
                          <Checkbox checked={list.includes(o)} onCheckedChange={(c) => set(f.id, c === true ? [...list, o] : list.filter((x) => x !== o))} aria-label={o} />{o}
                        </label>
                      );
                    })}
                  </div>
                )}
                {f.type === "dropdown" && (
                  <select className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={typeof v === "string" ? v : ""} onChange={(e) => set(f.id, e.target.value)} aria-label={f.label}>
                    <option value="">Choose…</option>
                    {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                )}
                {(f.type === "photo" || f.type === "document") && (
                  <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={isUploading} asChild>
                      <label className="cursor-pointer">
                        {isUploading ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : f.type === "photo" ? <ImagePlus className="w-4 h-4 mr-1.5" /> : <FileUp className="w-4 h-4 mr-1.5" />}
                        {v ? "Change" : f.type === "photo" ? "Add photo" : "Add file"}
                        <input
                          type="file"
                          className="hidden"
                          accept={f.type === "photo" ? "image/jpeg,image/png,image/webp" : "application/pdf,image/jpeg,image/png,.doc,.docx"}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            if (file.size > 20 * 1024 * 1024) { setError("Keep the file under 20 MB."); return; }
                            const up = await uploadFile(file);
                            if (!up) { setError("Upload failed. Try again."); return; }
                            set(f.id, up.objectPath);
                            setFileNames((n) => ({ ...n, [f.id]: file.name }));
                          }}
                        />
                      </label>
                    </Button>
                    {fileNames[f.id] && <span className="text-xs text-muted-foreground truncate">{fileNames[f.id]}</span>}
                  </div>
                )}
                {f.type === "long_text" && <Textarea rows={3} maxLength={2000} value={typeof v === "string" ? v : ""} onChange={(e) => set(f.id, e.target.value)} aria-label={f.label} />}
                {["text", "number", "date", "phone", "email"].includes(f.type) && (
                  <Input
                    type={f.type === "date" ? "date" : f.type === "email" ? "email" : f.type === "phone" ? "tel" : "text"}
                    inputMode={f.type === "number" ? "decimal" : undefined}
                    maxLength={200}
                    value={typeof v === "string" ? v : ""}
                    onChange={(e) => set(f.id, e.target.value)}
                    aria-label={f.label}
                  />
                )}
              </div>
            );
          })}
        </div>
        {error && <p className="text-sm text-destructive" data-testid="form-error">{error}</p>}
        <DialogFooter className="gap-2">
          {screen > 1 && <Button variant="outline" onClick={() => { setError(null); setScreen(screen - 1); }}>Back</Button>}
          <Button onClick={next} disabled={busy || isUploading} data-testid="button-form-next">
            {busy && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}{last ? "Send" : "Next"}
          </Button>
        </DialogFooter>
        <p className="text-[11px] text-center text-muted-foreground">Your answers go only to this business.</p>
      </DialogContent>
    </Dialog>
  );
}

export type CallPermission = { status: "none" | "temporary" | "permanent"; expiresAt: string | null };

export function callPermissionLabel(p: CallPermission | null | undefined): string {
  if (!p || p.status === "none") return "Not allowed";
  if (p.status === "permanent") return "Always allowed";
  return `Allowed until ${p.expiresAt ? new Date(p.expiresAt).toLocaleDateString([], { day: "numeric", month: "short" }) : "7 days"}`;
}

/** Allow / Don't allow under a business's call permission request (or to change it later). */
export function CallPermissionCard({ answered, onAnswer, title = "Allow calls from this business?" }: {
  answered?: string | null; onAnswer?: (response: "accept" | "reject", permanent: boolean) => Promise<void>; title?: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (key: string, response: "accept" | "reject", permanent: boolean) => {
    if (!onAnswer) return;
    setBusy(key); setError(null);
    try { await onAnswer(response, permanent); } catch (e) { setError((e as Error).message || "Try again."); } finally { setBusy(null); }
  };
  return (
    <div className="rounded-lg border bg-card p-3 space-y-2 mt-1.5" data-testid="call-permission-card">
      <p className="flex items-center gap-2 text-sm font-medium"><Phone className="w-4 h-4 text-primary" />{title}</p>
      {answered ? (
        <p className="text-sm text-muted-foreground" data-testid="call-permission-answered">{answered}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Button size="sm" variant="outline" disabled={!onAnswer || !!busy} onClick={() => go("temp", "accept", false)} data-testid="button-allow-calls-7d">
            {busy === "temp" ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Phone className="w-4 h-4 mr-1.5" />}Allow for 7 days
          </Button>
          <Button size="sm" variant="outline" disabled={!onAnswer || !!busy} onClick={() => go("always", "accept", true)} data-testid="button-allow-calls-always">
            {busy === "always" ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Phone className="w-4 h-4 mr-1.5" />}Always allow
          </Button>
          <Button size="sm" variant="ghost" disabled={!onAnswer || !!busy} onClick={() => go("no", "reject", false)} data-testid="button-deny-calls">
            {busy === "no" ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <PhoneOff className="w-4 h-4 mr-1.5" />}Don't allow
          </Button>
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
