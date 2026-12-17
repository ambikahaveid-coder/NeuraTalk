import { useState } from "react";
import { ConfirmAction } from "@/components/ConfirmAction";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ClipboardList, Download, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";
import { FormFileAnswer } from "@/pages/inbox/InboxFlowActions";
import type { FlowField } from "@/components/BusinessFlowCards";

/**
 * Forms (like WhatsApp Flows) on the web dashboard: build a form with one or
 * more screens, send it from the Inbox (or a bot), read the answers, download
 * them as CSV. Same forms as the Business app's Tools → Forms.
 */

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${getAuthToken()}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : `Request failed (${res.status})`);
  return json as T;
}

interface FormRow { id: number; name: string; title: string; intro: string | null; fields: FlowField[]; screens: Array<{ title: string }>; responses?: number }
interface Draft { id?: number; title: string; intro: string; screens: string[]; fields: FlowField[] }

const TYPE_LABEL: Record<FlowField["type"], string> = {
  text: "Short answer", long_text: "Paragraph", number: "Number", date: "Date", phone: "Phone", email: "Email",
  choice: "One choice (radio)", dropdown: "Dropdown", checkboxes: "Checkboxes (several)", opt_in: "Agree tick box",
  photo: "Photo upload", document: "File upload",
};
const WITH_OPTIONS = new Set(["choice", "dropdown", "checkboxes"]);
const slugId = (label: string, taken: string[]) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || "q";
  let id = base, n = 2;
  while (taken.includes(id)) id = `${base}_${n++}`;
  return id;
};
const emptyDraft = (): Draft => ({ title: "", intro: "", screens: [], fields: [{ id: "name", label: "Your name", type: "text", required: true }] });

export default function FormsSection({ base }: { base: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const key = [base, "forms"];
  const forms = useQuery<{ forms: FormRow[] }>({ queryKey: key, queryFn: () => call("GET", `${base}/forms`) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [answersFor, setAnswersFor] = useState<FormRow | null>(null);

  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = {
        name: d.title.trim(), title: d.title.trim(), ...(d.intro.trim() ? { intro: d.intro.trim() } : {}),
        ...(d.screens.length > 1 ? { screens: d.screens.map((t) => ({ title: t.trim() || "Details" })) } : {}),
        fields: d.fields.map((f) => ({ ...f, screen: d.screens.length > 1 ? f.screen ?? 1 : undefined, options: WITH_OPTIONS.has(f.type) ? f.options : undefined, link: f.type === "opt_in" && f.link ? f.link : undefined })),
      };
      return d.id ? call("PUT", `${base}/forms/${d.id}`, body) : call("POST", `${base}/forms`, body);
    },
    onSuccess: () => { toast({ title: "Form saved" }); setDraft(null); void queryClient.invalidateQueries({ queryKey: key }); },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => call("DELETE", `${base}/forms/${id}`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
  });

  return (
    <div className="grid lg:grid-cols-[1fr_1fr] gap-4" data-testid="forms-section">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Forms</CardTitle>
          <CardDescription>Bookings, enquiries, sign-ups, feedback. Send one from the Inbox; customers fill it in inside the chat (one or more screens) and the answers come here.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {forms.isLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (forms.data?.forms ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No forms yet.</p>
          ) : forms.data!.forms.map((f) => (
            <div key={f.id} className="flex items-center gap-2 rounded-md border p-2" data-testid={`form-row-${f.id}`}>
              <ClipboardList className="w-4 h-4 text-primary shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{f.title}</p>
                <p className="text-xs text-muted-foreground">{f.fields.length} questions{f.screens.length > 1 ? ` · ${f.screens.length} screens` : ""} · {f.responses ?? 0} answers</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => setAnswersFor(f)} data-testid={`button-form-answers-${f.id}`}>Answers</Button>
              <Button size="icon" variant="ghost" aria-label={`Edit ${f.title}`} onClick={() => setDraft({ id: f.id, title: f.title, intro: f.intro ?? "", screens: f.screens.map((s) => s.title), fields: f.fields })}><Pencil className="w-4 h-4" /></Button>
              <ConfirmAction title="Delete this form?" description="Customers can no longer open it. Answers already received stay." confirmLabel="Delete" onConfirm={() => remove.mutate(f.id)}><Button size="icon" variant="ghost" aria-label={`Delete ${f.title}`}><Trash2 className="w-4 h-4" /></Button></ConfirmAction>
            </div>
          ))}
          {!draft && <Button onClick={() => setDraft(emptyDraft())} data-testid="button-new-form"><Plus className="w-4 h-4 mr-1.5" />New form</Button>}
        </CardContent>
      </Card>
      {draft && <FormBuilder draft={draft} onChange={setDraft} onCancel={() => setDraft(null)} onSave={() => save.mutate(draft)} saving={save.isPending} />}
      {!draft && answersFor && <FormAnswers base={base} form={answersFor} />}
    </div>
  );
}

