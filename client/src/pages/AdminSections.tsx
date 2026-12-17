/**
 * Additional Super Admin Dashboard Sections
 * Call Logs, Languages, Feature Flags, Legal, Support, System Health
 */
import { useState } from "react";
import { ConfirmAction } from "@/components/ConfirmAction";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getAuthToken } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "wouter";
import {
  Loader2, Phone, Building2, Users, PhoneCall, Zap, Search,
  Globe, Flag, ToggleLeft, Scale, Edit, Plus, Trash2,
  HeartPulse, Headphones, FileText, RefreshCw, Download,
  CheckCircle, XCircle, Shield, AlertTriangle, Activity, CreditCard,
  Database, MapPin, Webhook, Bot, ChevronRight, Copy,
} from "lucide-react";

// ============================================================================
// CALL LOGS SECTION
// ============================================================================
/** 96 -> "1m 36s", 3725 -> "1h 2m". */
export function formatDuration(totalSeconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

const LANG_SHORT: Record<string, string> = {
  en: "English", te: "Telugu", hi: "Hindi", ta: "Tamil", kn: "Kannada", ml: "Malayalam", mr: "Marathi",
  bn: "Bengali", gu: "Gujarati", pa: "Punjabi", ur: "Urdu", es: "Spanish", fr: "French", de: "German",
  ar: "Arabic", ja: "Japanese", ko: "Korean", zh: "Chinese", pt: "Portuguese", ru: "Russian",
};
export const languageName = (code?: string | null) =>
  !code || code === "auto" ? "Auto" : LANG_SHORT[code.toLowerCase().split("-")[0]] || code;

function callOutcome(c: any): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } {
  if (c.status === "failed") return { label: "Failed", variant: "destructive" };
  if (!c.endedAt) return { label: "Live", variant: "default" };
  return c.durationSeconds > 0 || c.connectedAt ? { label: "Answered", variant: "secondary" } : { label: "Missed", variant: "outline" };
}

function personLabel(name?: string | null, phone?: string | null) {
  return name && name !== phone ? `${name} · ${phone ?? ""}` : phone || "—";
}