function FormBuilder({ draft, onChange, onCancel, onSave, saving }: { draft: Draft; onChange: (d: Draft) => void; onCancel: () => void; onSave: () => void; saving: boolean }) {
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const setField = (i: number, patch: Partial<FlowField>) => set({ fields: draft.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const multi = draft.screens.length > 1;
  const move = (i: number, d: -1 | 1) => {
    const next = [...draft.fields];
    const [f] = next.splice(i, 1);
    next.splice(i + d, 0, f);
    set({ fields: next });
  };
  const problem = draft.title.trim().length < 2 ? "Give the form a title."
    : draft.fields.some((f) => !f.label.trim()) ? "Every question needs a text."
    : draft.fields.some((f) => WITH_OPTIONS.has(f.type) && (f.options ?? []).length < 2) ? "Choice questions need at least 2 options."
    : draft.fields.some((f) => f.type === "opt_in" && f.link && !/^https:\/\/\S+\.\S+/.test(f.link)) ? "Links must start with https://"
    : multi && draft.screens.some((_, n) => !draft.fields.some((f) => (f.screen ?? 1) === n + 1)) ? "Every screen needs at least one question."
    : null;

  return (
    <Card data-testid="form-builder">
      <CardHeader><CardTitle className="text-base">{draft.id ? "Edit form" : "New form"}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <div><Label htmlFor="form-title">Title (customers see this)</Label><Input id="form-title" maxLength={80} value={draft.title} onChange={(e) => set({ title: e.target.value })} data-testid="input-form-title" /></div>
        <div><Label htmlFor="form-intro">Short note (optional)</Label><Input id="form-intro" maxLength={300} value={draft.intro} onChange={(e) => set({ intro: e.target.value })} /></div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label>Screens {multi ? `(${draft.screens.length})` : "(one screen)"}</Label>
            {draft.screens.length < 8 && (
              <Button size="sm" variant="ghost" onClick={() => set({ screens: draft.screens.length ? [...draft.screens, ""] : ["Details", ""] })} data-testid="button-add-screen"><Plus className="w-4 h-4 mr-1" />Add a screen</Button>
            )}
          </div>
          {multi && draft.screens.map((t, n) => (
            <div key={n} className="flex gap-2">
              <Input aria-label={`Screen ${n + 1} title`} maxLength={30} placeholder={`Screen ${n + 1} title`} value={t} onChange={(e) => set({ screens: draft.screens.map((x, j) => (j === n ? e.target.value : x)) })} data-testid={`input-screen-${n + 1}`} />
              <Button size="icon" variant="ghost" aria-label={`Remove screen ${n + 1}`} onClick={() => {
                const screens = draft.screens.filter((_, j) => j !== n);
                set({ screens: screens.length > 1 ? screens : [], fields: draft.fields.map((f) => ({ ...f, screen: (f.screen ?? 1) > n + 1 ? (f.screen ?? 1) - 1 : (f.screen ?? 1) === n + 1 ? Math.max(1, n) : f.screen })) });
              }}><Trash2 className="w-4 h-4" /></Button>
            </div>
          ))}
        </div>
        <Label>Questions</Label>
        {draft.fields.map((f, i) => (
          <div key={i} className="rounded-md border p-2 space-y-2" data-testid={`form-question-${i}`}>
            <div className="flex gap-2">
              <Input aria-label={`Question ${i + 1}`} maxLength={f.type === "opt_in" ? 300 : 80} placeholder={f.type === "opt_in" ? "I agree to the terms" : "Question"} value={f.label}
                onChange={(e) => setField(i, { label: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="w-4 h-4" /></Button>
              <Button size="icon" variant="ghost" aria-label="Move down" disabled={i === draft.fields.length - 1} onClick={() => move(i, 1)}><ArrowDown className="w-4 h-4" /></Button>
              <Button size="icon" variant="ghost" aria-label={`Remove question ${i + 1}`} disabled={draft.fields.length === 1} onClick={() => set({ fields: draft.fields.filter((_, j) => j !== i) })}><Trash2 className="w-4 h-4" /></Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={f.type} onValueChange={(type) => setField(i, { type: type as FlowField["type"] })}>
                <SelectTrigger className="w-[12rem]" aria-label={`Question ${i + 1} answer type`} data-testid={`select-question-type-${i}`}><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(TYPE_LABEL).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
              {multi && (
                <Select value={String(f.screen ?? 1)} onValueChange={(v) => setField(i, { screen: Number(v) })}>
                  <SelectTrigger className="w-[9rem]" aria-label={`Question ${i + 1} screen`}><SelectValue /></SelectTrigger>
                  <SelectContent>{draft.screens.map((t, n) => <SelectItem key={n} value={String(n + 1)}>{`Screen ${n + 1}${t ? `: ${t}` : ""}`}</SelectItem>)}</SelectContent>
                </Select>
              )}
              <label className="flex items-center gap-1.5 text-sm"><Switch checked={f.required === true} onCheckedChange={(v) => setField(i, { required: v })} aria-label={`Question ${i + 1} required`} />Required</label>
            </div>
            {WITH_OPTIONS.has(f.type) && (
              <Input aria-label={`Question ${i + 1} options`} placeholder="Options, separated by commas" defaultValue={(f.options ?? []).join(", ")}
                onBlur={(e) => setField(i, { options: Array.from(new Set(e.target.value.split(",").map((o) => o.trim()).filter(Boolean))).slice(0, f.type === "dropdown" ? 200 : f.type === "checkboxes" ? 20 : 12) })}
                data-testid={`input-question-options-${i}`} />
            )}
            {f.type === "opt_in" && <Input aria-label={`Question ${i + 1} terms link`} placeholder="Terms link (optional, https://…)" value={f.link ?? ""} onChange={(e) => setField(i, { link: e.target.value })} />}
          </div>
        ))}
        {draft.fields.length < 50 && (
          <Button variant="outline" size="sm" onClick={() => set({ fields: [...draft.fields, { id: slugId(`q${draft.fields.length + 1}`, draft.fields.map((x) => x.id)), label: "", type: "text", screen: multi ? draft.screens.length : undefined }] })} data-testid="button-add-question">
            <Plus className="w-4 h-4 mr-1" />Add a question
          </Button>
        )}
        {problem && <p className="text-xs text-destructive" data-testid="form-builder-problem">{problem}</p>}
        <div className="flex gap-2">
          <Button onClick={onSave} disabled={saving || !!problem} data-testid="button-save-form">{saving && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}Save</Button>
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FormAnswers({ base, form }: { base: string; form: FormRow }) {
  const q = useQuery<{ responses: Array<{ id: number; customerName: string | null; createdAt: string; answers: Array<{ id: string; label: string; value: string | null; type?: string }> }> }>({
    queryKey: [base, "forms", form.id, "responses"],
    queryFn: () => call("GET", `${base}/forms/${form.id}/responses`),
  });
  const download = async () => {
    const res = await fetch(`${base}/forms/${form.id}/responses.csv`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
    if (!res.ok) return;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; a.download = `${form.title.replace(/[^\w-]+/g, "_")}-answers.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return (
    <Card data-testid="form-answers">
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">{form.title} — answers</CardTitle>
        <Button size="sm" variant="outline" onClick={download}><Download className="w-4 h-4 mr-1.5" />CSV</Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {q.isLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (q.data?.responses ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No answers yet.</p> : q.data!.responses.map((r) => (
          <div key={r.id} className="rounded-md border p-2 text-sm space-y-0.5" data-testid="form-answer">
            <p className="font-medium">{r.customerName ?? "Customer"} · <span className="text-muted-foreground">{new Date(r.createdAt).toLocaleString()}</span></p>
            {r.answers.filter((a) => a.value).map((a) => (a.type === "photo" || a.type === "document")
              ? <FormFileAnswer key={a.id} label={a.label} path={a.value!} kind={a.type} />
              : <p key={a.id}><span className="text-muted-foreground">{a.label}:</span> {a.value}</p>)}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