/** Every call, newest first, with the people, languages, outcome and charge. */
function CallListTable({ days, status, search }: { days: number; status: string; search: string }) {
  const [page, setPage] = useState(1);
  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/calls", days, status, search, page],
    queryFn: async () => {
      const params = new URLSearchParams({ days: String(days), status, page: String(page), limit: "25" });
      if (search.trim()) params.set("search", search.trim());
      const res = await fetch(`/api/admin/calls?${params}`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Could not load calls");
      return res.json();
    },
    refetchInterval: 30_000,
  });
  const rows: any[] = data?.data ?? [];
  const total = data?.pagination?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 25));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><PhoneCall className="w-4 h-4" />All calls</CardTitle>
        <CardDescription>{total} call{total === 1 ? "" : "s"} in this period. Newest first.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : rows.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground py-8">No calls match these filters.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b">
                  <th className="py-2 pr-3 font-medium">When</th>
                  <th className="py-2 pr-3 font-medium">From</th>
                  <th className="py-2 pr-3 font-medium">To</th>
                  <th className="py-2 pr-3 font-medium">Languages</th>
                  <th className="py-2 pr-3 font-medium">Type</th>
                  <th className="py-2 pr-3 font-medium">Outcome</th>
                  <th className="py-2 pr-3 font-medium text-right">Duration</th>
                  <th className="py-2 pr-3 font-medium text-right">Translated</th>
                  <th className="py-2 font-medium text-right">Charged</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const outcome = callOutcome(c);
                  return (
                    <tr key={c.callId} className="border-b last:border-0 align-top" data-testid={`call-row-${c.callId}`}>
                      <td className="py-2 pr-3 whitespace-nowrap">{new Date(c.createdAt).toLocaleString()}</td>
                      <td className="py-2 pr-3">{personLabel(c.callerName, c.callerPhone)}</td>
                      <td className="py-2 pr-3">{c.joinMethod === "conference" ? "Group call" : personLabel(c.receiverName, c.receiverPhone)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {c.joinMethod !== "conference" && c.callerLanguage && languageName(c.callerLanguage) === languageName(c.receiverLanguage)
                          ? <span>{languageName(c.callerLanguage)} <span className="text-xs text-muted-foreground">· same language</span></span>
                          : `${languageName(c.callerLanguage)} → ${languageName(c.receiverLanguage)}`}
                      </td>
                      <td className="py-2 pr-3 capitalize">{c.callType}{c.joinMethod === "app_to_pstn" ? " · phone" : ""}</td>
                      <td className="py-2 pr-3"><Badge variant={outcome.variant}>{outcome.label}</Badge></td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">{formatDuration(c.durationSeconds)}</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">{c.translationSeconds > 0 ? formatDuration(c.translationSeconds) : "—"}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {c.costPaise > 0 ? `₹${(c.costPaise / 100).toFixed(2)}` : c.freeSecondsUsed > 0 ? `${formatDuration(c.freeSecondsUsed)} free` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 pt-4">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <span className="text-xs text-muted-foreground">Page {page} of {pages}</span>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function CallLogsSection() {
  const [dateRange, setDateRange] = useState("7d");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const days = dateRange === "7d" ? 7 : dateRange === "30d" ? 30 : 90;

  const { data: metricsData, isLoading } = useQuery({
    queryKey: ["/api/admin/call-metrics"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/call-metrics", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return res.json();
    },
  });

  // Summary for the whole period (not just the page shown below).
  const { data: summaryData } = useQuery({
    queryKey: ["/api/admin/calls", "summary", days],
    queryFn: async () => {
      const res = await fetch(`/api/admin/calls?days=${days}&limit=1`, {
        headers: { Authorization: `Bearer ${getAuthToken()}` },
      });
      if (!res.ok) return null;
      return res.json();
    },
    refetchInterval: 30_000,
  });
  const summary = summaryData?.summary ?? {};
  const answerRate = summary.total ? Math.round((summary.answered / summary.total) * 100) : null;

  const metrics = metricsData?.data || metricsData || {};

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex gap-2">
          {["7d", "30d", "90d"].map(r => (
            <Button key={r} size="sm" variant={dateRange === r ? "default" : "outline"} onClick={() => setDateRange(r)}>{r === "7d" ? "7 Days" : r === "30d" ? "30 Days" : "90 Days"}</Button>
          ))}
        </div>
        <div className="flex gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Phone, name or call ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 w-56"
              data-testid="input-search-calls"
            />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All calls</SelectItem>
              <SelectItem value="answered">Answered</SelectItem>
              <SelectItem value="missed">Missed</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
              <SelectItem value="active">Live now</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-primary" data-testid="stat-total-calls">{summary.total ?? 0}</p>
          <p className="text-sm text-muted-foreground">Total calls</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-green-500">{summary.answered ?? 0}</p>
          <p className="text-sm text-muted-foreground">Answered{answerRate !== null ? ` (${answerRate}%)` : ""}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-amber-500">{summary.missed ?? 0}</p>
          <p className="text-sm text-muted-foreground">Missed</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-blue-500" data-testid="stat-avg-duration">{formatDuration(summary.avgDurationSeconds)}</p>
          <p className="text-sm text-muted-foreground">Avg answered call</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-purple-500">{summary.translated ?? 0}</p>
          <p className="text-sm text-muted-foreground">With translation</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-cyan-500">₹{((summary.costPaise ?? 0) / 100).toFixed(2)}</p>
          <p className="text-sm text-muted-foreground">Charged</p>
        </CardContent></Card>
      </div>

      <CallListTable key={`${days}-${statusFilter}-${search}`} days={days} status={statusFilter} search={search} />

      <TranslatedCallQuality metrics={metrics} />

      <details className="rounded-lg border bg-card">
        <summary className="cursor-pointer select-none px-6 py-4 text-sm font-medium flex items-center gap-2">
          <HeartPulse className="w-4 h-4" />Engineering details
          <span className="text-xs font-normal text-muted-foreground">speech engine signals, for debugging</span>
        </summary>
        <div className="px-6 pb-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              {
                label: "Duplicate Turn Rate",
                value: `${(((metrics.voice?.rates?.duplicateTurnRate ?? metrics.voice?.duplicateTurnRate ?? 0) as number) * 100).toFixed(2)}%`,
              },
              {
                label: "Stale Transcript Rate",
                value: `${(((metrics.voice?.rates?.staleTranscriptRate ?? metrics.voice?.staleTranscriptRate ?? 0) as number) * 100).toFixed(2)}%`,
              },
              {
                label: "Transcript Regression Rate",
                value: `${(((metrics.voice?.rates?.transcriptRegressionRate ?? 0) as number) * 100).toFixed(2)}%`,
              },
              {
                label: "Confidence Coverage",
                value: `${(((metrics.voice?.rates?.confidenceCoverageRate ?? metrics.voice?.confidenceCoverageRate ?? 0) as number) * 100).toFixed(2)}%`,
              },
            ].map((signal) => (
              <div key={signal.label} className="p-4 rounded-lg border">
                <p className="text-xs text-muted-foreground mb-1">{signal.label}</p>
                <p className="text-xl font-bold">{signal.value}</p>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
            {[
              {
                label: "Translation Fallbacks",
                value: metrics.voice?.counters?.translation_fallbacks ?? 0,
              },
              {
                label: "Stale TTS Segments",
                value: metrics.voice?.counters?.stale_tts_segments ?? 0,
              },
              {
                label: "Audio Backlog Events",
                value: metrics.voice?.counters?.audio_backlog_events ?? 0,
              },
              {
                label: "Ghost Audio Drops",
                value: metrics.voice?.counters?.ghost_audio_drops ?? 0,
              },
            ].map((signal) => (
              <div key={signal.label} className="p-4 rounded-lg border bg-muted/20">
                <p className="text-xs text-muted-foreground mb-1">{signal.label}</p>
                <p className="text-xl font-bold">{signal.value}</p>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-1 gap-4 mt-4">
            <div className="p-4 rounded-lg border bg-muted/20">
              <p className="text-xs text-muted-foreground mb-1">Turn Order Mismatches</p>
              <p className="text-xl font-bold">{metrics.voice?.counters?.turn_order_mismatches ?? 0}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
            {[
              { label: "Hearing (speech → text)", stage: metrics.stt },
              { label: "Translating", stage: metrics.translation },
              { label: "Voice (text → audio)", stage: metrics.tts },
              { label: "Start of speech → heard", stage: metrics.total },
            ].map(pipe => (
              <div key={pipe.label} className="p-4 rounded-lg border bg-muted/20">
                <p className="text-xs text-muted-foreground mb-1">{pipe.label}</p>
                <p className="text-xl font-bold">{(pipe.stage?.count ?? 0) > 0 ? `${pipe.stage.p50} ms` : "—"}</p>
                <p className="text-xs text-muted-foreground">{(pipe.stage?.count ?? 0) > 0 ? `p95 ${pipe.stage.p95} ms · ${pipe.stage.count} turns` : "no calls yet"}</p>
              </div>
            ))}
          </div>
          <div className="flex justify-end mt-4">
            <Link href="/admin/transcripts">
              <Button variant="outline" size="sm"><Download className="w-4 h-4 mr-2" />Export transcripts</Button>
            </Link>
          </div>
        </div>
      </details>
    </div>
  );
}

/** Translation delay a target the caller can feel: under 600 ms is good. */
export function delayTone(ms: number): { label: string; className: string } {
  if (ms <= 600) return { label: "Good", className: "text-green-600 dark:text-green-400" };
  if (ms <= 1200) return { label: "Noticeable", className: "text-amber-600 dark:text-amber-400" };
  return { label: "Too slow", className: "text-red-600 dark:text-red-400" };
}

/** Share of translated turns spoken in the caller's own cloned voice. */
export function ownVoiceShare(counters: Record<string, number> | undefined): number | null {
  const own = counters?.own_voice_turns ?? 0;
  const fallback = counters?.fallback_voice_turns ?? 0;
  return own + fallback > 0 ? Math.round((own / (own + fallback)) * 100) : null;
}

/**
 * What a person on a translated call actually feels: how long after they
 * stop talking the other side hears them, and whether it was their voice.
 */
function TranslatedCallQuality({ metrics }: { metrics: any }) {
  const response = metrics.response;
  const hasDelay = (response?.count ?? 0) > 0;
  const counters = metrics.voice?.counters;
  const share = ownVoiceShare(counters);
  const turns = (counters?.own_voice_turns ?? 0) + (counters?.fallback_voice_turns ?? 0);
  const p50 = hasDelay ? delayTone(response.p50) : null;

  return (
    <Card data-testid="card-call-quality">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><Activity className="w-4 h-4" />Translated call quality</CardTitle>
        <CardDescription>Since the server last restarted. Same-language calls are not translated and are not counted here.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-lg border">
            <p className="text-sm text-muted-foreground">Delay after speaking</p>
            <p className={`text-3xl font-bold mt-1 ${p50?.className ?? ""}`} data-testid="stat-response-delay">
              {hasDelay ? `${response.p50} ms` : "—"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {hasDelay
                ? `${p50!.label} · slowest 5%: ${response.p95} ms · target under 600 ms`
                : "No translated calls yet. Target: under 600 ms."}
            </p>
          </div>
          <div className="p-4 rounded-lg border">
            <p className="text-sm text-muted-foreground">Heard in their own voice</p>
            <p className="text-3xl font-bold mt-1" data-testid="stat-own-voice">{share === null ? "—" : `${share}%`}</p>
            <p className="text-xs text-muted-foreground mt-1">
              {share === null
                ? "No translated speech yet."
                : `${counters?.own_voice_turns ?? 0} of ${turns} turns. The rest were shown as translated captions because the speaker had no voice clone yet.`}
            </p>
          </div>
          <div className="p-4 rounded-lg border">
            <p className="text-sm text-muted-foreground">Sentences that hit a problem</p>
            <p className="text-3xl font-bold mt-1" data-testid="stat-translation-problems">{counters?.translation_fallbacks ?? 0}</p>
            <p className="text-xs text-muted-foreground mt-1">Translation or voice failed, timed out or fell behind for a sentence. Should stay near 0 — if it grows, check System Health.</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ============================================================================
// LANGUAGES SECTION
// ============================================================================
export function LanguagesSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");

  const { data: langData, isLoading } = useQuery({
    queryKey: ["/api/admin/languages"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/languages", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isEnabled }: { id: number; isEnabled: boolean }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/languages/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ isEnabled }),
      });
      if (!res.ok) throw new Error("Failed to update");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/languages"] });
      toast({ title: "Language updated" });
    },
  });

  const languages = langData?.data || [];
  const filtered = search ? languages.filter((l: any) => l.name?.toLowerCase().includes(search.toLowerCase()) || l.code?.toLowerCase().includes(search.toLowerCase())) : languages;
  const enabledCount = languages.filter((l: any) => l.isEnabled).length;

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4">
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-primary">{languages.length}</p>
          <p className="text-sm text-muted-foreground">Total Languages</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-green-500">{enabledCount}</p>
          <p className="text-sm text-muted-foreground">Enabled</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-muted-foreground">{languages.length - enabledCount}</p>
          <p className="text-sm text-muted-foreground">Disabled</p>
        </CardContent></Card>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input placeholder="Search languages..." value={search} onChange={e => setSearch(e.target.value)} className="pl-10" />
      </div>

      <Card>
        <CardContent className="pt-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtered.map((lang: any) => (
              <div key={lang.id} className="flex items-center justify-between p-3 rounded-lg border">
                <div className="flex items-center gap-3">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${lang.isEnabled ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"}`}>
                    {lang.code?.toUpperCase()?.slice(0, 2)}
                  </div>
                  <div>
                    <p className="font-medium text-sm">{lang.name || lang.code}</p>
                    <p className="text-xs text-muted-foreground">{lang.code}{lang.isDefault ? " · Default" : ""}</p>
                  </div>
                </div>
                <Switch aria-label={`${lang.name} enabled`} checked={lang.isEnabled} onCheckedChange={(checked) => toggleMutation.mutate({ id: lang.id, isEnabled: checked })} />
              </div>
            ))}
          </div>
          {filtered.length === 0 && <div className="text-center py-8 text-muted-foreground"><Globe className="w-10 h-10 mx-auto mb-3 opacity-50" /><p>No languages found</p></div>}
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// FEATURE FLAGS SECTION
// ============================================================================
export function FeatureFlagsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: flagsData, isLoading } = useQuery({
    queryKey: ["/api/admin/feature-flags"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/feature-flags", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ name, enabled, killSwitch }: { name: string; enabled?: boolean; killSwitch?: boolean }) => {
      const token = getAuthToken();
      const body: any = {};
      if (typeof enabled === "boolean") body.enabled = enabled;
      if (typeof killSwitch === "boolean") body.killSwitch = killSwitch;
      const res = await fetch(`/api/admin/feature-flags/${name}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("Failed to update flag");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/feature-flags"] });
      toast({ title: "Feature flag updated" });
    },
  });

  const flags = Array.isArray(flagsData?.data) ? flagsData.data : Object.entries(flagsData?.data || {}).map(([name, val]: [string, any]) => ({ name, ...val }));

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4">
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-primary">{flags.length}</p>
          <p className="text-sm text-muted-foreground">Total Flags</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-green-500">{flags.filter((f: any) => f.enabled).length}</p>
          <p className="text-sm text-muted-foreground">Enabled</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-red-500">{flags.filter((f: any) => f.killSwitch).length}</p>
          <p className="text-sm text-muted-foreground">Kill-Switched</p>
        </CardContent></Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Flag className="w-4 h-4" />Feature Flags</CardTitle>
          <CardDescription>Control feature rollout. Kill switch overrides all settings.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {flags.map((flag: any) => (
              <div key={flag.name} className={`p-4 rounded-lg border ${flag.killSwitch ? "border-red-500/30 bg-red-500/5" : flag.enabled ? "border-green-500/20" : ""}`}>
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <h4 className="font-medium text-sm">{flagTitle(flag.name)}</h4>
                      {flag.killSwitch && <Badge variant="destructive" className="text-xs">KILLED</Badge>}
                      {flag.rolloutPercentage != null && flag.rolloutPercentage < 100 && <Badge variant="outline" className="text-xs">{flag.rolloutPercentage}% rollout</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">{flag.description || `Controls ${flag.name} feature`}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right"><p className="text-xs text-muted-foreground">Kill switch</p>
                      <Switch aria-label={`Kill switch: ${flag.name}`} checked={flag.killSwitch || false} onCheckedChange={(checked) => toggleMutation.mutate({ name: flag.name, killSwitch: checked })} />
                    </div>
                    <div className="text-right"><p className="text-xs text-muted-foreground">Enabled</p>
                      <Switch aria-label={`Enable ${flag.name}`} checked={flag.enabled} onCheckedChange={(checked) => toggleMutation.mutate({ name: flag.name, enabled: checked })} disabled={flag.killSwitch} />
                    </div>
                  </div>
                </div>
              </div>
            ))}
            {flags.length === 0 && <div className="text-center py-8 text-muted-foreground"><ToggleLeft className="w-10 h-10 mx-auto mb-3 opacity-50" /><p>No feature flags configured</p></div>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// LEGAL CONTENT SECTION
// ============================================================================
export function LegalSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editingContent, setEditingContent] = useState<string | null>(null);
  const [formData, setFormData] = useState({ key: "", title: "", content: "", languageCode: "en" });

  const { data: legalData, isLoading } = useQuery({
    queryKey: ["/api/admin/legal-content"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/legal-content", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/legal-content", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed to save");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/legal-content"] });
      setEditingContent(null);
      toast({ title: "Legal content saved" });
    },
  });

  const legalItems = legalData?.data || [];
  const legalKeys = ["privacy_policy", "terms_of_service", "data_processing_agreement", "cookie_policy", "acceptable_use", "refund_policy", "copyright"];

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div><h2 className="text-lg font-semibold">Legal Documents</h2><p className="text-sm text-muted-foreground">Changes are versioned and audited</p></div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {legalKeys.map(key => {
          const existing = legalItems.find((i: any) => i.key === key && i.languageCode === "en");
          return (
            <Card key={key} className={existing ? "border-green-500/20" : "border-dashed"}>
              <CardContent className="pt-6">
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <h4 className="font-medium text-sm">{key.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}</h4>
                    {existing && <p className="text-xs text-muted-foreground">v{existing.version || 1}</p>}
                  </div>
                  <Badge className={existing ? "bg-green-500/20 text-green-500 text-xs" : "text-xs"} variant={existing ? "default" : "outline"}>
                    {existing ? "Published" : "Draft"}
                  </Badge>
                </div>
                <Button size="sm" variant="outline" className="w-full" onClick={() => {
                  setFormData({ key, title: existing?.title || key.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase()), content: existing?.content || "", languageCode: "en" });
                  setEditingContent(key);
                }}><Edit className="w-3 h-3 mr-2" />{existing ? "Edit" : "Create"}</Button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Dialog open={!!editingContent} onOpenChange={(o) => !o && setEditingContent(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit: {formData.key.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2"><Label htmlFor="adminsecti-title-s1">Title</Label><Input id="adminsecti-title-s1" value={formData.title} onChange={e => setFormData({ ...formData, title: e.target.value })} /></div>
            <div className="space-y-2"><Label htmlFor="adminsecti-content-html-markdown-s2">Content (HTML/Markdown)</Label><Textarea id="adminsecti-content-html-markdown-s2" value={formData.content} onChange={e => setFormData({ ...formData, content: e.target.value })} rows={15} className="font-mono text-sm" /></div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingContent(null)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(formData)} disabled={saveMutation.isPending}>
                {saveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}Save & Publish
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ============================================================================
// SUPPORT CONTACTS SECTION
// ============================================================================
export function SupportSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [newContact, setNewContact] = useState({ type: "email", label: "", value: "", languageCode: "en", isEnabled: true, displayOrder: 1 });

  const { data: contactsData, isLoading } = useQuery({
    queryKey: ["/api/admin/support-contacts"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/support-contacts", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: typeof newContact) => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/support-contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed to create");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/support-contacts"] });
      setShowCreate(false);
      setNewContact({ type: "email", label: "", value: "", languageCode: "en", isEnabled: true, displayOrder: 1 });
      toast({ title: "Support contact added" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/support-contacts/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error("Failed to delete");
      return res.json();
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/admin/support-contacts"] }); toast({ title: "Contact removed" }); },
  });

  const contacts = contactsData?.data || [];
  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div><h2 className="text-lg font-semibold">Support Contacts</h2><p className="text-sm text-muted-foreground">Help desk contacts shown to users</p></div>
        <Dialog open={showCreate} onOpenChange={setShowCreate}>
          <DialogTrigger asChild><Button><Plus className="w-4 h-4 mr-2" />Add Contact</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Support Contact</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <div className="space-y-2"><Label>Type</Label>
                <Select value={newContact.type} onValueChange={v => setNewContact({ ...newContact, type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="phone">Phone</SelectItem>
                    <SelectItem value="whatsapp">WhatsApp</SelectItem>
                    <SelectItem value="chat">Live Chat</SelectItem>
                    <SelectItem value="url">Website/URL</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2"><Label htmlFor="adminsecti-label-s3">Label</Label><Input id="adminsecti-label-s3" value={newContact.label} onChange={e => setNewContact({ ...newContact, label: e.target.value })} placeholder="e.g. General Support" /></div>
              <div className="space-y-2"><Label htmlFor="adminsecti-value-s4">Value</Label><Input id="adminsecti-value-s4" value={newContact.value} onChange={e => setNewContact({ ...newContact, value: e.target.value })} placeholder="e.g. support@mindwhile.com" /></div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
                <Button onClick={() => createMutation.mutate(newContact)} disabled={!newContact.label || !newContact.value || createMutation.isPending}>
                  {createMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}Add
                </Button>
              </DialogFooter>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {contacts.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {contacts.map((c: any) => (
            <Card key={c.id}><CardContent className="pt-6">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                    {c.type === "email" ? <FileText className="w-5 h-5 text-primary" /> : c.type === "phone" ? <Phone className="w-5 h-5 text-primary" /> : <Headphones className="w-5 h-5 text-primary" />}
                  </div>
                  <div><p className="font-medium">{c.label}</p><p className="text-sm text-muted-foreground">{c.value}</p><p className="text-xs text-muted-foreground capitalize">{c.type}</p></div>
                </div>
                <ConfirmAction title="Delete this support contact?" description="It disappears from the help pages. This cannot be undone." confirmLabel="Delete" onConfirm={() => deleteMutation.mutate(c.id)}><Button aria-label="Delete support contact" variant="ghost" size="sm" className="text-red-400"><Trash2 className="w-4 h-4" /></Button></ConfirmAction>
              </div>
            </CardContent></Card>
          ))}
        </div>
      ) : (
        <Card><CardContent className="py-12 text-center text-muted-foreground"><Headphones className="w-10 h-10 mx-auto mb-3 opacity-50" /><p>No support contacts configured</p></CardContent></Card>
      )}
    </div>
  );
}

// ============================================================================
// SYSTEM HEALTH SECTION
// ============================================================================
export function SystemHealthSection() {
  const { data: healthData, isLoading, refetch } = useQuery({
    queryKey: ["/api/health", "system"],
    queryFn: async () => { const res = await fetch("/api/health"); if (!res.ok) return null; return res.json(); },
    refetchInterval: 10000,
  });

  const { data: configStatus } = useQuery({
    queryKey: ["/api/admin/config/status"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/config/status", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      return res.json();
    },
  });

  const { data: keysStatus } = useQuery({
    queryKey: ["/api/health/keys"],
    queryFn: async () => { const res = await fetch("/api/health/keys"); if (!res.ok) return null; return res.json(); },
  });

  const uptime = healthData?.uptime ? Math.floor(healthData.uptime / 3600) : 0;
  const uptimeMin = healthData?.uptime ? Math.floor((healthData.uptime % 3600) / 60) : 0;
  const configKeyMap = new Map<string, boolean>((configStatus?.configs || []).map((config: any) => [config.key, config.isSet]));
  const configSummary = configStatus?.summary || {};
  const openAiConfigured = Boolean(configKeyMap.get("OPENAI_API_KEY") || configKeyMap.get("AI_INTEGRATIONS_OPENAI_API_KEY"));
  const azureSpeechConfigured = Boolean(configKeyMap.get("AZURE_SPEECH_KEY") && configKeyMap.get("AZURE_SPEECH_REGION"));
  const azureTranslatorConfigured = Boolean(
    (configKeyMap.get("AZURE_TRANSLATOR_KEY") && configKeyMap.get("AZURE_TRANSLATOR_REGION")) || azureSpeechConfigured,
  );
  const livekitConfigured = Boolean(
    configKeyMap.get("LIVEKIT_URL") && configKeyMap.get("LIVEKIT_API_KEY") && configKeyMap.get("LIVEKIT_API_SECRET"),
  );
  const firebaseConfigured = Boolean(configSummary.firebase?.configured);
  const razorpayConfigured = Boolean(configSummary.razorpay?.configured);
  const msg91Configured = Boolean(configSummary.msg91?.configured);

  const services = [
    { name: "API Server", status: healthData?.status === "ok" ? "online" : "offline", detail: `Uptime: ${uptime}h ${uptimeMin}m` },
    { name: "Database (Neon)", status: healthData?.status === "ok" ? "online" : "offline", detail: "PostgreSQL Serverless" },
    { name: "WebSocket Signaling", status: healthData?.status === "ok" ? "online" : "offline", detail: "Real-time events" },
    { name: "Redis Cache", status: keysStatus?.redis ? "online" : "degraded", detail: keysStatus?.redis ? "REDIS_URL configured" : "Not configured — in-memory fallback" },
    { name: "LiveKit (WebRTC)", status: livekitConfigured ? "online" : "offline", detail: livekitConfigured ? "Primary media transport configured" : "LIVEKIT_URL/API keys missing" },
    { name: "Azure STT (Primary)", status: azureSpeechConfigured ? "online" : "offline", detail: azureSpeechConfigured ? "Azure Speech streaming configured" : "AZURE_SPEECH_KEY/REGION missing" },
    { name: "OpenAI Orchestration", status: openAiConfigured ? "online" : "offline", detail: openAiConfigured ? "Realtime orchestration configured" : "OPENAI API key missing" },
    { name: "Azure TTS (Primary)", status: azureSpeechConfigured ? "online" : "offline", detail: azureSpeechConfigured ? "Azure voice output configured" : "AZURE_SPEECH_KEY/REGION missing" },
    { name: "Azure Translator", status: azureTranslatorConfigured ? "online" : "degraded", detail: azureTranslatorConfigured ? "Translator path available" : "Falling back to orchestration-only translation" },
    { name: "Firebase Auth", status: firebaseConfigured ? "online" : "offline", detail: firebaseConfigured ? "Configured" : "Firebase server/web keys missing" },
    { name: "Razorpay Payments", status: razorpayConfigured ? "online" : "offline", detail: razorpayConfigured ? "Configured" : "Razorpay keys missing" },
    { name: "MSG91 Callbacks", status: msg91Configured ? "online" : "degraded", detail: msg91Configured ? "PSTN/OTP callback base configured" : "MSG91 or APP_BASE_URL incomplete" },
  ];

  const statusColor = (s: string) => s === "online" ? "bg-green-500" : s === "degraded" ? "bg-amber-500" : "bg-red-500";
  const statusText = (s: string) => s === "online" ? "text-green-500" : s === "degraded" ? "text-amber-500" : "text-red-500";

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div><h2 className="text-lg font-semibold flex items-center gap-2"><HeartPulse className="w-5 h-5" />System Health</h2><p className="text-sm text-muted-foreground">Auto-refreshes every 10s</p></div>
        <Button variant="outline" size="sm" onClick={() => refetch()}><RefreshCw className="w-4 h-4 mr-2" />Refresh</Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="pt-6 text-center"><p className="text-3xl font-bold text-green-500">{services.filter(s => s.status === "online").length}</p><p className="text-sm text-muted-foreground">Online</p></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><p className="text-3xl font-bold text-amber-500">{services.filter(s => s.status === "degraded").length}</p><p className="text-sm text-muted-foreground">Degraded</p></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><p className="text-3xl font-bold text-red-500">{services.filter(s => s.status === "offline").length}</p><p className="text-sm text-muted-foreground">Offline</p></CardContent></Card>
        <Card><CardContent className="pt-6 text-center"><p className="text-3xl font-bold text-primary">{uptime}h {uptimeMin}m</p><p className="text-sm text-muted-foreground">Uptime</p></CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Service Status</CardTitle></CardHeader>
        <CardContent>
          <div className="space-y-3">
            {services.map(svc => (
              <div key={svc.name} className="flex items-center justify-between p-3 rounded-lg border">
                <div className="flex items-center gap-3">
                  <div className={`w-3 h-3 rounded-full ${statusColor(svc.status)}`} />
                  <div><p className="font-medium text-sm">{svc.name}</p><p className="text-xs text-muted-foreground">{svc.detail}</p></div>
                </div>
                <Badge variant="outline" className={`${statusText(svc.status)} capitalize text-xs`}>{svc.status}</Badge>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Environment Keys</CardTitle><CardDescription>Required API keys and configuration</CardDescription></CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { key: "DATABASE_URL", label: "Database (Neon)", required: true },
              { key: "OPENAI_API_KEY", label: "OpenAI (Orchestration)", required: true },
              { key: "AZURE_SPEECH_KEY", label: "Azure Speech Key", required: true },
              { key: "AZURE_SPEECH_REGION", label: "Azure Speech Region", required: true },
              { key: "MSG91_AUTH_KEY", label: "MSG91 Auth", required: false },
              { key: "APP_BASE_URL", label: "Public Callback Base URL", required: false },
              { key: "MSG91_OTP_TEMPLATE_ID", label: "MSG91 OTP Template", required: false },
              { key: "LIVEKIT_URL", label: "LiveKit URL", required: true },
              { key: "LIVEKIT_API_KEY", label: "LiveKit API Key", required: true },
              { key: "LIVEKIT_API_SECRET", label: "LiveKit API Secret", required: true },
              { key: "RAZORPAY_KEY_ID", label: "Razorpay (Payments)", required: false },
              { key: "FIREBASE_SERVICE_ACCOUNT_JSON", label: "Firebase", required: false },
              { key: "ELEVEN_LABS_API_KEY", label: "ElevenLabs (TTS)", required: false },
              { key: "LOCAL_WHISPER_URL", label: "Whisper GPU (STT)", required: false },
            ].map(env => {
              const isSet = configKeyMap.get(env.key) || (env.key === "DATABASE_URL" && healthData?.status === "ok");
              return (
                <div key={env.key} className="flex items-center justify-between p-3 rounded-lg border">
                  <div><p className="text-sm font-medium">{env.label}</p><p className="text-xs text-muted-foreground font-mono">{env.key}</p></div>
                  <div className="flex items-center gap-2">
                    {env.required && <Badge variant="outline" className="text-xs">Required</Badge>}
                    {isSet ? <CheckCircle className="w-4 h-4 text-green-500" /> : <XCircle className="w-4 h-4 text-red-400" />}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// SLA DASHBOARD SECTION
// ============================================================================
export function SlaDashboardSection() {
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["/api/admin/sla-dashboard"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/sla-dashboard", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      return res.json();
    },
    refetchInterval: 15000,
  });

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  const pct = (v: number | null | undefined) => v === null || v === undefined ? "N/A" : `${(v * 100).toFixed(1)}%`;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Auto-refreshes every 15s{data?.generatedAt ? ` · last updated ${new Date(data.generatedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}</p>
        <Button variant="outline" size="sm" onClick={() => refetch()}><RefreshCw className="w-4 h-4 mr-2" />Refresh</Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-primary">{data?.availability?.percent ?? "N/A"}{data?.availability?.percent !== null && data?.availability?.percent !== undefined ? "%" : ""}</p>
          <p className="text-sm text-muted-foreground">Availability</p>
          {data?.availability?.note && <p className="text-xs text-muted-foreground mt-1">{data.availability.note}</p>}
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-green-500">{pct(data?.successRate?.calls)}</p>
          <p className="text-sm text-muted-foreground">Call Success Rate</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-red-400">{pct(data?.errorRate?.calls)}</p>
          <p className="text-sm text-muted-foreground">Call Drop Rate</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6 text-center">
          <p className="text-3xl font-bold text-blue-500">{data?.activeSessions?.activeCalls ?? 0}</p>
          <p className="text-sm text-muted-foreground">Active Calls</p>
        </CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><Activity className="w-4 h-4" />HTTP Response Time</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-3 gap-4">
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">p50</Label><p className="font-bold text-lg">{data?.responseTime?.httpP50Ms ?? "N/A"}ms</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">p95</Label><p className="font-bold text-lg">{data?.responseTime?.httpP95Ms ?? "N/A"}ms</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">p99</Label><p className="font-bold text-lg">{data?.responseTime?.httpP99Ms ?? "N/A"}ms</p></div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><Globe className="w-4 h-4" />Translation Throughput</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">Total Translations</Label><p className="font-bold text-lg">{data?.translationThroughput?.totalTranslations ?? 0}</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">Avg Setup Time</Label><p className="font-bold text-lg">{data?.translationThroughput?.avgSetupTimeMs ?? 0}ms</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">p50 Latency</Label><p className="font-bold text-lg">{data?.responseTime?.translationP50Ms ?? "N/A"}ms</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">p95 Latency</Label><p className="font-bold text-lg">{data?.responseTime?.translationP95Ms ?? "N/A"}ms</p></div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><HeartPulse className="w-4 h-4" />Active Sessions</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-3 gap-4">
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">Active Calls</Label><p className="font-bold text-lg">{data?.activeSessions?.activeCalls ?? 0}</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">Translator Bots</Label><p className="font-bold text-lg">{data?.activeSessions?.activeTranslatorBots ?? 0}</p></div>
            <div className="p-3 rounded-lg bg-muted/30"><Label className="text-xs text-muted-foreground">Incoming Queue Depth</Label><p className="font-bold text-lg">{data?.activeSessions?.incomingCallQueueDepth ?? 0}</p></div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// ABUSE REPORTS SECTION
// ============================================================================
export function AbuseReportsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("pending");
  const [notesDraft, setNotesDraft] = useState<Record<number, string>>({});

  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/abuse-reports", statusFilter],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/abuse-reports?status=${statusFilter}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { reports: [] };
      return res.json();
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, status, reviewNotes }: { id: number; status: string; reviewNotes?: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/abuse-reports/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status, ...(reviewNotes ? { reviewNotes } : {}) }),
      });
      if (!res.ok) throw new Error("Failed to update report");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/abuse-reports"] });
      toast({ title: "Report updated" });
    },
    onError: () => toast({ title: "Could not update report", variant: "destructive" }),
  });

  const reports = data?.reports || [];
  const categoryColor: Record<string, string> = {
    harassment: "text-red-400", spam: "text-amber-500", fraud: "text-red-500",
    inappropriate: "text-orange-400", other: "text-muted-foreground",
  };

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="reviewing">Reviewing</SelectItem>
            <SelectItem value="resolved">Resolved</SelectItem>
            <SelectItem value="dismissed">Dismissed</SelectItem>
            <SelectItem value="all">All Reports</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {reports.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">
          <Shield className="w-10 h-10 mx-auto mb-3 opacity-50" />
          <p>No {statusFilter !== "all" ? statusFilter : ""} reports</p>
        </CardContent></Card>
      ) : (
        <div className="space-y-3">
          {reports.map((r: any) => (
            <Card key={r.id}>
              <CardContent className="pt-4 pb-4 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className={`w-4 h-4 ${categoryColor[r.category] || "text-muted-foreground"}`} />
                    <span className="font-medium capitalize">{r.category}</span>
                    <Badge variant="outline" className="text-xs capitalize">{r.status}</Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span>
                </div>
                <div className="text-xs text-muted-foreground grid grid-cols-2 gap-2">
                  <p>Reported by: <span className="text-foreground">{r.reporter?.username || r.reporter?.email || `User #${r.reporterUserId}`}</span></p>
                  {r.reportedUser && <p>Reported user: <span className="text-foreground">{r.reportedUser.username || r.reportedUser.email}</span></p>}
                  {r.reportedBusiness
                    ? <p>Reported business: <span className="text-foreground font-medium">{r.reportedBusiness.name}</span> <span>(#{r.reportedBusiness.id} · counts against its messaging quality)</span></p>
                    : <p>Entity: <span className="text-foreground">{r.reportedEntityType}{r.reportedEntityId ? ` #${r.reportedEntityId}` : ""}</span></p>}
                  {r.reviewer && <p>Reviewed by: <span className="text-foreground">{r.reviewer.username || r.reviewer.email}</span></p>}
                </div>
                {r.description && <p className="text-sm p-2 rounded bg-muted/30">{r.description}</p>}
                {r.status === "pending" || r.status === "reviewing" ? (
                  <div className="flex items-center gap-2">
                    <Input
                      placeholder="Resolution notes (optional)"
                      value={notesDraft[r.id] ?? ""}
                      onChange={(e) => setNotesDraft((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      className="flex-1"
                    />
                    {r.status === "pending" && (
                      <Button size="sm" variant="outline" onClick={() => updateMutation.mutate({ id: r.id, status: "reviewing", reviewNotes: notesDraft[r.id] })}>
                        Mark Reviewing
                      </Button>
                    )}
                    <Button size="sm" onClick={() => updateMutation.mutate({ id: r.id, status: "resolved", reviewNotes: notesDraft[r.id] })}>
                      Resolve
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => updateMutation.mutate({ id: r.id, status: "dismissed", reviewNotes: notesDraft[r.id] })}>
                      Dismiss
                    </Button>
                  </div>
                ) : r.reviewNotes ? (
                  <p className="text-xs text-muted-foreground italic">Resolution: {r.reviewNotes}</p>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// VOICE CLONES SECTION
// Clones go live automatically after training; this is where one that is
// misused gets switched off (and allowed again if that was a mistake).
// ============================================================================
export function VoiceClonesSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ["/api/voice-training/admin/clones"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/voice-training/admin/clones", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error("Failed to load voice clones");
      return res.json();
    },
  });

  const moderateMutation = useMutation({
    mutationFn: async ({ id, approve }: { id: number; approve: boolean }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/voice-training/admin/${id}/moderate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ approve }),
      });
      if (!res.ok) throw new Error("Failed to update voice clone");
      return res.json();
    },
    onSuccess: (_data, { approve }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/voice-training/admin/clones"] });
      toast({ title: approve ? "Voice allowed again" : "Voice turned off" });
    },
    onError: () => toast({ title: "Could not update this voice", variant: "destructive" }),
  });

  const [confirmOff, setConfirmOff] = useState<any | null>(null);
  const clones: any[] = data?.clones || [];
  const counts = clones.reduce(
    (acc, c) => {
      acc[voiceCloneState(c).key] += 1;
      return acc;
    },
    { inUse: 0, training: 0, ownerOff: 0, adminOff: 0, failed: 0 } as Record<VoiceCloneStateKey, number>,
  );

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  const name = (c: any) => c.displayName || c.username || c.phone || c.email || `User #${c.userId}`;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Speaking in their own voice", value: counts.inUse, className: "text-green-600 dark:text-green-400" },
          { label: "Training now", value: counts.training, className: "text-blue-600 dark:text-blue-400" },
          { label: "Switched off by owner", value: counts.ownerOff, className: "" },
          { label: "Turned off by admin / failed", value: counts.adminOff + counts.failed, className: "text-red-600 dark:text-red-400" },
        ].map((s) => (
          <Card key={s.label}><CardContent className="pt-6">
            <p className={`text-3xl font-bold ${s.className}`}>{s.value}</p>
            <p className="text-sm text-muted-foreground">{s.label}</p>
          </CardContent></Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Users className="w-4 h-4" />Voice clones</CardTitle>
          <CardDescription>
            A voice is used in translated calls as soon as training finishes — no approval needed. Turn one off if it is misused; the owner can't switch it back on.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {clones.length === 0 ? (
            <div className="py-10 text-center text-muted-foreground">
              <Users className="w-10 h-10 mx-auto mb-3 opacity-50" />
              <p>No one has recorded their voice yet.</p>
              <p className="text-xs mt-1">Users record it in the app: Settings → Your voice.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-2 pr-3 font-medium">Person</th>
                    <th className="py-2 pr-3 font-medium">Language</th>
                    <th className="py-2 pr-3 font-medium">Recorded</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {clones.map((c) => {
                    const state = voiceCloneState(c);
                    return (
                      <tr key={c.id} className="border-b last:border-0" data-testid={`voice-row-${c.id}`}>
                        <td className="py-2 pr-3">
                          <p className="font-medium">{name(c)}</p>
                          {c.phone && name(c) !== c.phone && <p className="text-xs text-muted-foreground">{c.phone}</p>}
                        </td>
                        <td className="py-2 pr-3">{languageName(c.language)}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {c.createdAt ? new Date(c.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—"}
                        </td>
                        <td className="py-2 pr-3"><Badge variant={state.variant}>{state.label}</Badge></td>
                        <td className="py-2 text-right">
                          {state.key === "adminOff" ? (
                            <Button size="sm" variant="outline" disabled={moderateMutation.isPending} onClick={() => moderateMutation.mutate({ id: c.id, approve: true })}>
                              Allow again
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" className="text-red-600 hover:text-red-700 dark:text-red-400" disabled={moderateMutation.isPending} onClick={() => setConfirmOff(c)}>
                              Turn off
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!confirmOff} onOpenChange={(open) => !open && setConfirmOff(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Turn off {confirmOff ? name(confirmOff) : ""}'s voice?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Their calls will show translated captions instead of their voice. They can't switch it back on — only an admin can, with "Allow again".
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOff(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={moderateMutation.isPending}
              onClick={() => {
                moderateMutation.mutate({ id: confirmOff.id, approve: false });
                setConfirmOff(null);
              }}
            >
              Turn off voice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type VoiceCloneStateKey = "inUse" | "training" | "ownerOff" | "adminOff" | "failed";

/** One plain status per clone, in the order an admin cares about. */
export function voiceCloneState(c: { moderationStatus?: string | null; trainingStatus?: string | null; isEnabled?: boolean | null }): {
  key: VoiceCloneStateKey;
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  if (c.moderationStatus === "rejected") return { key: "adminOff", label: "Turned off by admin", variant: "destructive" };
  if (c.trainingStatus === "failed") return { key: "failed", label: "Training failed", variant: "destructive" };
  if (c.trainingStatus !== "ready") return { key: "training", label: "Training…", variant: "secondary" };
  if (!c.isEnabled) return { key: "ownerOff", label: "Off (owner)", variant: "outline" };
  return { key: "inUse", label: "In use", variant: "default" };
}

// ============================================================================
// PAYMENT GATEWAYS SECTION
// ============================================================================
export function PaymentGatewaysSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/payment-gateways"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/payment-gateways", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, ...updates }: { id: number; isEnabled?: boolean; isTestMode?: boolean }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/payment-gateways/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(updates),
      });
      if (!res.ok) throw new Error("Failed to update gateway");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/payment-gateways"] });
      toast({ title: "Gateway updated" });
    },
    onError: () => toast({ title: "Could not update gateway", variant: "destructive" }),
  });

  const gateways = data?.data || [];

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">Sensitive keys (API secrets, webhook signing secrets) are never shown here -- they're set via environment variables. This only controls which gateways are active and in test vs live mode.</p>

      {gateways.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">
          <CreditCard className="w-10 h-10 mx-auto mb-3 opacity-50" />
          <p>No payment gateways configured</p>
        </CardContent></Card>
      ) : (
        <div className="space-y-3">
          {gateways.map((g: any) => (
            <Card key={g.id}>
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                      <CreditCard className="w-5 h-5 text-primary" />
                    </div>
                    <div>
                      <p className="font-medium">{g.displayName}</p>
                      <p className="text-xs text-muted-foreground font-mono">{g.name}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="flex items-center gap-2">
                      <Label className="text-xs text-muted-foreground">Test Mode</Label>
                      <Switch aria-label={`${g.displayName ?? g.name} test mode`} checked={g.isTestMode} onCheckedChange={(v) => updateMutation.mutate({ id: g.id, isTestMode: v })} />
                    </div>
                    <div className="flex items-center gap-2">
                      <Label className="text-xs text-muted-foreground">Enabled</Label>
                      <Switch aria-label={`${g.displayName ?? g.name} enabled`} checked={g.isEnabled} onCheckedChange={(v) => updateMutation.mutate({ id: g.id, isEnabled: v })} />
                    </div>
                  </div>
                </div>
                {(g.keyIdEnvVar || g.keySecretEnvVar) && (
                  <div className="mt-3 pt-3 border-t flex gap-4 text-xs text-muted-foreground font-mono">
                    {g.keyIdEnvVar && <span>Key ID env: {g.keyIdEnvVar}</span>}
                    {g.keySecretEnvVar && <span>Secret env: {g.keySecretEnvVar}</span>}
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

// ============================================================================
// COMPLIANCE SECTION (Backups + Data Residency)
// ============================================================================
export function ComplianceSection() {
  const { data: backupData, isLoading: loadingBackups } = useQuery({
    queryKey: ["/api/admin/backups"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/backups", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { backups: [] };
      return res.json();
    },
  });

  const { data: residencyData, isLoading: loadingResidency } = useQuery({
    queryKey: ["/api/admin/data-residency"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/data-residency", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { policies: [] };
      return res.json();
    },
  });

  const backups = backupData?.backups || [];
  const policies = residencyData?.policies || [];
  const fmtBytes = (n: number | null) => {
    if (!n) return "N/A";
    const mb = n / (1024 * 1024);
    return mb > 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><Database className="w-4 h-4" />Backup Jobs</CardTitle></CardHeader>
        <CardContent>
          {loadingBackups ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : backups.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No backup jobs recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {backups.map((b: any) => (
                <div key={b.id} className="flex items-center justify-between p-3 rounded-lg border text-sm">
                  <div className="flex items-center gap-3">
                    <Badge variant={b.status === "completed" ? "default" : b.status === "failed" ? "destructive" : "outline"} className="capitalize">{b.status}</Badge>
                    <span className="font-medium capitalize">{b.type}</span>
                    <span className="text-muted-foreground">{b.scope}</span>
                  </div>
                  <div className="flex items-center gap-4 text-xs text-muted-foreground">
                    <span>{fmtBytes(b.sizeBytes)}</span>
                    <span>{b.startedAt ? new Date(b.startedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><MapPin className="w-4 h-4" />Data Residency Policies</CardTitle></CardHeader>
        <CardContent>
          {loadingResidency ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : policies.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No data residency policies configured.</p>
          ) : (
            <div className="space-y-2">
              {policies.map((p: any) => (
                <div key={p.id} className="p-3 rounded-lg border text-sm">
                  <pre className="text-xs whitespace-pre-wrap font-mono text-muted-foreground">{JSON.stringify(p, null, 2)}</pre>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// PLATFORM SETTINGS SECTION (generic key/value store)
// ============================================================================
export function PlatformSettingsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [editing, setEditing] = useState<Record<string, string>>({});

  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/platform-settings"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/platform-settings", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const saveMutation = useMutation({
    mutationFn: async ({ key, value, description }: { key: string; value: string; description?: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/platform-settings/${encodeURIComponent(key)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ value, description }),
      });
      if (!res.ok) throw new Error("Failed to save");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/platform-settings"] });
      toast({ title: "Setting saved" });
      setNewKey(""); setNewValue(""); setNewDescription("");
    },
    onError: () => toast({ title: "Could not save setting", variant: "destructive" }),
  });

  const settings = data?.data || [];

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">Generic platform key/value settings, separate from the main Settings page. Use for platform-wide config that doesn't have a dedicated screen yet.</p>

      <Card>
        <CardHeader><CardTitle className="text-base">Add / Update Setting</CardTitle></CardHeader>
        <CardContent className="flex gap-2 flex-wrap">
          <Input placeholder="key" value={newKey} onChange={(e) => setNewKey(e.target.value)} className="w-40" />
          <Input placeholder="value" value={newValue} onChange={(e) => setNewValue(e.target.value)} className="w-40" />
          <Input placeholder="description (optional)" value={newDescription} onChange={(e) => setNewDescription(e.target.value)} className="flex-1 min-w-[180px]" />
          <Button
            disabled={!newKey || !newValue || saveMutation.isPending}
            onClick={() => saveMutation.mutate({ key: newKey, value: newValue, description: newDescription || undefined })}
          >
            <Plus className="w-4 h-4 mr-2" />Save
          </Button>
        </CardContent>
      </Card>

      {settings.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">No platform settings set yet.</CardContent></Card>
      ) : (
        <div className="space-y-2">
          {settings.map((s: any) => (
            <Card key={s.key}>
              <CardContent className="pt-4 pb-4 flex items-center gap-3">
                <div className="flex-1">
                  <p className="font-mono text-sm font-medium">{s.key}</p>
                  {s.description && <p className="text-xs text-muted-foreground">{s.description}</p>}
                </div>
                <Input
                  value={editing[s.key] ?? s.value ?? ""}
                  onChange={(e) => setEditing((prev) => ({ ...prev, [s.key]: e.target.value }))}
                  className="w-48"
                />
                <Button
                  size="sm" variant="outline"
                  disabled={saveMutation.isPending}
                  onClick={() => saveMutation.mutate({ key: s.key, value: editing[s.key] ?? s.value, description: s.description })}
                >
                  Update
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// WEBHOOKS SECTION (per-organization, org picker)
// ============================================================================
export function WebhooksSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [orgId, setOrgId] = useState<string>("");
  const [newUrl, setNewUrl] = useState("");
  const [newEvents, setNewEvents] = useState<string[]>([]);
  const [newSecret, setNewSecret] = useState<string | null>(null);

  const EVENT_TYPES = ["call.initiated", "call.connected", "call.ended", "call.failed", "translation.started", "translation.completed", "recording.ready"];

  const { data: companiesData } = useQuery({
    queryKey: ["/api/admin/companies"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/companies", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { companies: [] };
      return res.json();
    },
  });

  const { data: webhooksData, isLoading } = useQuery({
    queryKey: ["/api/admin/orgs", orgId, "webhooks"],
    enabled: !!orgId,
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/orgs/${orgId}/webhooks`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { webhooks: [] };
      return res.json();
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/orgs/${orgId}/webhooks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ url: newUrl, subscribedEvents: newEvents }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Failed to create webhook");
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/orgs", orgId, "webhooks"] });
      setNewSecret(data.webhook?.signingSecret || data.webhook?.secret || null);
      setNewUrl(""); setNewEvents([]);
      toast({ title: "Webhook created" });
    },
    onError: (e: Error) => toast({ title: e.message, variant: "destructive" }),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: number; isActive: boolean }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/orgs/${orgId}/webhooks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ isActive }),
      });
      if (!res.ok) throw new Error("Failed to update");
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/admin/orgs", orgId, "webhooks"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/orgs/${orgId}/webhooks/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to delete");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/orgs", orgId, "webhooks"] });
      toast({ title: "Webhook deleted" });
    },
  });

  const companies = companiesData?.companies || [];
  const webhooks = webhooksData?.webhooks || [];

  return (
    <div className="space-y-6">
      <Select value={orgId} onValueChange={(v) => { setOrgId(v); setNewSecret(null); }}>
        <SelectTrigger className="w-72"><SelectValue placeholder="Select a company..." /></SelectTrigger>
        <SelectContent>
          {companies.map((c: any) => (
            <SelectItem key={c.id || c.organizationId} value={String(c.organizationId || c.id)}>{c.name || c.companyName}</SelectItem>
          ))}
        </SelectContent>
      </Select>

      {!orgId ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground"><Webhook className="w-10 h-10 mx-auto mb-3 opacity-50" /><p>Select a company to manage its webhooks</p></CardContent></Card>
      ) : (
        <>
          <Card>
            <CardHeader><CardTitle className="text-base">New Webhook</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <Input placeholder="https://example.com/webhook" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {EVENT_TYPES.map((ev) => (
                  <Badge
                    key={ev}
                    variant={newEvents.includes(ev) ? "default" : "outline"}
                    className="cursor-pointer"
                    onClick={() => setNewEvents((prev) => prev.includes(ev) ? prev.filter((e) => e !== ev) : [...prev, ev])}
                  >
                    {ev}
                  </Badge>
                ))}
              </div>
              <Button disabled={!newUrl || newEvents.length === 0 || createMutation.isPending} onClick={() => createMutation.mutate()}>
                <Plus className="w-4 h-4 mr-2" />Create Webhook
              </Button>
              {newSecret && (
                <div className="p-3 rounded-lg border border-amber-500/50 bg-amber-500/10 text-sm">
                  <p className="font-medium mb-1">Signing secret (shown once — copy it now):</p>
                  <code className="text-xs break-all">{newSecret}</code>
                </div>
              )}
            </CardContent>
          </Card>

          {isLoading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : webhooks.length === 0 ? (
            <Card><CardContent className="py-8 text-center text-muted-foreground">No webhooks for this company yet.</CardContent></Card>
          ) : (
            <div className="space-y-2">
              {webhooks.map((w: any) => (
                <Card key={w.id}>
                  <CardContent className="pt-4 pb-4 flex items-center justify-between gap-4">
                    <div>
                      <p className="font-mono text-sm">{w.url}</p>
                      <div className="flex gap-1 mt-1 flex-wrap">
                        {(w.subscribedEvents || []).map((e: string) => <Badge key={e} variant="outline" className="text-xs">{e}</Badge>)}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <Switch aria-label={`Webhook ${w.url ?? w.id} active`} checked={w.isActive} onCheckedChange={(v) => toggleMutation.mutate({ id: w.id, isActive: v })} />
                      <ConfirmAction
                        title="Delete this webhook?"
                        description={`NeuraTalk stops sending events to ${w.url}. The company can add it again later.`}
                        confirmLabel="Delete webhook"
                        onConfirm={() => deleteMutation.mutate(w.id)}
                      >
                        <Button size="sm" variant="ghost" className="text-red-500" aria-label={`Delete webhook ${w.url}`}><Trash2 className="w-4 h-4" /></Button>
                      </ConfirmAction>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ============================================================================
// TENANTS SECTION
// ============================================================================
export function TenantsSection() {
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/tenants"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/tenants", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { tenants: [] };
      return res.json();
    },
  });

  const { data: detail, isLoading: loadingDetail, refetch: refetchDetail } = useQuery({
    queryKey: ["/api/admin/tenants", selectedId],
    enabled: selectedId !== null,
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/tenants/${selectedId}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      return res.json();
    },
  });

  const runHealthCheck = async () => {
    if (selectedId === null) return;
    const token = getAuthToken();
    const res = await fetch(`/api/admin/tenants/${selectedId}/health-check`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) { toast({ title: "Health check started" }); refetchDetail(); }
    else toast({ title: "Health check failed to start", variant: "destructive" });
  };

  const tenants = data?.tenants || [];

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  if (selectedId !== null) {
    return (
      <div className="space-y-6">
        <Button variant="outline" size="sm" onClick={() => setSelectedId(null)}>← Back to tenants</Button>
        {loadingDetail ? (
          <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>
        ) : !detail ? (
          <p className="text-sm text-muted-foreground">Could not load tenant details.</p>
        ) : (
          <>
            <Card>
              <CardHeader><CardTitle className="text-base">{detail.organization?.name}</CardTitle><CardDescription>{detail.organization?.slug}</CardDescription></CardHeader>
              <CardContent className="flex items-center gap-4">
                <Badge variant="outline" className="capitalize">{detail.organization?.plan}</Badge>
                <Badge variant={detail.organization?.isActive ? "default" : "destructive"}>{detail.organization?.isActive ? "Active" : "Inactive"}</Badge>
                <Button size="sm" variant="outline" onClick={runHealthCheck}><RefreshCw className="w-4 h-4 mr-2" />Run Health Check</Button>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">Database Isolation</CardTitle></CardHeader>
              <CardContent><pre className="text-xs whitespace-pre-wrap font-mono text-muted-foreground">{JSON.stringify(detail.databaseConfig, null, 2)}</pre></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">Security Policy</CardTitle></CardHeader>
              <CardContent><pre className="text-xs whitespace-pre-wrap font-mono text-muted-foreground">{JSON.stringify(detail.securityPolicy, null, 2)}</pre></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">Health</CardTitle></CardHeader>
              <CardContent><pre className="text-xs whitespace-pre-wrap font-mono text-muted-foreground">{JSON.stringify(detail.health, null, 2)}</pre></CardContent>
            </Card>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {tenants.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">No tenants (organizations) found.</CardContent></Card>
      ) : tenants.map((t: any) => (
        <Card key={t.organization.id} className="cursor-pointer hover:border-primary/50" onClick={() => setSelectedId(t.organization.id)}>
          <CardContent className="pt-4 pb-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Building2 className="w-5 h-5 text-primary" />
              <div>
                <p className="font-medium">{t.organization.name}</p>
                <p className="text-xs text-muted-foreground">{t.stats.users} users · {t.stats.communicationSessions} sessions</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={t.database ? "default" : "outline"} className="text-xs">{t.database ? "DB isolated" : "shared DB"}</Badge>
              <ChevronRight className="w-4 h-4 text-muted-foreground" />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ============================================================================
// DIAGNOSTICS SECTION (Active translator bots + live translation pipeline test)
// ============================================================================
export function DiagnosticsSection() {
  const { toast } = useToast();
  const [testText, setTestText] = useState("Hello, how are you?");
  const [fromLang, setFromLang] = useState("en");
  const [toLang, setToLang] = useState("hi");
  const [testResult, setTestResult] = useState<any>(null);
  const [testing, setTesting] = useState(false);

  const { data: botsData, isLoading, refetch } = useQuery({
    queryKey: ["/api/admin/bots"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/bots", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { count: 0, bots: [] };
      return res.json();
    },
    refetchInterval: 10000,
  });

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const token = getAuthToken();
      const res = await fetch("/api/admin/translation/test", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: testText, from: fromLang, to: toLang }),
      });
      setTestResult(await res.json());
    } catch (e) {
      toast({ title: "Test failed to run", variant: "destructive" });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2"><Bot className="w-4 h-4" />Active Translator Bots</CardTitle>
            <Button variant="outline" size="sm" onClick={() => refetch()}><RefreshCw className="w-4 h-4 mr-2" />Refresh</Button>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : (
            <>
              <p className="text-2xl font-bold text-primary mb-3">{botsData?.count ?? 0} <span className="text-sm font-normal text-muted-foreground">active right now</span></p>
              {(botsData?.bots || []).length > 0 && (
                <pre className="text-xs whitespace-pre-wrap font-mono text-muted-foreground p-3 rounded bg-muted/30">{JSON.stringify(botsData.bots, null, 2)}</pre>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Live Translation Pipeline Test</CardTitle><CardDescription>Runs a real STT/translation/TTS round-trip through the actual production pipeline</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <Textarea value={testText} onChange={(e) => setTestText(e.target.value)} rows={2} />
          <div className="flex gap-2">
            <Input placeholder="from (e.g. en)" value={fromLang} onChange={(e) => setFromLang(e.target.value)} className="w-32" />
            <Input placeholder="to (e.g. hi)" value={toLang} onChange={(e) => setToLang(e.target.value)} className="w-32" />
            <Button disabled={testing} onClick={runTest}>{testing ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Zap className="w-4 h-4 mr-2" />}Run Test</Button>
          </div>
          {testResult && (
            <pre className="text-xs whitespace-pre-wrap font-mono p-3 rounded bg-muted/30">{JSON.stringify(testResult, null, 2)}</pre>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// COMMUNICATION API SECTION
// ============================================================================
export function CommunicationApiSection() {
  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/communication-api/overview"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/communication-api/overview", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { recentSessions: [], pricingConfigs: [] };
      return res.json();
    },
  });

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  const sessions = data?.recentSessions || [];
  const pricing = data?.pricingConfigs || [];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle className="text-base">Recent API Sessions</CardTitle></CardHeader>
        <CardContent>
          {sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No Communication API sessions yet.</p>
          ) : (
            <div className="space-y-2">
              {sessions.map((s: any) => (
                <div key={s.id} className="flex items-center justify-between p-3 rounded-lg border text-sm">
                  <span className="font-mono text-xs">{s.sessionId || s.id}</span>
                  <Badge variant="outline" className="capitalize">{s.status}</Badge>
                  <span className="text-xs text-muted-foreground">{s.createdAt ? new Date(s.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : ""}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">API Key Pricing Configs</CardTitle></CardHeader>
        <CardContent>
          {pricing.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No per-key pricing overrides configured — using platform defaults.</p>
          ) : (
            <div className="space-y-2">
              {pricing.map((p: any) => (
                <div key={p.id} className="p-3 rounded-lg border text-sm flex items-center justify-between">
                  <span>API Key #{p.apiKeyId} · Org #{p.organizationId}</span>
                  <div className="flex gap-3 text-xs text-muted-foreground">
                    <span>Voice: ₹{((p.voiceRatePerSecondPaise || 0) / 100).toFixed(3)}/s</span>
                    <span>Video: ₹{((p.videoRatePerSecondPaise || 0) / 100).toFixed(3)}/s</span>
                    <Badge variant="outline" className="capitalize">{p.billingModel}</Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ============================================================================
// LOCATIONS SECTION
// ============================================================================
export function LocationsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [bulkJson, setBulkJson] = useState("");
  const [bulkType, setBulkType] = useState("countries");

  const { data: countriesData, isLoading } = useQuery({
    queryKey: ["/api/locations/countries"],
    queryFn: async () => {
      const res = await fetch("/api/locations/countries");
      if (!res.ok) return { countries: [] };
      return res.json();
    },
  });

  const bulkImportMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      let parsed;
      try { parsed = JSON.parse(bulkJson); } catch { throw new Error("Invalid JSON"); }
      const res = await fetch("/api/admin/locations/bulk-import", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ type: bulkType, records: parsed }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Import failed");
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/locations/countries"] });
      toast({ title: "Import complete", description: JSON.stringify(data).slice(0, 200) });
      setBulkJson("");
    },
    onError: (e: Error) => toast({ title: e.message, variant: "destructive" }),
  });

  const countries = countriesData?.countries || countriesData?.data || (Array.isArray(countriesData) ? countriesData : []);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><MapPin className="w-4 h-4" />Countries</CardTitle></CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : countries.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No countries in the database yet — use bulk import below.</p>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {countries.map((c: any) => (
                <div key={c.id} className="p-2 rounded border text-sm flex items-center justify-between">
                  <span>{c.name}</span>
                  {c.isEnabled === false && <Badge variant="outline" className="text-xs">disabled</Badge>}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Bulk Import</CardTitle><CardDescription>Paste a JSON array of records (countries/states/districts/cities/villages/pincodes)</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <Select value={bulkType} onValueChange={setBulkType}>
            <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              {["countries", "states", "districts", "cities", "villages", "pincodes"].map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
            </SelectContent>
          </Select>
          <Textarea placeholder='[{"name": "India", "code": "IN"}]' value={bulkJson} onChange={(e) => setBulkJson(e.target.value)} rows={6} className="font-mono text-xs" />
          <Button disabled={!bulkJson || bulkImportMutation.isPending} onClick={() => bulkImportMutation.mutate()}>
            {bulkImportMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Download className="w-4 h-4 mr-2" />}Import
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/** "srtp_encryption_enabled" -> "SRTP encryption": readable flag names, acronyms kept. */
function flagTitle(name?: string): string {
  const ACRONYMS: Record<string, string> = { srtp: "SRTP", api: "API", vad: "VAD", sip: "SIP", pstn: "PSTN", ai: "AI", sms: "SMS", otp: "OTP", tts: "TTS", stt: "STT" };
  const words = (name ?? "").split("_").filter((w) => w && w !== "enabled");
  const text = words.map((w, i) => ACRONYMS[w] ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ");
  return text || (name ?? "");
}
