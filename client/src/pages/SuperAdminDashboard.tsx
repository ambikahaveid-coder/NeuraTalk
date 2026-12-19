import { ThemeToggle } from "@/components/theme-toggle";
import { useState, useEffect, type ReactNode } from "react";
import { Link } from "wouter";
import { useAuth, getAuthToken } from "@/hooks/use-auth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { QueryErrorState } from "@/components/QueryErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  Sparkles, LogOut, Building2, Settings, Check, X, Loader2,
  Users, CreditCard, BarChart3, Shield, Clock, Plus, Minus,
  Phone, Receipt, LayoutDashboard, Bell, Database, Cog,
  TrendingUp, DollarSign, Activity, UserCheck, Search, Edit,
  Trash2, Eye, FileText, Download, Radio, Key, AlertTriangle,
  CheckCircle, XCircle, RefreshCw, History, Globe, Scale,
  HeartPulse, Flag, Headphones, Server, Zap, Lock, PhoneCall,
  Languages, BookOpen, HelpCircle, ToggleLeft, Gauge, MonitorCheck, Video, BadgeCheck, Smartphone
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  LineChart, Line, AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend
} from "recharts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDuration, languageName, CallLogsSection, LanguagesSection, FeatureFlagsSection, LegalSection, SupportSection, SystemHealthSection, SlaDashboardSection, AbuseReportsSection, VoiceClonesSection, PaymentGatewaysSection, ComplianceSection, PlatformSettingsSection, WebhooksSection, TenantsSection, DiagnosticsSection, CommunicationApiSection, LocationsSection } from "./AdminSections";
import { PhoneLinesSection } from "./admin/PhoneLinesSection";
import { BusinessAutomationSection } from "./admin/BusinessAutomationSection";
import { AdsReviewSection } from "./admin/AdsReviewSection";
import { BusinessGroupsAdminSection } from "./admin/BusinessGroupsAdminSection";
import { AppealsAdminSection } from "./admin/AppealsAdminSection";
import { NameReviewsAdminSection } from "./admin/NameReviewsAdminSection";
import { PenLine as NameReviewIcon } from "lucide-react";
import { Gavel, Smartphone as SimIcon, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmAction } from "@/components/ConfirmAction";
import { AssistantAdminSection } from "./admin/AssistantAdminSection";
import { MessageCreditsAdminSection } from "./admin/MessageCreditsAdminSection";
import { GrievancesAdminSection } from "./admin/GrievancesAdminSection";
import { SimBindingAdminSection } from "./admin/SimBindingAdminSection";
import { CompanyHistoryButton, UserHistoryButton } from "./admin/HistoryDialogs";
import { PartnersAdminSection } from "./admin/PartnersAdminSection";
import { LogoWithIcon } from "@/components/Logo";
import { QUALITY_LABEL, NOTICE_LABEL, rupees, type AccountHealth, type PolicyNotice } from "@/lib/account-health";

type Section = "overview" | "companies" | "users" | "billing" | "analytics" | "calls" | "languages" | "integrations" | "feature-flags" | "legal" | "support" | "health" | "sla" | "abuse" | "voices" | "payments" | "audit" | "settings" | "compliance" | "platform-settings" | "webhooks" | "tenants" | "diagnostics" | "communication-api" | "locations" | "phone-lines" | "bots-api" | "business-ads" | "business-groups" | "appeals" | "name-reviews" | "ai-assistant" | "message-credits" | "partners" | "grievances" | "sim-binding";

const menuItems: { id: Section; label: string; icon: React.ReactNode; group?: string }[] = [
  { id: "overview", label: "Overview", icon: <LayoutDashboard className="w-4 h-4" />, group: "Dashboard" },
  { id: "companies", label: "Companies", icon: <Building2 className="w-4 h-4" />, group: "Management" },
  { id: "tenants", label: "Tenants", icon: <Building2 className="w-4 h-4" />, group: "Management" },
  { id: "users", label: "Users & Roles", icon: <Users className="w-4 h-4" />, group: "Management" },
  { id: "calls", label: "Call Logs", icon: <PhoneCall className="w-4 h-4" />, group: "Management" },
  { id: "bots-api", label: "Bots & API", icon: <Key className="w-4 h-4" />, group: "Management" },
  { id: "business-ads", label: "Business Ads", icon: <Key className="w-4 h-4" />, group: "Management" },
  { id: "business-groups", label: "Business Groups", icon: <Users className="w-4 h-4" />, group: "Management" },
  { id: "appeals", label: "Review requests", icon: <Scale className="w-4 h-4" />, group: "Management" },
  { id: "name-reviews", label: "Name reviews", icon: <NameReviewIcon className="w-4 h-4" />, group: "Management" },
  { id: "ai-assistant", label: "AI Assistant", icon: <Key className="w-4 h-4" />, group: "Revenue" },
  { id: "billing", label: "Billing & Plans", icon: <CreditCard className="w-4 h-4" />, group: "Revenue" },
  { id: "partners", label: "Partners", icon: <Building2 className="w-4 h-4" />, group: "Revenue" },
  { id: "message-credits", label: "Business Payments", icon: <CreditCard className="w-4 h-4" />, group: "Revenue" },
  { id: "payments", label: "Payment Gateways", icon: <CreditCard className="w-4 h-4" />, group: "Revenue" },
  { id: "analytics", label: "Analytics", icon: <BarChart3 className="w-4 h-4" />, group: "Revenue" },
  { id: "languages", label: "Languages", icon: <Globe className="w-4 h-4" />, group: "Platform" },
  { id: "integrations", label: "API & Keys", icon: <Key className="w-4 h-4" />, group: "Platform" },
  { id: "webhooks", label: "Webhooks", icon: <Key className="w-4 h-4" />, group: "Platform" },
  { id: "communication-api", label: "Communication API", icon: <Key className="w-4 h-4" />, group: "Platform" },
  { id: "phone-lines", label: "Phone Lines", icon: <PhoneCall className="w-4 h-4" />, group: "Platform" },
  { id: "locations", label: "Locations", icon: <Globe className="w-4 h-4" />, group: "Platform" },
  { id: "feature-flags", label: "Feature Flags", icon: <ToggleLeft className="w-4 h-4" />, group: "Platform" },
  { id: "platform-settings", label: "Platform Settings", icon: <Settings className="w-4 h-4" />, group: "Platform" },
  { id: "legal", label: "Legal & Content", icon: <Scale className="w-4 h-4" />, group: "Content" },
  { id: "support", label: "Support", icon: <Headphones className="w-4 h-4" />, group: "Content" },
  { id: "health", label: "System Health", icon: <HeartPulse className="w-4 h-4" />, group: "System" },
  { id: "sla", label: "SLA Dashboard", icon: <HeartPulse className="w-4 h-4" />, group: "System" },
  { id: "diagnostics", label: "Diagnostics", icon: <HeartPulse className="w-4 h-4" />, group: "System" },
  { id: "compliance", label: "Compliance", icon: <Shield className="w-4 h-4" />, group: "System" },
  { id: "abuse", label: "Abuse Reports", icon: <Shield className="w-4 h-4" />, group: "System" },
  { id: "grievances", label: "Grievances", icon: <Gavel className="w-4 h-4" />, group: "System" },
  { id: "sim-binding", label: "SIM binding", icon: <SimIcon className="w-4 h-4" />, group: "System" },
  { id: "voices", label: "Voice Clones", icon: <Users className="w-4 h-4" />, group: "System" },
  { id: "audit", label: "Audit Logs", icon: <History className="w-4 h-4" />, group: "System" },
  { id: "settings", label: "Settings", icon: <Settings className="w-4 h-4" />, group: "System" },
];

/**
 * The sidebar shows these 18 entries instead of all 36 sections. Related
 * sections share one entry and appear as tabs on its page. Every section keeps
 * its own address (#webhooks, #sla, ...), so existing links still open it.
 */
const navEntries: { label: string; icon: React.ReactNode; group: string; members: Section[] }[] = [
  { label: "Overview", icon: <LayoutDashboard className="w-4 h-4" />, group: "Dashboard", members: ["overview"] },
  { label: "Companies", icon: <Building2 className="w-4 h-4" />, group: "People & businesses", members: ["companies", "tenants"] },
  { label: "Users & Roles", icon: <Users className="w-4 h-4" />, group: "People & businesses", members: ["users"] },
  { label: "Call Logs", icon: <PhoneCall className="w-4 h-4" />, group: "People & businesses", members: ["calls"] },
  { label: "Voice Clones", icon: <Users className="w-4 h-4" />, group: "People & businesses", members: ["voices"] },
  { label: "Business reviews", icon: <Scale className="w-4 h-4" />, group: "People & businesses", members: ["appeals", "name-reviews", "business-ads", "business-groups"] },
  { label: "Billing & Payments", icon: <CreditCard className="w-4 h-4" />, group: "Revenue", members: ["billing", "message-credits", "payments"] },
  { label: "AI Assistant", icon: <Key className="w-4 h-4" />, group: "Revenue", members: ["ai-assistant"] },
  { label: "Partners", icon: <Building2 className="w-4 h-4" />, group: "Revenue", members: ["partners"] },
  { label: "Analytics", icon: <BarChart3 className="w-4 h-4" />, group: "Revenue", members: ["analytics"] },
  { label: "API & Integrations", icon: <Key className="w-4 h-4" />, group: "Platform", members: ["integrations", "webhooks", "communication-api", "bots-api"] },
  { label: "Phone Lines", icon: <PhoneCall className="w-4 h-4" />, group: "Platform", members: ["phone-lines"] },
  { label: "Languages & Locations", icon: <Globe className="w-4 h-4" />, group: "Platform", members: ["languages", "locations"] },
  { label: "Settings", icon: <Settings className="w-4 h-4" />, group: "Platform", members: ["settings", "platform-settings", "feature-flags"] },
  { label: "Legal & Support", icon: <Scale className="w-4 h-4" />, group: "Platform", members: ["legal", "support"] },
  { label: "Trust & Safety", icon: <Shield className="w-4 h-4" />, group: "System", members: ["abuse", "grievances", "compliance", "sim-binding"] },
  { label: "System Health", icon: <HeartPulse className="w-4 h-4" />, group: "System", members: ["health", "sla", "diagnostics"] },
  { label: "Audit Logs", icon: <History className="w-4 h-4" />, group: "System", members: ["audit"] },
];

export default function SuperAdminDashboard() {
  const { user, logout } = useAuth();
  // The open section lives in the address (#companies), so a refresh keeps it and links can be shared.
  const sectionFromHash = (): Section => {
    const h = typeof window === "undefined" ? "" : window.location.hash.replace(/^#/, "");
    return (menuItems.some((m) => m.id === h) ? h : "overview") as Section;
  };
  const [activeSection, setActiveSectionState] = useState<Section>(sectionFromHash);
  const [menuOpen, setMenuOpen] = useState(false);
  const setActiveSection = (s: Section) => {
    setActiveSectionState(s);
    setMenuOpen(false);
    try { window.history.replaceState(null, "", `#${s}`); } catch { /* ignore */ }
  };
  useEffect(() => {
    const onHash = () => setActiveSectionState(sectionFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const activeItem = menuItems.find((m) => m.id === activeSection);
  const activeEntry = navEntries.find((e) => e.members.includes(activeSection));

  return (
    <div className="min-h-screen bg-background flex">
      {menuOpen && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setMenuOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-40 w-64 border-r bg-card flex flex-col transition-transform md:static md:z-auto md:translate-x-0 ${menuOpen ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="p-4 border-b">
          <Link href="/admin">
            <div className="flex items-center gap-2 cursor-pointer">
              <LogoWithIcon size="md" />
            </div>
          </Link>
          <Badge variant="destructive" className="mt-2 text-xs">
            <Shield className="w-3 h-3 mr-1" />
            Super Admin
          </Badge>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto" aria-label="Admin sections">
          {navEntries.map((entry, i) => {
            const showGroup = i === 0 || navEntries[i - 1].group !== entry.group;
            const active = entry.members.includes(activeSection);
            return (
              <div key={entry.label}>
                {showGroup && (
                  <p className="text-xs uppercase tracking-wider text-muted-foreground px-3 pt-4 pb-1 font-semibold">
                    {entry.group}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setActiveSection(entry.members[0])}
                  aria-current={active ? "page" : undefined}
                  className={`w-full min-h-10 flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    active ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                  data-testid={`menu-${entry.members[0]}`}
                >
                  {entry.icon}
                  {entry.label}
                </button>
              </div>
            );
          })}
          <p className="text-xs uppercase tracking-wider text-muted-foreground px-3 pt-4 pb-1 font-semibold">Tools</p>
          {[
            { href: "/admin/live", label: "Live monitor", icon: <Radio className="w-4 h-4" />, testId: "button-live-monitor" },
            { href: "/admin/config", label: "Config", icon: <Cog className="w-4 h-4" />, testId: "button-config" },
            { href: "/admin/transcripts", label: "Transcripts", icon: <FileText className="w-4 h-4" />, testId: "button-transcripts" },
            { href: "/call", label: "Test call", icon: <Phone className="w-4 h-4" />, testId: "button-call" },
          ].map((t) => (
            <Link key={t.href} href={t.href} className="w-full min-h-10 flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground" data-testid={t.testId}>
              {t.icon}
              {t.label}
            </Link>
          ))}
        </nav>

        <div className="p-4 border-t">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-8 h-8 rounded-full bg-primary/20 flex items-center justify-center">
              <Shield className="w-4 h-4 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{user?.email || user?.phone}</p>
              <p className="text-xs text-muted-foreground">Administrator</p>
            </div>
          </div>
          <Button variant="outline" size="sm" className="w-full" onClick={logout} data-testid="button-logout">
            <LogOut className="w-4 h-4 mr-2" />
            Log out
          </Button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-auto">
        <header className="sticky top-0 z-10 bg-card/95 backdrop-blur border-b px-4 py-4 md:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <Button variant="outline" size="sm" className="md:hidden" onClick={() => setMenuOpen(true)} data-testid="button-admin-menu">Menu</Button>
              <div className="min-w-0">
              <h1 className="text-2xl font-bold" data-testid="text-admin-section-title">{activeItem?.label ?? "Overview"}</h1>
              <p className="text-sm text-muted-foreground">
                {{ overview: "Platform overview and quick actions", companies: "Manage B2B company accounts", tenants: "Per-tenant database isolation, security policy & health", users: "Manage platform users & role assignments", billing: "Revenue plans, subscriptions & invoices", payments: "Payment gateway configuration", analytics: "Platform metrics, charts & reports", calls: "View all call logs & quality metrics", languages: "Manage supported translation languages", integrations: "Enterprise API keys & third-party configs", webhooks: "Per-company webhook endpoints", "communication-api": "Communication API sessions & pricing", "phone-lines": "Exotel line, incoming calls and business numbers", "bots-api": "Company auto-reply bots and API sending: usage and pause", "business-ads": "Review click-to-chat ads before customers see them", "business-groups": "Groups businesses run with customers: suspend or clear", appeals: "Businesses asking you to review a rejected template or an account decision", "name-reviews": "Business display name changes waiting for your review", "ai-assistant": "AI assistant plans, subscriptions and payments","message-credits": "Confirm business payments for credit and plans, packs and special rates", partners: "Resellers selling NeuraTalk Business under their own brand", locations: "Countries, states, cities & pincodes", "feature-flags": "Toggle platform features & rollout control", "platform-settings": "Generic platform key/value configuration", legal: "Legal documents, privacy policy & terms", support: "Support contacts & help resources", health: "Real-time system health & service status", sla: "Availability, latency & throughput SLAs", diagnostics: "Active translator bots & live pipeline test", compliance: "Backup jobs & data residency policies", abuse: "Review and act on user-submitted reports", grievances: "Complaints with their legal deadlines, court / government orders", "sim-binding": "SIM checks and browser logins (DoT telecom rules)", voices: "Voices people recorded for translated calls", audit: "System activity and audit trail", settings: "Platform-wide configuration" }[activeSection]}
              </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ThemeToggle />
            </div>
          </div>
        </header>

        <div className="p-4 md:p-6">
          {activeEntry && activeEntry.members.length > 1 && (
            <div className="mb-5 flex flex-wrap gap-2 border-b pb-3" role="tablist" aria-label={activeEntry.label}>
              {activeEntry.members.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={id === activeSection}
                  onClick={() => setActiveSection(id)}
                  className={`min-h-10 rounded-full px-4 text-sm font-medium transition-colors ${
                    id === activeSection ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                  data-testid={`tab-${id}`}
                >
                  {menuItems.find((m) => m.id === id)?.label ?? id}
                </button>
              ))}
            </div>
          )}
          {activeSection === "overview" && <OverviewSection onOpen={setActiveSection} />}
          {activeSection === "companies" && <CompaniesSection />}
          {activeSection === "users" && <UsersSection />}
          {activeSection === "billing" && <BillingSection />}
          {activeSection === "analytics" && <AnalyticsSection />}
          {activeSection === "calls" && <CallLogsSection />}
          {activeSection === "languages" && <LanguagesSection />}
          {activeSection === "integrations" && <IntegrationsSection />}
          {activeSection === "feature-flags" && <FeatureFlagsSection />}
          {activeSection === "legal" && <LegalSection />}
          {activeSection === "support" && <SupportSection />}
          {activeSection === "health" && <SystemHealthSection />}
          {activeSection === "sla" && <SlaDashboardSection />}
          {activeSection === "diagnostics" && <DiagnosticsSection />}
          {activeSection === "compliance" && <ComplianceSection />}
          {activeSection === "abuse" && <AbuseReportsSection />}
          {activeSection === "grievances" && <GrievancesAdminSection />}
          {activeSection === "sim-binding" && <SimBindingAdminSection />}
          {activeSection === "voices" && <VoiceClonesSection />}
          {activeSection === "payments" && <PaymentGatewaysSection />}
          {activeSection === "platform-settings" && <PlatformSettingsSection />}
          {activeSection === "webhooks" && <WebhooksSection />}
          {activeSection === "tenants" && <TenantsSection />}
          {activeSection === "communication-api" && <CommunicationApiSection />}
          {activeSection === "locations" && <LocationsSection />}
          {activeSection === "phone-lines" && <PhoneLinesSection />}
          {activeSection === "bots-api" && <BusinessAutomationSection />}
          {activeSection === "business-ads" && <AdsReviewSection />}
          {activeSection === "business-groups" && <BusinessGroupsAdminSection />}
          {activeSection === "appeals" && <AppealsAdminSection />}
          {activeSection === "name-reviews" && <NameReviewsAdminSection />}
          {activeSection === "ai-assistant" && <AssistantAdminSection />}
          {activeSection === "message-credits" && <MessageCreditsAdminSection />}
          {activeSection === "partners" && <PartnersAdminSection />}
          {activeSection === "audit" && <AuditSection />}
          {activeSection === "settings" && <SettingsSection />}
        </div>
      </main>
    </div>
  );
}

function OverviewSection({ onOpen }: { onOpen: (s: Section) => void }) {
  const { data: stats, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["/api/admin/stats"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/stats", {
        headers: { Authorization: `Bearer ${token}` },
      });
      // Previously swallowed every failure into fake zero stats — the
      // first thing a super admin sees on login would silently read
      // "0 companies, 0 users, ₹0 revenue" during a real outage instead of
      // showing an actual error. Let it throw so isError reflects reality.
      if (!res.ok) throw new Error("Failed to load platform stats");
      return res.json();
    },
    refetchInterval: 30_000,
  });

  const { data: pendingCompanies } = useQuery({
    queryKey: ["/api/admin/companies"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/companies", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { companies: [] };
      return res.json();
    },
  });

  const pendingCount = pendingCompanies?.companies?.filter((c: any) => c.status === "pending").length || 0;
  const authGet = async (path: string) => {
    const res = await fetch(path, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    return res.json();
  };
  const reviews = useQuery<{ reviews: Array<{ status: string }> }>({ queryKey: ["/api/admin/template-reviews"], queryFn: () => authGet("/api/admin/template-reviews"), refetchInterval: 60_000 });
  const verifications = useQuery<{ requests: Array<{ status: string }> }>({ queryKey: ["/api/admin/verification-requests"], queryFn: () => authGet("/api/admin/verification-requests"), refetchInterval: 60_000 });
  const abuse = useQuery<{ reports: Array<{ status: string }> }>({ queryKey: ["/api/admin/abuse-reports"], queryFn: () => authGet("/api/admin/abuse-reports"), refetchInterval: 60_000 });
  // Real service checks (the server tests each one); nothing here is assumed to be up.
  const health = useQuery<Record<string, boolean>>({ queryKey: ["/api/health/keys"], queryFn: () => authGet("/api/health/keys"), refetchInterval: 30_000 });

  const pendingItems = [
    { n: pendingCount, label: "companies waiting for approval", section: "companies" as Section },
    { n: (reviews.data?.reviews ?? []).filter((r) => r.status === "pending").length, label: "message templates to review", section: "companies" as Section },
    { n: (verifications.data?.requests ?? []).filter((r) => r.status === "pending").length, label: "verified-tick requests", section: "companies" as Section },
    { n: (abuse.data?.reports ?? []).filter((r) => r.status === "pending" || r.status === "open").length, label: "abuse reports to review", section: "abuse" as Section },
  ].filter((i) => i.n > 0);
  const pendingLoading = reviews.isLoading || verifications.isLoading || abuse.isLoading;

  const h = health.data;
  const services: Array<{ label: string; ok: boolean | undefined; off: string }> = [
    { label: "Database", ok: h?.database, off: "Down" },
    { label: "Cache and presence (Redis)", ok: h?.redis, off: "Down" },
    { label: "Calls (LiveKit)", ok: h?.livekit, off: "Not connected" },
    { label: "Translation (AI)", ok: h ? Boolean(h.openai && h.azure_translate) : undefined, off: "Not working" },
    { label: "Speech recognition", ok: h?.azure_stt, off: "Not working" },
    { label: "Push notifications", ok: h?.firebase_admin, off: "Not connected" },
    { label: "SMS / phone calls (MSG91)", ok: h?.msg91, off: "Off" },
    { label: "Payments (Razorpay)", ok: h?.razorpay, off: "Off" },
  ];

  if (isError) {
    return (
      <div className="max-w-md mx-auto py-8">
        <QueryErrorState error={error} onRetry={() => refetch()} label="platform stats" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {isLoading ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)
        ) : (
        <>
        <StatCard title="Total Companies" value={stats?.companies || 0} icon={<Building2 className="w-5 h-5" />} />
        <StatCard title="Users" value={stats?.users || 0} icon={<Users className="w-5 h-5" />} />
        <StatCard title="Call revenue (all time)" value={`₹${(stats?.revenue || 0).toLocaleString()}`} icon={<DollarSign className="w-5 h-5" />} />
        <StatCard title="Total Calls" value={stats?.calls || 0} icon={<Phone className="w-5 h-5" />} />
        </>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg flex items-center gap-2">
              <Bell className="w-5 h-5 text-amber-500" />
              Needs your attention
            </CardTitle>
          </CardHeader>
          <CardContent>
            {pendingLoading ? (
              <Skeleton className="h-20 rounded-lg" />
            ) : pendingItems.length > 0 ? (
              <div className="space-y-2" data-testid="admin-pending-list">
                {pendingItems.map((i) => (
                  <button key={i.label} type="button" onClick={() => onOpen(i.section)} className="flex w-full items-center justify-between rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-left hover:bg-amber-500/15">
                    <span className="flex items-center gap-3"><Clock className="w-5 h-5 text-amber-500" /><span className="font-medium">{i.n} {i.label}</span></span>
                    <Badge variant="outline" className="text-amber-600 border-amber-500 dark:text-amber-400">Review</Badge>
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-center py-6 text-muted-foreground" data-testid="admin-pending-empty">
                <Check className="w-8 h-8 mx-auto mb-2 text-green-500" />
                <p>Nothing waiting: no companies, templates, verifications or reports to review.</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg flex items-center gap-2">
              <Activity className="w-5 h-5 text-primary" />
              Quick Actions
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3">
              <Link href="/admin/config">
                <Button variant="outline" className="w-full h-auto py-4 flex-col gap-2">
                  <Database className="w-5 h-5" />
                  <span className="text-xs">Configure</span>
                </Button>
              </Link>
              <Link href="/call">
                <Button variant="outline" className="w-full h-auto py-4 flex-col gap-2">
                  <Phone className="w-5 h-5" />
                  <span className="text-xs">Test Call</span>
                </Button>
              </Link>
              <Button variant="outline" className="w-full h-auto py-4 flex-col gap-2" onClick={() => onOpen("analytics")} data-testid="button-quick-reports">
                <Receipt className="w-5 h-5" />
                <span className="text-xs">View Reports</span>
              </Button>
              <Button variant="outline" className="w-full h-auto py-4 flex-col gap-2" onClick={() => onOpen("users")} data-testid="button-quick-users">
                <UserCheck className="w-5 h-5" />
                <span className="text-xs">Add User</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-green-500" />
            Platform Health
          </CardTitle>
        </CardHeader>
        <CardContent>
          {health.isError ? (
            <p className="text-sm text-destructive">Couldn't check the services right now.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" data-testid="admin-health">
              {services.map((s) => (
                <div key={s.label} className={`p-4 rounded-lg border ${s.ok === undefined ? "bg-muted/40" : s.ok ? "bg-green-500/10 border-green-500/20" : "bg-red-500/10 border-red-500/20"}`}>
                  <div className="flex items-center gap-2 mb-1">
                    <div className={`w-2 h-2 rounded-full ${s.ok === undefined ? "bg-muted-foreground" : s.ok ? "bg-green-500" : "bg-red-500"}`} />
                    <span className="text-sm font-medium">{s.label}</span>
                  </div>
                  <p className={`text-lg font-semibold ${s.ok === undefined ? "text-muted-foreground" : s.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                    {s.ok === undefined ? "Checking…" : s.ok ? "Working" : s.off}
                  </p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function StatCard({ title, value, icon, trend }: { title: string; value: string | number; icon: React.ReactNode; trend?: string }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-muted-foreground">{title}</p>
            <p className="text-2xl font-bold mt-1">{value}</p>
            {trend && (
              <p className="text-xs text-green-500 mt-1 flex items-center gap-1">
                <TrendingUp className="w-3 h-3" />
                {trend} this month
              </p>
            )}
          </div>
          <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center text-primary">
            {icon}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function CompaniesSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [rejectReason, setRejectReason] = useState("");
  const [rejectingId, setRejectingId] = useState<number | null>(null);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspendingId, setSuspendingId] = useState<number | null>(null);
  const [deactivateReason, setDeactivateReason] = useState("");
  const [deactivatingId, setDeactivatingId] = useState<number | null>(null);
  const [adjustingId, setAdjustingId] = useState<number | null>(null);
  const [walletAmountRupees, setWalletAmountRupees] = useState("");
  const [walletPaymentRef, setWalletPaymentRef] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "approved" | "rejected" | "suspended" | "deactivated" | "verification">("all");
  const [showCreateCompany, setShowCreateCompany] = useState(false);
  const [newCompany, setNewCompany] = useState({
    companyName: "",
    industry: "",
    website: "",
    companyEmail: "",
    companyPhone: "",
    plan: "free" as "free" | "pro" | "enterprise",
    adminName: "",
    adminEmail: "",
    adminPhone: "",
    autoApprove: true,
    initialWalletRupees: 0,
    paymentReference: "",
  });

  const { data: companiesData, isLoading } = useQuery({
    queryKey: ["/api/admin/companies"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/companies", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to load companies");
      return res.json();
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (companyId: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/approve`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to approve");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      toast({ title: "Company Approved", description: "Billing workspace activated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async ({ companyId, reason }: { companyId: number; reason: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) throw new Error("Failed to reject");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      setRejectingId(null);
      setRejectReason("");
      toast({ title: "Company Rejected" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const suspendMutation = useMutation({
    mutationFn: async ({ companyId, reason }: { companyId: number; reason: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/suspend`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "Failed to suspend");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      setSuspendingId(null);
      setSuspendReason("");
      toast({ title: "Company Suspended" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const reactivateMutation = useMutation({
    mutationFn: async (companyId: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/reactivate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "Failed to reactivate");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      toast({ title: "Company Reactivated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: async ({ companyId, reason }: { companyId: number; reason: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/deactivate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "Failed to deactivate");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      setDeactivatingId(null);
      setDeactivateReason("");
      toast({ title: "Company Deactivated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  // Business messaging per company, by category (last 30 days).
  const { data: overviewData } = useQuery<{
    byBusiness: Record<string, { marketing: number; utility: number; otp: number; chat: number; blocked: number; pendingTemplates: number }>;
    health?: Record<string, AccountHealth>;
    tiers?: number[];
  }>({
    queryKey: ["/api/admin/messaging-overview"],
    queryFn: async () => {
      const res = await fetch("/api/admin/messaging-overview", { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Failed to load messaging overview");
      return res.json();
    },
  });

  // Blue verified tick customers see next to the business name.
  const verifyMutation = useMutation({
    mutationFn: async ({ companyId, verified }: { companyId: number; verified: boolean }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ verified }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "Failed to change verification");
      return res.json();
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      toast({ title: vars.verified ? "Business verified" : "Verified tick removed" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const adjustWalletMutation = useMutation({
    mutationFn: async ({ companyId, amount, reason, paymentReference }: { companyId: number; amount: number; reason: string; paymentReference: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/companies/${companyId}/credits`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount, reason, paymentReference }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || "Failed to adjust wallet balance");
      return body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      setAdjustingId(null);
      setWalletAmountRupees("");
      setWalletPaymentRef("");
      toast({ title: "Wallet Updated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const createCompanyMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      const payload: Record<string, any> = {
        companyName: newCompany.companyName,
        adminName: newCompany.adminName,
        plan: newCompany.plan,
        autoApprove: newCompany.autoApprove,
        initialWalletRupees: newCompany.initialWalletRupees,
        paymentReference: newCompany.paymentReference.trim() || undefined,
      };
      if (newCompany.industry) payload.industry = newCompany.industry;
      if (newCompany.website) payload.website = newCompany.website;
      if (newCompany.companyEmail) payload.companyEmail = newCompany.companyEmail;
      if (newCompany.companyPhone) payload.companyPhone = newCompany.companyPhone;
      if (newCompany.adminEmail) payload.adminEmail = newCompany.adminEmail;
      if (newCompany.adminPhone) payload.adminPhone = newCompany.adminPhone;

      const res = await fetch("/api/admin/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to create company");
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setShowCreateCompany(false);
      setNewCompany({
        companyName: "", industry: "", website: "", companyEmail: "", companyPhone: "",
        plan: "free", adminName: "", adminEmail: "", adminPhone: "", autoApprove: true, initialWalletRupees: 0, paymentReference: "",
      });
      toast({ 
        title: "Company Created", 
        description: `${data.company?.name} created with admin account` 
      });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const companies = companiesData?.companies || [];
  const awaitingVerification = (c: any) => c.status === "approved" && !c.verifiedAt && !!c.verificationRequestedAt;
  const filteredCompanies = filter === "all"
    ? companies
    : filter === "verification"
      ? companies.filter(awaitingVerification)
      : companies.filter((c: any) => c.status === filter);
  const verificationCount = companies.filter(awaitingVerification).length;

  const pendingCount = companies.filter((c: any) => c.status === "pending").length;
  const approvedCount = companies.filter((c: any) => c.status === "approved").length;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="cursor-pointer hover:border-primary/50" onClick={() => setFilter("pending")}>
          <CardContent className="pt-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-amber-500/20 flex items-center justify-center">
                <Clock className="w-6 h-6 text-amber-500" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Pending</p>
                <p className="text-2xl font-bold">{pendingCount}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:border-primary/50" onClick={() => setFilter("approved")}>
          <CardContent className="pt-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-green-500/20 flex items-center justify-center">
                <Check className="w-6 h-6 text-green-500" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Approved</p>
                <p className="text-2xl font-bold">{approvedCount}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="cursor-pointer hover:border-primary/50" onClick={() => setFilter("all")}>
          <CardContent className="pt-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-primary/20 flex items-center justify-center">
                <Building2 className="w-6 h-6 text-primary" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Total</p>
                <p className="text-2xl font-bold">{companies.length}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-2">
          {(["all", "pending", "approved", "verification", "rejected", "suspended", "deactivated"] as const).map((f) => (
            <Button
              key={f}
              variant={filter === f ? "default" : "outline"}
              size="sm"
              onClick={() => setFilter(f)}
              data-testid={`filter-${f}`}
            >
              {f === "verification" ? "Verification requests" : f.charAt(0).toUpperCase() + f.slice(1)}
              {f === "pending" && pendingCount > 0 && (
                <Badge variant="secondary" className="ml-2">{pendingCount}</Badge>
              )}
              {f === "verification" && verificationCount > 0 && (
                <Badge variant="secondary" className="ml-2">{verificationCount}</Badge>
              )}
            </Button>
          ))}
        </div>
        <Button onClick={() => setShowCreateCompany(true)} data-testid="button-create-company">
          <Plus className="w-4 h-4 mr-2" />
          Create Company
        </Button>
      </div>

      <Dialog open={showCreateCompany} onOpenChange={setShowCreateCompany}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Create New Company</DialogTitle>
            <DialogDescription>
              Create an enterprise/B2B company account with admin user
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-6 py-4">
            <div className="space-y-4">
              <h4 className="font-medium text-sm text-muted-foreground">Company Details</h4>
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="text-sm font-medium">Company Name *</label>
                  <Input
                    value={newCompany.companyName}
                    onChange={(e) => setNewCompany({ ...newCompany, companyName: e.target.value })}
                    placeholder="Acme Corporation"
                    data-testid="input-company-name"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Industry</label>
                  <Input
                    value={newCompany.industry}
                    onChange={(e) => setNewCompany({ ...newCompany, industry: e.target.value })}
                    placeholder="Technology"
                    data-testid="input-company-industry"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Website</label>
                  <Input
                    value={newCompany.website}
                    onChange={(e) => setNewCompany({ ...newCompany, website: e.target.value })}
                    placeholder="https://acme.com"
                    data-testid="input-company-website"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Company Email</label>
                  <Input
                    value={newCompany.companyEmail}
                    onChange={(e) => setNewCompany({ ...newCompany, companyEmail: e.target.value })}
                    placeholder="contact@acme.com"
                    data-testid="input-company-email"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Company Phone</label>
                  <Input
                    value={newCompany.companyPhone}
                    onChange={(e) => setNewCompany({ ...newCompany, companyPhone: e.target.value })}
                    placeholder="+91 98765 43210"
                    data-testid="input-company-phone"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Plan</label>
                  <Select 
                    value={newCompany.plan} 
                    onValueChange={(v) => setNewCompany({ ...newCompany, plan: v as any })}
                  >
                    <SelectTrigger data-testid="select-company-plan">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="free">Free</SelectItem>
                      <SelectItem value="pro">Pro</SelectItem>
                      <SelectItem value="enterprise">Enterprise</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-sm font-medium">Opening balance (INR, only if already paid)</label>
                  <Input
                    type="number"
                    value={newCompany.initialWalletRupees}
                    onChange={(e) => setNewCompany({ ...newCompany, initialWalletRupees: parseFloat(e.target.value) || 0 })}
                    data-testid="input-initial-wallet"
                  />
                </div>
                {newCompany.initialWalletRupees > 0 && (
                  <div>
                    <label className="text-sm font-medium">Payment reference (UTR / invoice no.)</label>
                    <Input
                      value={newCompany.paymentReference}
                      onChange={(e) => setNewCompany({ ...newCompany, paymentReference: e.target.value })}
                      placeholder="e.g. UTR 4321 0987 6543"
                      data-testid="input-initial-payment-ref"
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-4">
              <h4 className="font-medium text-sm text-muted-foreground">Company Admin User</h4>
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="text-sm font-medium">Admin Name *</label>
                  <Input
                    value={newCompany.adminName}
                    onChange={(e) => setNewCompany({ ...newCompany, adminName: e.target.value })}
                    placeholder="John Doe"
                    data-testid="input-admin-name"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Admin Email</label>
                  <Input
                    value={newCompany.adminEmail}
                    onChange={(e) => setNewCompany({ ...newCompany, adminEmail: e.target.value })}
                    placeholder="john@acme.com"
                    data-testid="input-admin-email"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Admin Phone</label>
                  <Input
                    value={newCompany.adminPhone}
                    onChange={(e) => setNewCompany({ ...newCompany, adminPhone: e.target.value })}
                    placeholder="+91 98765 43210"
                    data-testid="input-admin-phone"
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Either email or phone is required. The admin can login using OTP to this credential.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="autoApprove"
                checked={newCompany.autoApprove}
                onChange={(e) => setNewCompany({ ...newCompany, autoApprove: e.target.checked })}
                className="rounded"
              />
              <label htmlFor="autoApprove" className="text-sm">
                Auto-approve company and activate billing immediately
              </label>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateCompany(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => createCompanyMutation.mutate()}
              disabled={!newCompany.companyName.trim() || !newCompany.adminName.trim() || (!newCompany.adminEmail.trim() && !newCompany.adminPhone.trim()) || createCompanyMutation.isPending}
              data-testid="button-confirm-create-company"
            >
              {createCompanyMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Building2 className="w-4 h-4 mr-2" />
              )}
              Create Company
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Card>
        <CardHeader>
          <CardTitle>Companies</CardTitle>
          <CardDescription>
            {filter === "all" ? "All registered companies" : `${filter.charAt(0).toUpperCase() + filter.slice(1)} companies`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {filteredCompanies.length > 0 ? (
            <div className="space-y-3">
              {filteredCompanies.map((company: any) => (
                <div 
                  key={company.id}
                  className="p-4 rounded-lg border bg-card hover:bg-accent/5 transition-colors"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        {company.logoUrl ? (
                          <img src={company.logoUrl} alt="" className="w-7 h-7 rounded-full object-cover border" />
                        ) : null}
                        <h3 className="font-semibold truncate">{company.name}</h3>
                        {company.verifiedAt && (
                          <BadgeCheck className="w-5 h-5 text-blue-600 shrink-0" aria-label="Verified business" data-testid={`verified-${company.id}`} />
                        )}
                        <Badge variant={
                          company.status === "approved" ? "default" :
                          company.status === "pending" ? "secondary" : "destructive"
                        }>
                          {company.status}
                        </Badge>
                        {company.settings?.selfServe && (
                          <Badge variant="outline" className="gap-1"><Smartphone className="w-3 h-3" />Signed up in app</Badge>
                        )}
                        {awaitingVerification(company) && (
                          <Badge variant="secondary" className="bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">Wants verification</Badge>
                        )}
                      </div>
                      {company.description && <p className="text-sm text-muted-foreground line-clamp-2">{company.description}</p>}
                      <p className="text-sm text-muted-foreground">{company.industry || "No industry"}</p>
                      <div className="flex flex-wrap gap-4 mt-2 text-xs text-muted-foreground">
                        <span>Email: {company.contactEmail || company.email || "Not provided"}</span>
                        {company.account?.walletBalancePaise !== undefined && (
                          <span className="font-medium">
                            Wallet: ₹{((company.account.walletBalancePaise || 0) / 100).toLocaleString()}
                          </span>
                        )}
                        {company.activeSubscription?.planName && <span>Plan: {company.activeSubscription.planName}</span>}
                      </div>
                      {overviewData?.byBusiness?.[company.id] && (
                        <div className="flex flex-wrap gap-2 mt-2 text-xs" data-testid={`messaging-mix-${company.id}`}>
                          <span className="text-muted-foreground">Last 30 days:</span>
                          <Badge variant="outline">Marketing {overviewData.byBusiness[company.id].marketing}</Badge>
                          <Badge variant="outline">Utility {overviewData.byBusiness[company.id].utility}</Badge>
                          <Badge variant="outline">OTP {overviewData.byBusiness[company.id].otp}</Badge>
                          <Badge variant="outline">Chat {overviewData.byBusiness[company.id].chat}</Badge>
                          {overviewData.byBusiness[company.id].blocked > 0 && (
                            <Badge variant="destructive">Blocked by {overviewData.byBusiness[company.id].blocked} customer(s)</Badge>
                          )}
                          {overviewData.byBusiness[company.id].pendingTemplates > 0 && (
                            <Badge variant="secondary">{overviewData.byBusiness[company.id].pendingTemplates} template(s) to review</Badge>
                          )}
                        </div>
                      )}
                      {company.status === "approved" && (
                        <CompanyMessagingHealth
                          companyId={company.id}
                          health={overviewData?.health?.[company.id]}
                          tiers={overviewData?.tiers ?? [250, 2000, 10000, 100000, 1_000_000_000]}
                        />
                      )}
                    </div>
                    
                    <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                      {company.status === "approved" && (company.verifiedAt ? (
                        <ConfirmAction
                          title={`Remove the blue tick from ${company.name}?`}
                          description="Customers will no longer see the verified tick on this business's messages. The business can apply again."
                          confirmLabel="Remove tick"
                          onConfirm={() => verifyMutation.mutate({ companyId: company.id, verified: false })}
                          testId={`confirm-remove-tick-${company.id}`}
                        >
                          <Button size="sm" variant="outline" disabled={verifyMutation.isPending} data-testid={`button-verify-${company.id}`}>
                            <BadgeCheck className="w-4 h-4 mr-1" />
                            Remove tick
                          </Button>
                        </ConfirmAction>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => verifyMutation.mutate({ companyId: company.id, verified: true })}
                          disabled={verifyMutation.isPending}
                          data-testid={`button-verify-${company.id}`}
                        >
                          <BadgeCheck className="w-4 h-4 mr-1" />
                          Verify
                        </Button>
                      ))}
                      {company.status === "pending" && (
                        <>
                          {rejectingId === company.id ? (
                            <div className="flex items-center gap-2">
                              <Input
                                placeholder="Rejection reason"
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                className="w-40"
                                data-testid={`input-reject-reason-${company.id}`}
                              />
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => rejectMutation.mutate({ companyId: company.id, reason: rejectReason })}
                                disabled={!rejectReason || rejectMutation.isPending}
                              >
                                Confirm
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setRejectingId(null)}>
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <>
                              <Button
                                size="sm"
                                onClick={() => approveMutation.mutate(company.id)}
                                disabled={approveMutation.isPending}
                                data-testid={`button-approve-${company.id}`}
                              >
                                <Check className="w-4 h-4 mr-1" />
                                Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setRejectingId(company.id)}
                                data-testid={`button-reject-${company.id}`}
                              >
                                <X className="w-4 h-4 mr-1" />
                                Reject
                              </Button>
                            </>
                          )}
                        </>
                      )}
                      
                      {company.status === "approved" && (
                        <>
                          {adjustingId === company.id ? (
                            <div className="flex items-center gap-2">
                              <Input
                                type="number"
                                placeholder="+/- wallet INR"
                                value={walletAmountRupees}
                                onChange={(e) => setWalletAmountRupees(e.target.value)}
                                className="w-24"
                              />
                              {parseFloat(walletAmountRupees) > 0 && (
                                <Input
                                  placeholder="Payment ref (UTR / invoice)"
                                  value={walletPaymentRef}
                                  onChange={(e) => setWalletPaymentRef(e.target.value)}
                                  className="w-48"
                                  data-testid="input-wallet-payment-ref"
                                />
                              )}
                              <Button
                                size="sm"
                                onClick={() => adjustWalletMutation.mutate({
                                  companyId: company.id,
                                  amount: parseFloat(walletAmountRupees),
                                  reason: "Admin wallet adjustment",
                                  paymentReference: walletPaymentRef.trim(),
                                })}
                                disabled={!walletAmountRupees
                                  || (parseFloat(walletAmountRupees) > 0 && walletPaymentRef.trim().length < 4)
                                  || adjustWalletMutation.isPending}
                              >
                                Save
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setAdjustingId(null)}>
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setAdjustingId(company.id)}
                            >
                              <CreditCard className="w-4 h-4 mr-1" />
                              Adjust Wallet
                            </Button>
                          )}

                          {suspendingId === company.id ? (
                            <div className="flex items-center gap-2">
                              <Input
                                placeholder="Suspension reason"
                                value={suspendReason}
                                onChange={(e) => setSuspendReason(e.target.value)}
                                className="w-40"
                                data-testid={`input-suspend-reason-${company.id}`}
                              />
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => suspendMutation.mutate({ companyId: company.id, reason: suspendReason })}
                                disabled={!suspendReason || suspendMutation.isPending}
                              >
                                Confirm
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setSuspendingId(null)}>
                                Cancel
                              </Button>
                            </div>
                          ) : deactivatingId === company.id ? (
                            <div className="flex items-center gap-2">
                              <Input
                                placeholder="Deactivation reason"
                                value={deactivateReason}
                                onChange={(e) => setDeactivateReason(e.target.value)}
                                className="w-40"
                                data-testid={`input-deactivate-reason-${company.id}`}
                              />
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => deactivateMutation.mutate({ companyId: company.id, reason: deactivateReason })}
                                disabled={!deactivateReason || deactivateMutation.isPending}
                              >
                                Confirm
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setDeactivatingId(null)}>
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="ghost" aria-label={`More actions for ${company.name}`} data-testid={`button-more-${company.id}`}>
                                  <MoreHorizontal className="w-4 h-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuLabel className="text-xs text-muted-foreground">Restrict this company</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => { setDeactivatingId(null); setSuspendingId(company.id); }} data-testid={`button-suspend-${company.id}`}>
                                  Suspend…
                                </DropdownMenuItem>
                                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setSuspendingId(null); setDeactivatingId(company.id); }} data-testid={`button-deactivate-${company.id}`}>
                                  Deactivate…
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </>
                      )}

                      {company.status === "suspended" && (
                        <Button
                          size="sm"
                          onClick={() => reactivateMutation.mutate(company.id)}
                          disabled={reactivateMutation.isPending}
                          data-testid={`button-reactivate-${company.id}`}
                        >
                          <Check className="w-4 h-4 mr-1" />
                          Reactivate
                        </Button>
                      )}
                      <CompanyHistoryButton orgId={company.id} name={company.name} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground">
              <Building2 className="w-12 h-12 mx-auto mb-3 opacity-50" />
              <p>No companies found</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Review queues and price settings come after the list the page is named for. */}
      <VerificationRequestsCard />
      <TemplateReviewsCard />
      <MessagePricesCard />
    </div>
  );
}

/** A readable line for an audit entry; grants of minutes say who got what. */
/** What businesses pay per delivered message, by category (paise) -- WhatsApp Business Platform's model. */
type PriceDraft = { marketingPaise: string; utilityPaise: string; otpPaise: string; servicePaise: string; freeServicePerMonth: string; freeEntryHours: string; tiers: Array<{ fromMessages: string; discountPercent: string }> };
function MessagePricesCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data } = useQuery<{
    prices: { marketingPaise: number; utilityPaise: number; otpPaise: number; servicePaise: number; freeServicePerMonth: number; freeEntryHours: number; volumeTiers: Array<{ fromMessages: number; discountPercent: number }>; updatedAt: string | null };
    whatsappIndia?: { marketingPaise: number; utilityPaise: number; authenticationPaise: number; freeServicePerMonth: number; checkedOn: string };
  }>({
    queryKey: ["/api/admin/messaging-prices"],
    queryFn: async () => {
      const res = await fetch("/api/admin/messaging-prices", { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Failed to load prices");
      return res.json();
    },
  });
  const [draft, setDraft] = useState<PriceDraft | null>(null);
  const prices = data?.prices;
  const values: PriceDraft | null = draft ?? (prices
    ? {
        marketingPaise: String(prices.marketingPaise), utilityPaise: String(prices.utilityPaise), otpPaise: String(prices.otpPaise),
        servicePaise: String(prices.servicePaise ?? 0), freeServicePerMonth: String(prices.freeServicePerMonth ?? 1000), freeEntryHours: String(prices.freeEntryHours ?? 72),
        tiers: (prices.volumeTiers ?? []).map((t) => ({ fromMessages: String(t.fromMessages), discountPercent: String(t.discountPercent) })),
      }
    : null);
  const save = useMutation({
    mutationFn: async () => {
      const body = {
        marketingPaise: Number(values!.marketingPaise), utilityPaise: Number(values!.utilityPaise), otpPaise: Number(values!.otpPaise),
        servicePaise: Number(values!.servicePaise), freeServicePerMonth: Number(values!.freeServicePerMonth), freeEntryHours: Number(values!.freeEntryHours),
        volumeTiers: values!.tiers.filter((t) => t.fromMessages && t.discountPercent).map((t) => ({ fromMessages: Number(t.fromMessages), discountPercent: Number(t.discountPercent) })),
      };
      const res = await fetch("/api/admin/messaging-prices", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not save prices");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Message prices saved", description: "New messages are charged at these prices." });
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/messaging-prices"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/messaging-overview"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  if (!values) return null;
  const wa = data?.whatsappIndia;
  const field = (key: "marketingPaise" | "utilityPaise" | "otpPaise" | "servicePaise", label: string, hint: string, waPaise?: number) => (
    <div className="space-y-1">
      <Label htmlFor={`price-${key}`}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={`price-${key}`} type="number" min={0} max={10000} className="w-28" value={values[key]}
          onChange={(e) => setDraft({ ...values, [key]: e.target.value })} data-testid={`input-price-${key}`} />
        <span className="text-sm text-muted-foreground">paise · {rupees(Number(values[key]) || 0)}</span>
      </div>
      <p className="text-xs text-muted-foreground">{hint}{waPaise !== undefined && <> · WhatsApp India: ₹{(waPaise / 100).toFixed(2)}</>}</p>
    </div>
  );
  const num = (key: "freeServicePerMonth" | "freeEntryHours", label: string, hint: string, max: number) => (
    <div className="space-y-1">
      <Label htmlFor={`price-${key}`}>{label}</Label>
      <Input id={`price-${key}`} type="number" min={0} max={max} className="w-28" value={values[key]}
        onChange={(e) => setDraft({ ...values, [key]: e.target.value })} data-testid={`input-price-${key}`} />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
  const setTier = (i: number, k: "fromMessages" | "discountPercent", v: string) =>
    setDraft({ ...values, tiers: values.tiers.map((t, j) => (j === i ? { ...t, [k]: v } : t)) });
  return (
    <Card data-testid="card-message-prices">
      <CardHeader>
        <CardTitle className="text-base">Business message prices</CardTitle>
        <CardDescription>
          Same model as the WhatsApp Business Platform: a price per message by category, replies free up to a monthly allowance,
          everything free for a while after a customer starts a chat from an ad, cheaper updates and codes at volume, and
          undelivered messages refunded automatically. Customers who are not on NeuraTalk are never charged.
          {prices?.updatedAt && <> Last changed {new Date(prices.updatedAt).toLocaleString()}.</>}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {field("marketingPaise", "Offers & promotions", "Marketing", wa?.marketingPaise)}
          {field("utilityPaise", "Order & account updates", "Utility", wa?.utilityPaise)}
          {field("otpPaise", "Verification codes", "Authentication (OTP)", wa?.authenticationPaise)}
          {field("servicePaise", "Replies (after free ones)", "Service · 0 = replies always free")}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {num("freeServicePerMonth", "Free replies per business each month", `WhatsApp gives ${(wa?.freeServicePerMonth ?? 1000).toLocaleString("en-IN")} per number`, 1_000_000)}
          {num("freeEntryHours", "Free hours after an ad chat", "All messages to a customer who tapped the business's ad are free for this long (WhatsApp: 72 hours). 0 = off.", 168)}
        </div>
        <div className="space-y-2" data-testid="volume-tiers">
          <Label>Monthly volume discounts (updates and codes)</Label>
          <p className="text-xs text-muted-foreground">From this many messages in a month, the business pays this much less for the rest of the month, like WhatsApp's volume tiers.</p>
          {values.tiers.map((t, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span>From</span>
              <Input type="number" min={1} className="w-32" value={t.fromMessages} onChange={(e) => setTier(i, "fromMessages", e.target.value)} aria-label="From messages" />
              <span>messages:</span>
              <Input type="number" min={1} max={90} className="w-20" value={t.discountPercent} onChange={(e) => setTier(i, "discountPercent", e.target.value)} aria-label="Discount percent" />
              <span>% off</span>
              <Button size="sm" variant="ghost" onClick={() => setDraft({ ...values, tiers: values.tiers.filter((_, j) => j !== i) })}>Remove</Button>
            </div>
          ))}
          {values.tiers.length < 6 && (
            <Button size="sm" variant="outline" onClick={() => setDraft({ ...values, tiers: [...values.tiers, { fromMessages: "", discountPercent: "" }] })} data-testid="button-add-tier">
              Add a discount step
            </Button>
          )}
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending || draft === null} data-testid="button-save-prices">
          {save.isPending ? "Saving…" : "Save prices"}
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * Super admin view of one business's messaging account health, with the
 * daily limit that can be set (and locked) by hand.
 */
function CompanyMessagingHealth({ companyId, health, tiers }: { companyId: number; health?: AccountHealth; tiers: number[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const setLimit = useMutation({
    mutationFn: async (input: { tier: number; pinned: boolean }) => {
      const res = await fetch(`/api/admin/companies/${companyId}/messaging-limit`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify(input),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not change the limit");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Messaging limit updated" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/messaging-overview"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const quality = health ? QUALITY_LABEL[health.quality] : null;
  const current = health?.tier ?? tiers[0];
  return (
    <div className="flex flex-wrap items-center gap-2 mt-2 text-xs" data-testid={`messaging-health-${companyId}`}>
      <span className="text-muted-foreground">Messaging:</span>
      {quality ? (
        <span className={`rounded-full px-2 py-0.5 font-semibold ${quality.className}`}>Quality {quality.text}</span>
      ) : (
        <span className="text-muted-foreground">no campaigns yet</span>
      )}
      {health && health.negativeRatePercent > 0 && (
        <span className="text-muted-foreground">{health.negativeRatePercent}% blocked/opted out/reported this week</span>
      )}
      <span className="text-muted-foreground">Daily limit</span>
      <Select
        value={String(current)}
        onValueChange={(v) => setLimit.mutate({ tier: Number(v), pinned: true })}
        disabled={setLimit.isPending}
      >
        <SelectTrigger className="h-7 w-[150px] text-xs" aria-label="Daily messaging limit" data-testid={`select-messaging-limit-${companyId}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {tiers.map((t) => <SelectItem key={t} value={String(t)}>{t >= 1_000_000_000 ? "Unlimited" : `${t.toLocaleString("en-IN")} / day`}</SelectItem>)}
        </SelectContent>
      </Select>
      {health?.pinned ? (
        <Button size="sm" variant="ghost" className="h-9 text-sm" disabled={setLimit.isPending}
          onClick={() => setLimit.mutate({ tier: current, pinned: false })}>
          Locked · let it grow automatically
        </Button>
      ) : (
        <span className="text-muted-foreground">grows automatically</span>
      )}
      {health?.restriction ? (
        <Badge variant="destructive">Campaigns paused</Badge>
      ) : health && health.effectiveLimit < health.tier && (
        <Badge variant="destructive">Lowered to {health.effectiveLimit.toLocaleString("en-IN")} for low quality</Badge>
      )}
      <CompanyPolicyActions companyId={companyId} restricted={Boolean(health?.restriction)} notices={health?.notices ?? []} />
      <CompanyTemplateLimit companyId={companyId} />
      <CompanyTemplateQuality companyId={companyId} />
    </div>
  );
}

type LadderAction = "warning" | "restricted" | "locked" | "disabled" | "lifted";
const LADDER_TITLE: Record<LadderAction, string> = {
  warning: "Warn the business",
  restricted: "Pause campaigns",
  locked: "Lock the account",
  disabled: "Disable the account",
  lifted: "Back to normal",
};
const LADDER_HELP: Record<LadderAction, string> = {
  warning: "The business sees this warning in Account health and gets a notification. It counts as a strike for a year.",
  restricted: "No campaigns, broadcasts or templates. Replies to customers who write first, order updates and codes still go. A timed pause ends by itself.",
  locked: "Nothing can be sent: no replies, templates, groups, calls or codes, until you lift it.",
  disabled: "Like a lock, but permanent unless the business's review request is approved.",
  lifted: "Ends the pause, lock or disable now. Strikes stay on record (approve a review request to remove one).",
};

/**
 * WhatsApp-style enforcement ladder: warning → pause 1 / 3 / 7 / 30 days → lock → disable,
 * with the suggested next step from the business's active strikes.
 */
/** Templates a business may keep: 250, 6,000 with the blue tick, or a number set here. */
function CompanyTemplateLimit({ companyId }: { companyId: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const key = ["/api/admin/companies", companyId, "template-limit"];
  const q = useQuery<{ limit: { used: number; max: number; custom: boolean; standard: number; verified: boolean } }>({
    queryKey: key,
    queryFn: async () => {
      const res = await fetch(`/api/admin/companies/${companyId}/template-limit`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Could not load");
      return res.json();
    },
  });
  const save = useMutation({
    mutationFn: async (limit: number | null) => {
      const res = await fetch(`/api/admin/companies/${companyId}/template-limit`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify({ limit }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not save");
      return json;
    },
    onSuccess: () => { toast({ title: "Template limit saved" }); setValue(""); queryClient.invalidateQueries({ queryKey: key }); },
    onError: (e: Error) => toast({ title: "Couldn't save", description: e.message, variant: "destructive" }),
  });
  const l = q.data?.limit;
  if (!l) return null;
  const n = Number(value);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid={`template-limit-${companyId}`}>
      <span className="text-muted-foreground">Templates: <strong className="text-foreground">{l.used.toLocaleString("en-IN")} of {l.max.toLocaleString("en-IN")}</strong>
        {l.custom ? ` (custom; standard ${l.standard.toLocaleString("en-IN")})` : l.verified ? " (verified)" : ""}</span>
      <Input className="h-7 w-24 text-xs" inputMode="numeric" placeholder="New limit" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))}
        aria-label="New template limit" data-testid={`input-template-limit-${companyId}`} />
      <Button size="sm" variant="outline" className="h-9 text-sm" disabled={save.isPending || !value || !Number.isSafeInteger(n) || n < 1} onClick={() => save.mutate(n)} data-testid={`button-template-limit-${companyId}`}>Set</Button>
      {l.custom && <Button size="sm" variant="ghost" className="h-9 text-sm" disabled={save.isPending} onClick={() => save.mutate(null)} data-testid={`button-template-limit-reset-${companyId}`}>Use standard</Button>}
    </div>
  );
}

/** Templates NeuraTalk paused or turned off for poor quality; super admin can turn one back on. */
function CompanyTemplateQuality({ companyId }: { companyId: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const key = ["/api/admin/companies", companyId, "template-quality"];
  const q = useQuery<{ templates: Array<{ templateId: number; name: string | null; status: "active" | "paused" | "disabled"; quality: string; pausedUntil: string | null; pauseCount: number }> }>({
    queryKey: key,
    queryFn: async () => {
      const res = await fetch(`/api/admin/companies/${companyId}/template-quality`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Could not load");
      return res.json();
    },
  });
  const reenable = useMutation({
    mutationFn: async (templateId: number) => {
      const res = await fetch(`/api/admin/templates/${templateId}/reenable`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` }, body: "{}" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not turn it on");
      return json;
    },
    onSuccess: () => { toast({ title: "Template turned back on", description: "Its quality rating starts fresh. The business was told." }); queryClient.invalidateQueries({ queryKey: key }); },
    onError: (e: Error) => toast({ title: "Couldn't turn it on", description: e.message, variant: "destructive" }),
  });
  const stopped = (q.data?.templates ?? []).filter((t) => t.status !== "active");
  if (stopped.length === 0) return null;
  return (
    <div className="space-y-1 text-xs" data-testid={`template-quality-admin-${companyId}`}>
      <p className="text-muted-foreground">Templates stopped for low quality:</p>
      {stopped.map((t) => (
        <div key={t.templateId} className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{t.name ?? `Template #${t.templateId}`}</span>
          <Badge variant={t.status === "disabled" ? "destructive" : "outline"}>{t.status === "disabled" ? "Turned off" : `Paused${t.pausedUntil ? ` until ${new Date(t.pausedUntil).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}` : ""}`}</Badge>
          <span className="text-muted-foreground">paused {t.pauseCount}×</span>
          <Button size="sm" variant="outline" className="h-9 text-sm" disabled={reenable.isPending}
            onClick={() => { if (confirm(`Turn "${t.name ?? t.templateId}" back on? Do this only after checking the business fixed the problem.`)) reenable.mutate(t.templateId); }}
            data-testid={`button-reenable-${t.templateId}`}>Turn back on</Button>
        </div>
      ))}
    </div>
  );
}

function CompanyPolicyActions({ companyId, restricted, notices }: { companyId: number; restricted: boolean; notices: PolicyNotice[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<null | LadderAction>(null);
  const [reason, setReason] = useState("");
  const [days, setDays] = useState<string>("1");
  const ladder = useQuery<{ strikes: number; suggested: { action: LadderAction; days: number | null; label: string }; enforcement: { level: string } }>({
    queryKey: ["/api/admin/companies", companyId, "policy-actions"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/companies/${companyId}/policy-actions`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Could not load");
      return res.json();
    },
  });
  const act = useMutation({
    mutationFn: async (input: { action: LadderAction; reason: string; days?: number }) => {
      const res = await fetch(`/api/admin/companies/${companyId}/policy-actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify(input),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not save");
      return json;
    },
    onSuccess: (_d, input) => {
      toast({ title: NOTICE_LABEL[input.action], description: "The business has been told." });
      setOpen(null);
      setReason("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/messaging-overview"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies", companyId, "policy-actions"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const openStep = (action: LadderAction, d?: number | null) => { setOpen(action); if (d) setDays(String(d)); };
  const suggested = ladder.data?.suggested;
  const level = ladder.data?.enforcement?.level ?? (restricted ? "restricted" : "none");
  return (
    <>
      {suggested && (
        <Button size="sm" variant="secondary" className="h-9 text-sm" onClick={() => openStep(suggested.action, suggested.days)} data-testid={`button-ladder-next-${companyId}`}
          title={`${ladder.data!.strikes} active strike(s) in the last year`}>
          Next step: {suggested.label}
        </Button>
      )}
      <Button size="sm" variant="outline" className="h-9 text-sm" onClick={() => openStep("warning")} data-testid={`button-warn-${companyId}`}>Warn</Button>
      <Button size="sm" variant="outline" className="h-9 text-sm text-destructive" onClick={() => openStep("restricted")} data-testid={`button-restrict-${companyId}`}>Pause campaigns</Button>
      <Button size="sm" variant="outline" className="h-9 text-sm text-destructive" onClick={() => openStep("locked")} data-testid={`button-lock-${companyId}`}>Lock</Button>
      <Button size="sm" variant="outline" className="h-9 text-sm text-destructive" onClick={() => openStep("disabled")} data-testid={`button-disable-${companyId}`}>Disable</Button>
      {level !== "none" && (
        <Button size="sm" variant="outline" className="h-9 text-sm" onClick={() => openStep("lifted")} data-testid={`button-lift-${companyId}`}>Back to normal</Button>
      )}
      {notices.length > 0 && (
        <span className="text-muted-foreground" title={notices.map((n) => `${new Date(n.createdAt).toLocaleDateString()} ${NOTICE_LABEL[n.action]}${n.overturnedAt ? " (overturned)" : ""}: ${n.reason}`).join("\n")}>
          Last action: {NOTICE_LABEL[notices[0].action]} · {new Date(notices[0].createdAt).toLocaleDateString()}
          {typeof ladder.data?.strikes === "number" && ` · ${ladder.data.strikes} strike${ladder.data.strikes === 1 ? "" : "s"}`}
        </span>
      )}
      <Dialog open={open !== null} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{open ? LADDER_TITLE[open] : ""}</DialogTitle>
            <DialogDescription>{open ? LADDER_HELP[open] : ""}</DialogDescription>
          </DialogHeader>
          {open === "restricted" && (
            <div className="space-y-1">
              <Label>How long</Label>
              <Select value={days} onValueChange={setDays}>
                <SelectTrigger aria-label="How long" data-testid={`select-restrict-days-${companyId}`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["1", "3", "7", "30"].map((d) => <SelectItem key={d} value={d}>{d} day{d === "1" ? "" : "s"} (ends by itself)</SelectItem>)}
                  <SelectItem value="0">Until I lift it</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <Label htmlFor={`policy-reason-${companyId}`}>Reason the business will see</Label>
          <Textarea id={`policy-reason-${companyId}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
            placeholder="e.g. Several customers reported unwanted promotional messages." data-testid={`input-policy-reason-${companyId}`} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(null)}>Cancel</Button>
            <Button
              onClick={() => open && act.mutate({ action: open, reason, ...(open === "restricted" && days !== "0" ? { days: Number(days) } : {}) })}
              disabled={act.isPending || reason.trim().length < 5}
              variant={open === "warning" || open === "lifted" ? "default" : "destructive"}
              data-testid={`button-policy-confirm-${companyId}`}>
              {act.isPending ? "Saving…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function describeAuditLog(log: any): string {
  const value = log.newValue?.value;
  if (log.metadata?.key === "user_minutes_granted" && value) {
    return `Added ${value.minutesGranted} minutes to user #${value.targetUserId}${value.reason ? ` — ${value.reason}` : ""}`;
  }
  if (log.metadata?.key === "active_call_lock_cleared" && value) {
    return `Cleared stuck call for user #${value.targetUserId}`;
  }
  return String(log.action || "").replace(/_/g, " ").toUpperCase();
}

/** Everything about one user that support needs, in one place. */
function UserDetailDialog({ userId, onClose, onGrant }: { userId: number | null; onClose: () => void; onGrant: (user: any) => void }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["/api/admin/users", userId, "overview"],
    enabled: userId != null,
    queryFn: async () => {
      const res = await fetch(`/api/admin/users/${userId}/overview`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Could not load user");
      return (await res.json()).data;
    },
  });
  const u = data?.user;
  const active = (data?.subscriptions ?? []).find((s: any) => s.status === "active");
  const fact = (label: string, value: ReactNode) => (
    <div><p className="text-xs text-muted-foreground">{label}</p><p className="text-sm font-medium break-words">{value}</p></div>
  );

  return (
    <Dialog open={userId != null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{u?.displayName || u?.phone || u?.email || `User #${userId}`}</DialogTitle>
          <DialogDescription>User #{userId}{u?.role ? ` · ${u.role}` : ""}</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : isError || !u ? (
          <p className="text-sm text-destructive py-6">Could not load this user.</p>
        ) : (
          <div className="space-y-6" data-testid="user-detail">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {fact("Phone", u.phone || "—")}
              {fact("Email", u.email || "—")}
              {fact("Language", languageName(u.preferredLanguage))}
              {fact("Translation", u.translationEnabled === false ? "Off" : "On")}
              {fact("Joined", u.createdAt ? new Date(u.createdAt).toLocaleDateString() : "—")}
              {fact("Last login", u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : "Never")}
              {fact("Account", u.isActive === false ? "Disabled" : "Active")}
              {fact("Minutes left", active ? `${active.minutesRemaining ?? 0}` : "No active plan")}
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-semibold text-sm">Plans</h4>
                <Button size="sm" variant="outline" onClick={() => onGrant(u)}><Plus className="w-4 h-4 mr-1" />Add minutes</Button>
              </div>
              {(data.subscriptions ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">No plan yet.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-1.5 pr-2 font-medium">Plan</th><th className="py-1.5 pr-2 font-medium">Status</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Left</th><th className="py-1.5 pr-2 font-medium text-right">Used</th>
                    <th className="py-1.5 font-medium text-right">Valid until</th>
                  </tr></thead>
                  <tbody>{data.subscriptions.map((s: any) => (
                    <tr key={s.id} className="border-b last:border-0">
                      <td className="py-1.5 pr-2">{s.planName || "—"}</td>
                      <td className="py-1.5 pr-2 capitalize">{s.status}</td>
                      <td className="py-1.5 pr-2 text-right">{s.minutesRemaining ?? 0} min</td>
                      <td className="py-1.5 pr-2 text-right">{s.minutesUsed ?? 0} min</td>
                      <td className="py-1.5 text-right">{s.endDate ? new Date(s.endDate).toLocaleDateString() : "—"}</td>
                    </tr>
                  ))}</tbody>
                </table>
              )}
            </div>

            <div>
              <h4 className="font-semibold text-sm mb-2">Minutes added by admins</h4>
              {(data.grants ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">None.</p>
              ) : (
                <ul className="text-sm space-y-1">{data.grants.map((g: any, i: number) => (
                  <li key={i}>+{g.minutes} min · {g.reason || "no reason"} · {g.admin_email || g.admin_phone || `admin #${g.admin_id}`} · {new Date(g.created_at).toLocaleString()}</li>
                ))}</ul>
              )}
            </div>

            <div>
              <h4 className="font-semibold text-sm mb-2">Recent calls</h4>
              {(data.calls ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">No calls yet.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-1.5 pr-2 font-medium">When</th><th className="py-1.5 pr-2 font-medium">With</th>
                    <th className="py-1.5 pr-2 font-medium">Languages</th><th className="py-1.5 pr-2 font-medium text-right">Duration</th>
                    <th className="py-1.5 font-medium text-right">Translated</th>
                  </tr></thead>
                  <tbody>{data.calls.map((c: any) => {
                    const outgoing = c.callerId === u.id;
                    const other = c.joinMethod === "conference" ? "Group call" : outgoing ? (c.receiverName || c.receiverPhone) : (c.callerName || c.callerPhone);
                    return (
                      <tr key={c.callId} className="border-b last:border-0">
                        <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(c.createdAt).toLocaleString()}</td>
                        <td className="py-1.5 pr-2">{outgoing ? "→ " : "← "}{other || "—"}</td>
                        <td className="py-1.5 pr-2 whitespace-nowrap">{languageName(c.callerLanguage)} → {languageName(c.receiverLanguage)}</td>
                        <td className="py-1.5 pr-2 text-right">{c.durationSeconds > 0 ? formatDuration(c.durationSeconds) : "Missed"}</td>
                        <td className="py-1.5 text-right">{c.translationSeconds > 0 ? formatDuration(c.translationSeconds) : "—"}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function UsersSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [editingUser, setEditingUser] = useState<any>(null);
  const [deletingUser, setDeletingUser] = useState<any>(null);
  const [grantingUser, setGrantingUser] = useState<any>(null);
  const [viewingUserId, setViewingUserId] = useState<number | null>(null);
  const [grant, setGrant] = useState({ minutes: "100", reason: "", paymentReference: "" });
  const [newUser, setNewUser] = useState({ email: "", phone: "", role: "consumer", username: "" });

  const { data: usersData, isLoading } = useQuery({
    queryKey: ["/api/admin/users", search, roleFilter],
    queryFn: async () => {
      const token = getAuthToken();
      const params = new URLSearchParams();
      if (search) params.append("search", search);
      if (roleFilter !== "all") params.append("role", roleFilter);
      const res = await fetch(`/api/admin/users?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { data: [], pagination: { total: 0 } };
      return res.json();
    },
    refetchInterval: 30_000,
  });

  const createUserMutation = useMutation({
    mutationFn: async (userData: typeof newUser) => {
      const token = getAuthToken();
      const cleanedData: Record<string, any> = { role: userData.role };
      if (userData.email?.trim()) cleanedData.email = userData.email.trim();
      if (userData.phone?.trim()) cleanedData.phone = userData.phone.trim();
      if (userData.username?.trim()) cleanedData.username = userData.username.trim();
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(cleanedData),
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Failed to create user");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setShowCreateUser(false);
      setNewUser({ email: "", phone: "", role: "consumer", username: "" });
      toast({ title: "User Created" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const updateUserMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: any }) => {
      const token = getAuthToken();
      const cleanedData: Record<string, any> = {};
      if (data.email?.trim()) cleanedData.email = data.email.trim();
      if (data.phone?.trim()) cleanedData.phone = data.phone.trim();
      if (data.username?.trim()) cleanedData.username = data.username.trim();
      if (data.role) cleanedData.role = data.role;
      const res = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(cleanedData),
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Failed to update user");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setEditingUser(null);
      toast({ title: "User Updated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/users/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Failed to delete user");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setDeletingUser(null);
      toast({ title: "User Deleted" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const grantMinutesMutation = useMutation({
    mutationFn: async ({ id, minutes, reason, paymentReference }: { id: number; minutes: number; reason: string; paymentReference: string }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/users/${id}/minutes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ minutes, reason, paymentReference }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || "Failed to grant minutes");
      return body;
    },
    onSuccess: (body: any) => {
      setGrantingUser(null);
      setGrant({ minutes: "100", reason: "", paymentReference: "" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Minutes added", description: `Now ${body.data?.minutesRemaining ?? "?"} minutes left` });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const grantMinutes = Number(grant.minutes);
  const grantValid = Number.isInteger(grantMinutes) && grantMinutes >= 1 && grantMinutes <= 10000 && grant.reason.trim().length >= 3 && grant.paymentReference.trim().length >= 4;

  const users = usersData?.data || [];
  const total = usersData?.pagination?.total || 0;

  const roleColors: Record<string, string> = {
    super_admin: "destructive",
    company_admin: "default",
    company_manager: "default",
    senior_agent: "default",
    investor: "secondary",
    agent: "outline",
    consumer: "secondary",
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row gap-4 justify-between">
        <div className="flex gap-2 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Search users..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-10"
              data-testid="input-search-users"
            />
          </div>
          <Select value={roleFilter} onValueChange={setRoleFilter}>
            <SelectTrigger className="w-40" data-testid="select-role-filter">
              <SelectValue placeholder="All roles" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Roles</SelectItem>
              <SelectItem value="super_admin">Super Admin</SelectItem>
              <SelectItem value="company_admin">Company Admin</SelectItem>
              <SelectItem value="company_manager">Company Manager</SelectItem>
              <SelectItem value="senior_agent">Senior Agent</SelectItem>
              <SelectItem value="agent">Agent</SelectItem>
              <SelectItem value="investor">Investor</SelectItem>
              <SelectItem value="consumer">Consumer</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Dialog open={showCreateUser} onOpenChange={setShowCreateUser}>
          <DialogTrigger asChild>
            <Button data-testid="button-create-user">
              <Plus className="w-4 h-4 mr-2" />
              Add User
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Create New User</DialogTitle>
              <DialogDescription>Add a new user to the platform</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="adm-email-1">Email</Label>
                <Input id="adm-email-1"
                  type="email"
                  value={newUser.email}
                  onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                  placeholder="user@example.com"
                  data-testid="input-new-email"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="adm-phone-2">Phone</Label>
                <Input id="adm-phone-2"
                  value={newUser.phone}
                  onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })}
                  placeholder="+91XXXXXXXXXX"
                  data-testid="input-new-phone"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="adm-username-3">Username</Label>
                <Input id="adm-username-3"
                  value={newUser.username}
                  onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                  placeholder="username"
                  data-testid="input-new-username"
                />
              </div>
              <div className="space-y-2">
                <Label>Role</Label>
                <Select value={newUser.role} onValueChange={(v) => setNewUser({ ...newUser, role: v })}>
                  <SelectTrigger data-testid="select-new-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="consumer">Consumer</SelectItem>
                    <SelectItem value="agent">Agent</SelectItem>
                    <SelectItem value="senior_agent">Senior Agent</SelectItem>
                    <SelectItem value="company_manager">Company Manager</SelectItem>
                    <SelectItem value="company_admin">Company Admin</SelectItem>
                    <SelectItem value="investor">Investor</SelectItem>
                    <SelectItem value="super_admin">Super Admin</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowCreateUser(false)}>Cancel</Button>
              <Button 
                onClick={() => createUserMutation.mutate(newUser)}
                disabled={(!newUser.email && !newUser.phone) || createUserMutation.isPending}
                data-testid="button-confirm-create"
              >
                {createUserMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
                Create User
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle>Platform Users</CardTitle>
            <CardDescription>{total} total users</CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] })}>
            <RefreshCw className="w-4 h-4 mr-2" />
            Refresh
          </Button>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          ) : users.length > 0 ? (
            <div className="space-y-2">
              {users.map((user: any) => (
                <div key={user.id} className="flex flex-col gap-3 p-4 rounded-lg border hover:bg-accent/5 md:flex-row md:items-center md:justify-between md:gap-4">
                  <button
                    type="button"
                    className="flex items-center gap-4 min-w-0 w-full text-left md:flex-1"
                    onClick={() => setViewingUserId(user.id)}
                    data-testid={`button-view-user-${user.id}`}
                  >
                    <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
                      <Users className="w-5 h-5 text-primary" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium truncate">
                        {user.displayName || user.email || user.phone || `User #${user.id}`}
                        {user.isActive === false && <span className="ml-2 text-xs text-destructive">(disabled)</span>}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        <span>{user.phone || user.email || "—"}</span>
                        <span>ID {user.id}</span>
                        <span>{languageName(user.preferredLanguage)}</span>
                        <span>{user.minutesRemaining != null ? `${user.minutesRemaining} min left` : "No plan"}{user.planName ? ` · ${user.planName}` : ""}</span>
                        <span>{user.callCount ?? 0} calls</span>
                        <span>Last login {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleDateString() : "never"}</span>
                      </div>
                    </div>
                  </button>
                  <div className="flex flex-wrap items-center justify-between gap-3 pl-14 md:pl-0 md:justify-end">
                    <Badge variant={roleColors[user.role] as any || "secondary"} className="whitespace-nowrap">
                      {user.role.replace(/_/g, " ")}
                    </Badge>
                    <div className="flex flex-wrap gap-1 justify-end">
                      <UserHistoryButton userId={user.id} name={user.displayName || user.phone || `User #${user.id}`} />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setGrantingUser(user)}
                        data-testid={`button-minutes-${user.id}`}
                      >
                        <Plus className="w-4 h-4 mr-1" />
                        Minutes
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Edit user"
                        onClick={() => setEditingUser(user)}
                        data-testid={`button-edit-${user.id}`}
                      >
                        <Edit className="w-4 h-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Delete user"
                        onClick={() => setDeletingUser(user)}
                        disabled={user.role === "super_admin"}
                        data-testid={`button-delete-${user.id}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground">
              <Users className="w-12 h-12 mx-auto mb-3 opacity-50" />
              <p>No users found</p>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!editingUser} onOpenChange={() => setEditingUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit User</DialogTitle>
            <DialogDescription>Update user details and role</DialogDescription>
          </DialogHeader>
          {editingUser && (
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="adm-email-4">Email</Label>
                <Input id="adm-email-4"
                  type="email"
                  value={editingUser.email || ""}
                  onChange={(e) => setEditingUser({ ...editingUser, email: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="adm-phone-5">Phone</Label>
                <Input id="adm-phone-5"
                  value={editingUser.phone || ""}
                  onChange={(e) => setEditingUser({ ...editingUser, phone: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="adm-username-6">Username</Label>
                <Input id="adm-username-6"
                  value={editingUser.username || ""}
                  onChange={(e) => setEditingUser({ ...editingUser, username: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label>Role</Label>
                <Select value={editingUser.role} onValueChange={(v) => setEditingUser({ ...editingUser, role: v })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="consumer">Consumer</SelectItem>
                    <SelectItem value="agent">Agent</SelectItem>
                    <SelectItem value="senior_agent">Senior Agent</SelectItem>
                    <SelectItem value="company_manager">Company Manager</SelectItem>
                    <SelectItem value="company_admin">Company Admin</SelectItem>
                    <SelectItem value="investor">Investor</SelectItem>
                    <SelectItem value="super_admin">Super Admin</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingUser(null)}>Cancel</Button>
            <Button 
              onClick={() => updateUserMutation.mutate({ 
                id: editingUser.id, 
                data: { 
                  email: editingUser.email, 
                  phone: editingUser.phone, 
                  username: editingUser.username, 
                  role: editingUser.role 
                } 
              })}
              disabled={updateUserMutation.isPending}
            >
              {updateUserMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <UserDetailDialog userId={viewingUserId} onClose={() => setViewingUserId(null)} onGrant={(u) => { setViewingUserId(null); setGrantingUser(u); }} />

      <Dialog open={!!grantingUser} onOpenChange={() => setGrantingUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add call minutes</DialogTitle>
            <DialogDescription>
              For {grantingUser?.email || grantingUser?.phone || `User #${grantingUser?.id}`}. Recorded in the audit log with your reason.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="adm-minutes-7">Minutes</Label>
              <Input id="adm-minutes-7"
                type="number"
                min={1}
                max={10000}
                value={grant.minutes}
                onChange={(e) => setGrant({ ...grant, minutes: e.target.value })}
                data-testid="input-grant-minutes"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="adm-reason-8">Reason</Label>
              <Input id="adm-reason-8"
                value={grant.reason}
                onChange={(e) => setGrant({ ...grant, reason: e.target.value })}
                placeholder="e.g. refund for calls without translation"
                data-testid="input-grant-reason"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="adm-payment-or-refund-reference-9">Payment or refund reference</Label>
              <Input id="adm-payment-or-refund-reference-9"
                value={grant.paymentReference}
                onChange={(e) => setGrant({ ...grant, paymentReference: e.target.value })}
                placeholder="UTR / invoice no., or the call ID for a refund"
                data-testid="input-grant-payment-ref"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGrantingUser(null)}>Cancel</Button>
            <Button
              onClick={() => grantMinutesMutation.mutate({ id: grantingUser.id, minutes: grantMinutes, reason: grant.reason.trim(), paymentReference: grant.paymentReference.trim() })}
              disabled={!grantValid || grantMinutesMutation.isPending}
              data-testid="button-confirm-grant"
            >
              {grantMinutesMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Add minutes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deletingUser} onOpenChange={() => setDeletingUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete User</DialogTitle>
            <DialogDescription>Erases this person's name, phone, email, voice, devices and sign-ins, the same as "Delete my account". Messages other people already received stay with them. This cannot be undone.</DialogDescription>
          </DialogHeader>
          {deletingUser && (
            <div className="py-4">
              <div className="p-4 rounded-lg bg-destructive/10 border border-destructive/20">
                <p className="font-medium">{deletingUser.email || deletingUser.phone}</p>
                <p className="text-sm text-muted-foreground">Role: {deletingUser.role}</p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeletingUser(null)}>Cancel</Button>
            <Button 
              variant="destructive"
              onClick={() => deleteUserMutation.mutate(deletingUser.id)}
              disabled={deleteUserMutation.isPending}
            >
              {deleteUserMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Delete User
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// The server treats these fields as optional but refuses empty ones: a blank Plan Code,
// or nulls that come back from a saved plan (description, effectiveFrom...). Leave them out.
function planBody(plan: any) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(plan ?? {})) {
    if (value === null || value === undefined) continue;
    if (key === "planCode") {
      const code = String(value).trim();
      if (code) out.planCode = code;
      continue;
    }
    out[key] = value;
  }
  return out;
}

// Say what the server refused instead of a bare "failed".
async function planError(res: Response, fallback: string): Promise<Error> {
  const body = await res.json().catch(() => null);
  const first = Array.isArray(body?.errors) ? body.errors[0] : null;
  const field = first?.path?.join?.(".");
  const detail = first?.message ? `${field ? field + ": " : ""}${first.message}` : "";
  return new Error([body?.message || fallback, detail].filter(Boolean).join(" — "));
}

const EMPTY_PLAN = {
  name: "",
  planCode: "",
  description: "",
  planType: "b2c" as "b2b" | "b2c",
  billingModel: "prepaid" as "prepaid" | "postpaid" | "hybrid",
  duration: "monthly",
  durationDays: 30,
  includedMinutes: 100,
  priceInPaise: 9900,
  gstPercentage: 18,
  perSecondBilling: true,
  rates: {
    voicePerMinutePaise: 120,
    videoPerMinutePaise: 180,
    translationPerMinutePaise: 60,
    recordingPerMinutePaise: 30,
  },
  freeUnits: {
    minutes: 100,
    credits: 0,
  },
  limits: {
    maxConcurrentCalls: 5,
    dailyUsageLimit: 0,
  },
  featuresEnabled: ["voice", "video", "translation", "recording"],
  isDefault: false,
  isEnabled: true,
  isFeatured: false,
};

function BillingSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showGlobalDefaults, setShowGlobalDefaults] = useState(false);
  const [editingPlan, setEditingPlan] = useState<any>(null);
  const [viewingPlan, setViewingPlan] = useState<any>(null);
  const [deletingPlan, setDeletingPlan] = useState<any>(null);
  const [editingCompany, setEditingCompany] = useState<any>(null);
  const [adjustingCompany, setAdjustingCompany] = useState<any>(null);
  const [formData, setFormData] = useState({ ...EMPTY_PLAN });
  const [globalDefaults, setGlobalDefaults] = useState({
    billingType: "prepaid",
    perSecondBilling: true,
    rates: {
      voicePerMinutePaise: 120,
      videoPerMinutePaise: 180,
      translationPerMinutePaise: 60,
      recordingPerMinutePaise: 30,
    },
    freeUnits: {
      minutes: 0,
      credits: 0,
    },
    limits: {
      maxConcurrentCalls: 0,
      dailyUsageLimit: 0,
    },
    featuresEnabled: ["voice", "video", "translation", "recording"],
  });
  const [companyForm, setCompanyForm] = useState({
    assignedPlanId: "",
    billingType: "prepaid",
    creditLimitPaise: 0,
    maxConcurrentCalls: 0,
    dailyUsageLimitSeconds: 0,
  });
  const [adjustmentForm, setAdjustmentForm] = useState({
    amountPaise: 100000,
    type: "wallet_credit",
    description: "",
    paymentReference: "",
  });

  const { data: plans, isLoading } = useQuery({
    queryKey: ["/api/admin/billing/plans"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/plans", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return [];
      return (await res.json()).data || [];
    },
  });

  const { data: billingOverview } = useQuery({
    queryKey: ["/api/admin/billing/overview"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/overview", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return (await res.json()).data;
    },
  });

  const { data: companyBillingData } = useQuery({
    queryKey: ["/api/admin/billing/companies"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/companies", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return [];
      return (await res.json()).data || [];
    },
  });

  useQuery({
    queryKey: ["/api/admin/billing/default-pricing"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/default-pricing", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()).data;
      if (data) {
        setGlobalDefaults((prev) => ({
          ...prev,
          ...data,
          rates: { ...prev.rates, ...(data.rates || {}) },
          freeUnits: { ...prev.freeUnits, ...(data.freeUnits || {}) },
          limits: { ...prev.limits, ...(data.limits || {}) },
          featuresEnabled: Array.isArray(data.featuresEnabled) ? data.featuresEnabled : prev.featuresEnabled,
        }));
      }
      return data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (plan: typeof formData) => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(planBody(plan)),
      });
      if (!res.ok) throw await planError(res, "Failed to create plan");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/plans"] });
      setShowCreate(false);
      setFormData({ ...EMPTY_PLAN });
      toast({ title: "✅ Plan created successfully" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: any }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/billing/plans/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(planBody(data)),
      });
      if (!res.ok) throw await planError(res, "Failed to update plan");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/plans"] });
      setEditingPlan(null);
      toast({ title: "✅ Plan updated successfully" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/billing/plans/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw await planError(res, "Failed to delete plan");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/plans"] });
      setDeletingPlan(null);
      toast({ title: "Plan turned off" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const updateDefaultsMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/default-pricing", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(globalDefaults),
      });
      if (!res.ok) throw new Error("Failed to save global defaults");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/default-pricing"] });
      setShowGlobalDefaults(false);
      toast({ title: "Billing defaults updated" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const updateCompanyMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/billing/companies/${editingCompany.id}/account`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          assignedPlanId: companyForm.assignedPlanId ? parseInt(companyForm.assignedPlanId) : null,
          billingType: companyForm.billingType,
          creditLimitPaise: companyForm.creditLimitPaise,
          maxConcurrentCalls: companyForm.maxConcurrentCalls,
          dailyUsageLimitSeconds: companyForm.dailyUsageLimitSeconds,
        }),
      });
      if (!res.ok) throw new Error("Failed to update company billing account");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/companies"] });
      setEditingCompany(null);
      toast({ title: "Company billing updated" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const adjustmentMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/billing/companies/${adjustingCompany.id}/adjustments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(adjustmentForm),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || "Failed to adjust company balance");
      return body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/companies"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/overview"] });
      setAdjustingCompany(null);
      toast({ title: "Company balance adjusted" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const blockMutation = useMutation({
    mutationFn: async ({ company, blocked }: { company: any; blocked: boolean }) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/billing/companies/${company.id}/block`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          blocked,
          reason: blocked ? "Blocked by super admin from billing panel" : undefined,
        }),
      });
      if (!res.ok) throw new Error("Failed to update company block status");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/companies"] });
      toast({ title: "Company billing status updated" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Rendered by calling the function (not as <PlanForm />): a component defined
  // inside this one would be a new type on every render, so React would remount
  // the inputs and the cursor would leave the field after each typed letter.
  const renderPlanForm = ({ onSubmit, isPending }: { onSubmit: () => void; isPending: boolean }) => (
    <div className="space-y-4 py-2">
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2 grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="adm-plan-name-10">Plan Name *</Label>
            <Input id="adm-plan-name-10" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} placeholder="e.g., Monthly Pro" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="adm-plan-code-11">Plan Code</Label>
            <Input id="adm-plan-code-11" value={formData.planCode} onChange={(e) => setFormData({ ...formData, planCode: e.target.value })} placeholder="e.g., b2b_premium_2026" />
          </div>
        </div>
        <div className="col-span-2 space-y-2">
          <Label htmlFor="adm-description-12">Description</Label>
          <Textarea id="adm-description-12" value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} rows={2} />
        </div>
        <div className="space-y-2">
          <Label>Type</Label>
          <Select value={formData.planType} onValueChange={(v) => setFormData({ ...formData, planType: v as "b2b" | "b2c" })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="b2c">Consumer (B2C)</SelectItem>
              <SelectItem value="b2b">Business (B2B)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Billing Type</Label>
          <Select value={formData.billingModel} onValueChange={(v) => setFormData({ ...formData, billingModel: v as "prepaid" | "postpaid" | "hybrid" })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="prepaid">Prepaid</SelectItem>
              <SelectItem value="postpaid">Postpaid</SelectItem>
              <SelectItem value="hybrid">Hybrid</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Duration</Label>
          <Select value={formData.duration} onValueChange={(v) => setFormData({ ...formData, duration: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
              <SelectItem value="quarterly">Quarterly</SelectItem>
              <SelectItem value="yearly">Yearly</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-price-13">Price (₹)</Label>
          <Input id="adm-price-13" type="number" value={formData.priceInPaise / 100} onChange={(e) => setFormData({ ...formData, priceInPaise: Math.round(parseFloat(e.target.value || "0") * 100) })} placeholder="0 for free" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-included-minutes-14">Included Minutes</Label>
          <Input id="adm-included-minutes-14" type="number" value={formData.includedMinutes} onChange={(e) => setFormData({ ...formData, includedMinutes: parseInt(e.target.value || "0") })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-duration-days-15">Duration (days)</Label>
          <Input id="adm-duration-days-15" type="number" value={formData.durationDays} onChange={(e) => setFormData({ ...formData, durationDays: parseInt(e.target.value || "0") })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-gst-16">GST %</Label>
          <Input id="adm-gst-16" type="number" value={formData.gstPercentage} onChange={(e) => setFormData({ ...formData, gstPercentage: parseInt(e.target.value || "0") })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-voice-min-paise-17">Voice / min (paise)</Label>
          <Input id="adm-voice-min-paise-17"
            type="number"
            value={formData.rates.voicePerMinutePaise}
            onChange={(e) => setFormData({ ...formData, rates: { ...formData.rates, voicePerMinutePaise: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-video-min-paise-18">Video / min (paise)</Label>
          <Input id="adm-video-min-paise-18"
            type="number"
            value={formData.rates.videoPerMinutePaise}
            onChange={(e) => setFormData({ ...formData, rates: { ...formData.rates, videoPerMinutePaise: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-translation-min-paise-19">Translation / min (paise)</Label>
          <Input id="adm-translation-min-paise-19"
            type="number"
            value={formData.rates.translationPerMinutePaise}
            onChange={(e) => setFormData({ ...formData, rates: { ...formData.rates, translationPerMinutePaise: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-recording-min-paise-20">Recording / min (paise)</Label>
          <Input id="adm-recording-min-paise-20"
            type="number"
            value={formData.rates.recordingPerMinutePaise}
            onChange={(e) => setFormData({ ...formData, rates: { ...formData.rates, recordingPerMinutePaise: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-free-minutes-21">Free Minutes</Label>
          <Input id="adm-free-minutes-21"
            type="number"
            value={formData.freeUnits.minutes}
            onChange={(e) => setFormData({ ...formData, freeUnits: { ...formData.freeUnits, minutes: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-free-credits-22">Free Credits</Label>
          <Input id="adm-free-credits-22"
            type="number"
            value={formData.freeUnits.credits}
            onChange={(e) => setFormData({ ...formData, freeUnits: { ...formData.freeUnits, credits: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-max-concurrent-calls-23">Max Concurrent Calls</Label>
          <Input id="adm-max-concurrent-calls-23"
            type="number"
            value={formData.limits.maxConcurrentCalls}
            onChange={(e) => setFormData({ ...formData, limits: { ...formData.limits, maxConcurrentCalls: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adm-daily-usage-limit-sec-24">Daily Usage Limit (sec)</Label>
          <Input id="adm-daily-usage-limit-sec-24"
            type="number"
            value={formData.limits.dailyUsageLimit}
            onChange={(e) => setFormData({ ...formData, limits: { ...formData.limits, dailyUsageLimit: parseInt(e.target.value || "0") } })}
          />
        </div>
        <div className="col-span-2 space-y-2">
          <Label htmlFor="adm-enabled-features-25">Enabled Features</Label>
          <Input id="adm-enabled-features-25"
            value={formData.featuresEnabled.join(", ")}
            onChange={(e) => setFormData({ ...formData, featuresEnabled: e.target.value.split(",").map((item) => item.trim()).filter(Boolean) })}
            placeholder="voice, video, translation, recording"
          />
        </div>
        <div className="flex items-center gap-3 pt-2">
          <Switch checked={formData.perSecondBilling} onCheckedChange={(v) => setFormData({ ...formData, perSecondBilling: v })} />
          <Label>Per-second billing</Label>
        </div>
        <div className="flex items-center gap-3 pt-2">
          <Switch checked={formData.isDefault} onCheckedChange={(v) => setFormData({ ...formData, isDefault: v })} />
          <Label>Global default plan</Label>
        </div>
        <div className="flex items-center gap-3 pt-2">
          <Switch checked={formData.isEnabled} onCheckedChange={(v) => setFormData({ ...formData, isEnabled: v })} />
          <Label>Active</Label>
        </div>
        <div className="flex items-center gap-3 pt-2">
          <Switch checked={formData.isFeatured} onCheckedChange={(v) => setFormData({ ...formData, isFeatured: v })} />
          <Label>Featured (Recommended)</Label>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => { setShowCreate(false); setEditingPlan(null); }}>Cancel</Button>
        <Button onClick={onSubmit} disabled={!formData.name || isPending}>
          {isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
          Save Plan
        </Button>
      </DialogFooter>
    </div>
  );

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin" /></div>;

  const b2cPlans = Array.isArray(plans) ? plans.filter((p: any) => p.planType === "b2c") : [];
  const b2bPlans = Array.isArray(plans) ? plans.filter((p: any) => p.planType === "b2b") : [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Revenue Model</h2>
          <p className="text-sm text-muted-foreground">Strict per-second tenant billing with prepaid, postpaid, and hybrid controls</p>
          <p className="text-sm text-muted-foreground">Manage B2B & B2C plans — new users get 5 free AI translation minutes; plain calls and chats are free</p>
        </div>
        <div className="flex gap-2">
          <Dialog open={showGlobalDefaults} onOpenChange={setShowGlobalDefaults}>
            <DialogTrigger asChild>
              <Button variant="outline">
                <Cog className="w-4 h-4 mr-2" />
                Global Defaults
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-xl">
              <DialogHeader>
                <DialogTitle>Global Billing Defaults</DialogTitle>
                <DialogDescription>Fallback defaults used when a plan does not define a stricter override.</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-4 py-2">
                <div className="space-y-2">
                  <Label>Billing Type</Label>
                  <Select value={globalDefaults.billingType} onValueChange={(v) => setGlobalDefaults((prev) => ({ ...prev, billingType: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="prepaid">Prepaid</SelectItem>
                      <SelectItem value="postpaid">Postpaid</SelectItem>
                      <SelectItem value="hybrid">Hybrid</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-3 pt-8">
                  <Switch checked={globalDefaults.perSecondBilling} onCheckedChange={(v) => setGlobalDefaults((prev) => ({ ...prev, perSecondBilling: v }))} />
                  <Label>Per-second billing</Label>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="adm-voice-min-paise-26">Voice / min (paise)</Label>
                  <Input id="adm-voice-min-paise-26" type="number" value={globalDefaults.rates.voicePerMinutePaise} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, rates: { ...prev.rates, voicePerMinutePaise: parseInt(e.target.value || "0") } }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="adm-video-min-paise-27">Video / min (paise)</Label>
                  <Input id="adm-video-min-paise-27" type="number" value={globalDefaults.rates.videoPerMinutePaise} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, rates: { ...prev.rates, videoPerMinutePaise: parseInt(e.target.value || "0") } }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="adm-translation-min-paise-28">Translation / min (paise)</Label>
                  <Input id="adm-translation-min-paise-28" type="number" value={globalDefaults.rates.translationPerMinutePaise} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, rates: { ...prev.rates, translationPerMinutePaise: parseInt(e.target.value || "0") } }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="adm-recording-min-paise-29">Recording / min (paise)</Label>
                  <Input id="adm-recording-min-paise-29" type="number" value={globalDefaults.rates.recordingPerMinutePaise} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, rates: { ...prev.rates, recordingPerMinutePaise: parseInt(e.target.value || "0") } }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="adm-max-concurrent-calls-30">Max Concurrent Calls</Label>
                  <Input id="adm-max-concurrent-calls-30" type="number" value={globalDefaults.limits.maxConcurrentCalls} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, limits: { ...prev.limits, maxConcurrentCalls: parseInt(e.target.value || "0") } }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="adm-daily-usage-limit-sec-31">Daily Usage Limit (sec)</Label>
                  <Input id="adm-daily-usage-limit-sec-31" type="number" value={globalDefaults.limits.dailyUsageLimit} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, limits: { ...prev.limits, dailyUsageLimit: parseInt(e.target.value || "0") } }))} />
                </div>
                <div className="col-span-2 space-y-2">
                  <Label htmlFor="adm-enabled-features-32">Enabled Features</Label>
                  <Input id="adm-enabled-features-32" value={globalDefaults.featuresEnabled.join(", ")} onChange={(e) => setGlobalDefaults((prev) => ({ ...prev, featuresEnabled: e.target.value.split(",").map((item) => item.trim()).filter(Boolean) }))} />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setShowGlobalDefaults(false)}>Cancel</Button>
                <Button onClick={() => updateDefaultsMutation.mutate()} disabled={updateDefaultsMutation.isPending}>
                  {updateDefaultsMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
                  Save Defaults
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Dialog open={showCreate} onOpenChange={(o) => { setShowCreate(o); if (!o) setFormData({ ...EMPTY_PLAN }); }}>
          <DialogTrigger asChild>
            <Button data-testid="button-create-plan"><Plus className="w-4 h-4 mr-2" />New Plan</Button>
          </DialogTrigger>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Create Revenue Plan</DialogTitle></DialogHeader>
            {renderPlanForm({ onSubmit: () => createMutation.mutate(formData), isPending: createMutation.isPending })}
          </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Revenue Model Summary */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card className="glass-card border-primary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">Free Trial</p>
            <p className="text-2xl font-bold text-primary">5 min</p>
            <p className="text-xs text-muted-foreground">AI translation, every new user</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-secondary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">B2C Plans</p>
            <p className="text-2xl font-bold text-secondary">{b2cPlans.length}</p>
            <p className="text-xs text-muted-foreground">Consumer plans</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-primary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">B2B Plans</p>
            <p className="text-2xl font-bold text-primary">{b2bPlans.length}</p>
            <p className="text-xs text-muted-foreground">Business plans</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-secondary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">Active Calls</p>
            <p className="text-2xl font-bold text-secondary">{billingOverview?.activeCalls || 0}</p>
            <p className="text-xs text-muted-foreground">Currently billing</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-primary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">Revenue</p>
            <p className="text-2xl font-bold text-primary">₹{((billingOverview?.totalRevenuePaise || 0) / 100).toLocaleString()}</p>
            <p className="text-xs text-muted-foreground">Strict billed usage</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Building2 className="w-4 h-4" />Tenant Billing Accounts</CardTitle>
          <CardDescription>Assign plans, control wallets, set credit limits, and block companies without touching code.</CardDescription>
        </CardHeader>
        <CardContent>
          {Array.isArray(companyBillingData) && companyBillingData.length > 0 ? (
            <div className="space-y-3">
              {companyBillingData.map((company: any) => (
                <div key={company.id} className="rounded-lg border p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <p className="font-semibold">{company.name}</p>
                      <p className="text-xs text-muted-foreground">{company.email || "No billing email"} • {company.assignedPlan?.name || "No plan assigned"}</p>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
                      <div>
                        <p className="text-xs text-muted-foreground">Wallet</p>
                        <p className="font-medium">₹{((company.account?.walletBalancePaise || 0) / 100).toLocaleString()}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Locked</p>
                        <p className="font-medium">₹{((company.account?.lockedBalancePaise || 0) / 100).toLocaleString()}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Outstanding</p>
                        <p className="font-medium">₹{((company.account?.outstandingPostpaidPaise || 0) / 100).toLocaleString()}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Calls</p>
                        <p className="font-medium">{company.activeCallCount || 0}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Mode</p>
                        <p className="font-medium capitalize">{company.account?.billingType || "prepaid"}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => {
                        setEditingCompany(company);
                        setCompanyForm({
                          assignedPlanId: company.account?.assignedPlanId ? String(company.account.assignedPlanId) : "",
                          billingType: company.account?.billingType || "prepaid",
                          creditLimitPaise: company.account?.creditLimitPaise || 0,
                          maxConcurrentCalls: company.account?.maxConcurrentCalls || 0,
                          dailyUsageLimitSeconds: company.account?.dailyUsageLimitSeconds || 0,
                        });
                      }}>Configure</Button>
                      <Button variant="outline" size="sm" onClick={() => {
                        setAdjustingCompany(company);
                        setAdjustmentForm({ amountPaise: 100000, type: "wallet_credit", description: `Manual wallet credit for ${company.name}`, paymentReference: "" });
                      }}>Adjust</Button>
                      {company.account?.isBlocked ? (
                        <Button size="sm" variant="secondary" onClick={() => blockMutation.mutate({ company, blocked: false })} disabled={blockMutation.isPending}>
                          Unblock
                        </Button>
                      ) : (
                        <ConfirmAction
                          title={`Block billing for ${company.name}?`}
                          description="The company can't start paid calls or send paid messages until you unblock it. Its data stays."
                          confirmLabel="Block"
                          onConfirm={() => blockMutation.mutate({ company, blocked: true })}
                          testId={`confirm-block-${company.id}`}
                        >
                          <Button size="sm" variant="destructive" disabled={blockMutation.isPending}>Block</Button>
                        </ConfirmAction>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No tenant billing accounts found yet.</p>
          )}
        </CardContent>
      </Card>

      {/* B2C Plans */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Users className="w-4 h-4" />Consumer Plans (B2C)</CardTitle>
          <CardDescription>Individual users — 5 free AI translation minutes on signup</CardDescription>
        </CardHeader>
        <CardContent>
          {b2cPlans.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {b2cPlans.map((plan: any) => (
                <PlanCard key={plan.id} plan={plan}
                  onEdit={() => { setFormData({ ...EMPTY_PLAN, ...plan, planCode: plan.planCode || "", rates: { ...EMPTY_PLAN.rates, ...(plan.rates || {}) }, freeUnits: { ...EMPTY_PLAN.freeUnits, ...(plan.freeUnits || {}) }, limits: { ...EMPTY_PLAN.limits, ...(plan.limits || {}) }, featuresEnabled: Array.isArray(plan.featuresEnabled) ? plan.featuresEnabled : EMPTY_PLAN.featuresEnabled }); setEditingPlan(plan); }}
                  onView={() => setViewingPlan(plan)}
                  onToggle={() => (plan.isEnabled ? setDeletingPlan(plan) : updateMutation.mutate({ id: plan.id, data: { isEnabled: true } }))}
                />
              ))}
            </div>
          ) : <p className="text-center py-6 text-muted-foreground">No B2C plans — create one above</p>}
        </CardContent>
      </Card>

      {/* B2B Plans */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Building2 className="w-4 h-4" />Business Plans (B2B)</CardTitle>
          <CardDescription>Companies & enterprises — per organization billing</CardDescription>
        </CardHeader>
        <CardContent>
          {b2bPlans.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {b2bPlans.map((plan: any) => (
                <PlanCard key={plan.id} plan={plan}
                  onEdit={() => { setFormData({ ...EMPTY_PLAN, ...plan, planCode: plan.planCode || "", rates: { ...EMPTY_PLAN.rates, ...(plan.rates || {}) }, freeUnits: { ...EMPTY_PLAN.freeUnits, ...(plan.freeUnits || {}) }, limits: { ...EMPTY_PLAN.limits, ...(plan.limits || {}) }, featuresEnabled: Array.isArray(plan.featuresEnabled) ? plan.featuresEnabled : EMPTY_PLAN.featuresEnabled }); setEditingPlan(plan); }}
                  onView={() => setViewingPlan(plan)}
                  onToggle={() => (plan.isEnabled ? setDeletingPlan(plan) : updateMutation.mutate({ id: plan.id, data: { isEnabled: true } }))}
                />
              ))}
            </div>
          ) : <p className="text-center py-6 text-muted-foreground">No B2B plans — create one above</p>}
        </CardContent>
      </Card>

      {/* Edit Dialog */}
      <Dialog open={!!editingPlan} onOpenChange={(o) => !o && setEditingPlan(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit Plan — {editingPlan?.name}</DialogTitle></DialogHeader>
          {renderPlanForm({ onSubmit: () => updateMutation.mutate({ id: editingPlan.id, data: formData }), isPending: updateMutation.isPending })}
        </DialogContent>
      </Dialog>

      {/* View Dialog */}
      <Dialog open={!!viewingPlan} onOpenChange={(o) => !o && setViewingPlan(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Plan Details — {viewingPlan?.name}</DialogTitle></DialogHeader>
          {viewingPlan && (
            <div className="space-y-3 py-2">
              <div className="grid grid-cols-2 gap-3 text-sm">
                {[
                  ["Type", viewingPlan.planType?.toUpperCase()],
                  ["Billing", viewingPlan.billingModel?.toUpperCase()],
                  ["Duration", `${viewingPlan.durationDays} days`],
                  ["Price", viewingPlan.priceInPaise === 0 ? "Free" : `₹${(viewingPlan.priceInPaise / 100).toFixed(0)}`],
                  ["Minutes", `${viewingPlan.includedMinutes} min`],
                  ["Voice Rate", `${viewingPlan.rates?.voicePerMinutePaise || 0} paise/min`],
                  ["Video Rate", `${viewingPlan.rates?.videoPerMinutePaise || 0} paise/min`],
                  ["Translation", `${viewingPlan.rates?.translationPerMinutePaise || 0} paise/min`],
                  ["GST", `${viewingPlan.gstPercentage}%`],
                  ["Status", viewingPlan.isEnabled ? "Active" : "Disabled"],
                  ["Featured", viewingPlan.isFeatured ? "Yes" : "No"],
                  ["Plan ID", `#${viewingPlan.id}`],
                ].map(([label, value]) => (
                  <div key={label} className="p-3 rounded-lg bg-muted/30">
                    <p className="text-xs text-muted-foreground">{label}</p>
                    <p className="font-medium mt-0.5">{value}</p>
                  </div>
                ))}
              </div>
              {viewingPlan.description && (
                <div className="p-3 rounded-lg bg-muted/30">
                  <p className="text-xs text-muted-foreground">Description</p>
                  <p className="text-sm mt-0.5">{viewingPlan.description}</p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <Dialog open={!!deletingPlan} onOpenChange={(o) => !o && setDeletingPlan(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400"><AlertTriangle className="w-5 h-5" />Turn off plan</DialogTitle>
            <DialogDescription>Turn off <strong>{deletingPlan?.name}</strong>? Nobody can buy it any more. People who already have it keep it. Nothing is erased, and you can turn it back on from this page.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeletingPlan(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => deleteMutation.mutate(deletingPlan.id)} disabled={deleteMutation.isPending}>
              {deleteMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Turn off
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingCompany} onOpenChange={(o) => !o && setEditingCompany(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Configure Tenant Billing</DialogTitle>
            <DialogDescription>{editingCompany?.name}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-2">
            <div className="col-span-2 space-y-2">
              <Label>Assigned Plan</Label>
              <Select value={companyForm.assignedPlanId} onValueChange={(value) => setCompanyForm((prev) => ({ ...prev, assignedPlanId: value }))}>
                <SelectTrigger><SelectValue placeholder="Select plan" /></SelectTrigger>
                <SelectContent>
                  {Array.isArray(plans) && plans.map((plan: any) => (
                    <SelectItem key={plan.id} value={String(plan.id)}>{plan.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Billing Type</Label>
              <Select value={companyForm.billingType} onValueChange={(value) => setCompanyForm((prev) => ({ ...prev, billingType: value }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="prepaid">Prepaid</SelectItem>
                  <SelectItem value="postpaid">Postpaid</SelectItem>
                  <SelectItem value="hybrid">Hybrid</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="adm-credit-limit-paise-33">Credit Limit (paise)</Label>
              <Input id="adm-credit-limit-paise-33" type="number" value={companyForm.creditLimitPaise} onChange={(e) => setCompanyForm((prev) => ({ ...prev, creditLimitPaise: parseInt(e.target.value || "0") }))} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="adm-max-concurrent-calls-34">Max Concurrent Calls</Label>
              <Input id="adm-max-concurrent-calls-34" type="number" value={companyForm.maxConcurrentCalls} onChange={(e) => setCompanyForm((prev) => ({ ...prev, maxConcurrentCalls: parseInt(e.target.value || "0") }))} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="adm-daily-usage-limit-sec-35">Daily Usage Limit (sec)</Label>
              <Input id="adm-daily-usage-limit-sec-35" type="number" value={companyForm.dailyUsageLimitSeconds} onChange={(e) => setCompanyForm((prev) => ({ ...prev, dailyUsageLimitSeconds: parseInt(e.target.value || "0") }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingCompany(null)}>Cancel</Button>
            <Button onClick={() => updateCompanyMutation.mutate()} disabled={updateCompanyMutation.isPending}>
              {updateCompanyMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Save Tenant
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!adjustingCompany} onOpenChange={(o) => !o && setAdjustingCompany(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Adjust Wallet Balance</DialogTitle>
            <DialogDescription>{adjustingCompany?.name}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Adjustment Type</Label>
              <Select value={adjustmentForm.type} onValueChange={(value) => setAdjustmentForm((prev) => ({ ...prev, type: value }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="wallet_credit">Wallet Credit</SelectItem>
                  <SelectItem value="wallet_debit">Wallet Debit</SelectItem>
                  <SelectItem value="credit_limit_settlement">Postpaid Settlement</SelectItem>
                  <SelectItem value="manual_adjustment">Manual Adjustment</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="adm-amount-paise-36">Amount (paise)</Label>
              <Input id="adm-amount-paise-36" type="number" value={adjustmentForm.amountPaise} onChange={(e) => setAdjustmentForm((prev) => ({ ...prev, amountPaise: parseInt(e.target.value || "0") }))} />
            </div>
            {adjustmentForm.type !== "wallet_debit" && adjustmentForm.amountPaise > 0 && (
              <div className="space-y-2">
                <Label htmlFor="adm-payment-reference-utr-invoice--37">Payment reference (UTR / invoice no.)</Label>
                <Input id="adm-payment-reference-utr-invoice--37" value={adjustmentForm.paymentReference} onChange={(e) => setAdjustmentForm((prev) => ({ ...prev, paymentReference: e.target.value }))} placeholder="Required: the money must be received first" data-testid="input-adjust-payment-ref" />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="adm-description-38">Description</Label>
              <Textarea id="adm-description-38" value={adjustmentForm.description} onChange={(e) => setAdjustmentForm((prev) => ({ ...prev, description: e.target.value }))} rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdjustingCompany(null)}>Cancel</Button>
            <Button onClick={() => adjustmentMutation.mutate()} disabled={adjustmentMutation.isPending}>
              {adjustmentMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Apply Adjustment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PlanCard({ plan, onEdit, onView, onToggle }: { plan: any; onEdit: () => void; onView: () => void; onToggle: () => void }) {
  const isFree = plan.priceInPaise === 0;
  return (
    <div className={`p-4 rounded-lg border bg-card relative ${plan.isFeatured ? "border-primary/50 ring-1 ring-primary/20" : ""}`}>
      {plan.isFeatured && <span className="absolute -top-2 left-3 text-xs bg-primary text-primary-foreground px-2 py-0.5 rounded-full">Recommended</span>}
      <div className="flex items-start justify-between mb-3">
        <div>
          <h3 className="font-semibold text-sm">{plan.name}</h3>
          <p className="text-xs text-muted-foreground capitalize">{plan.billingModel || "prepaid"}</p>
          <p className="text-xs text-muted-foreground capitalize">{plan.planType} · {plan.duration}</p>
        </div>
        <Badge variant={plan.isEnabled ? "default" : "secondary"} className="text-xs">
          {plan.isEnabled ? "Active" : "Off"}
        </Badge>
      </div>
      <div className="space-y-1.5 text-sm mb-4">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Price</span>
          <span className="font-semibold text-primary">{isFree ? "Free" : `₹${(plan.priceInPaise / 100).toFixed(0)}`}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">Minutes</span>
          <span className="font-medium">{plan.includedMinutes >= 99999 ? "Unlimited" : `${plan.includedMinutes} min`}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">Voice Rate</span>
          <span className="font-medium">{plan.rates?.voicePerMinutePaise || 0} paise/min</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">Validity</span>
          <span className="font-medium">{plan.durationDays} days</span>
        </div>
        {plan.gstPercentage > 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">GST</span>
            <span className="font-medium">{plan.gstPercentage}%</span>
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 pt-2 border-t">
        <Button size="sm" variant="ghost" className="flex-1 h-9 text-sm" onClick={onView} data-testid={`button-view-plan-${plan.id}`}><Eye className="w-4 h-4 mr-1" />View</Button>
        <Button size="sm" variant="ghost" className="flex-1 h-9 text-sm" onClick={onEdit} data-testid={`button-edit-plan-${plan.id}`}><Edit className="w-4 h-4 mr-1" />Edit</Button>
        <Button size="sm" variant="ghost" className="h-9 w-9 p-0" onClick={onToggle} aria-label={plan.isEnabled ? `Turn off ${plan.name}` : `Turn on ${plan.name}`} title={plan.isEnabled ? "Turn off" : "Turn on"} data-testid={`button-toggle-plan-${plan.id}`}>
          {plan.isEnabled ? <XCircle className="w-4 h-4 text-orange-600 dark:text-orange-400" /> : <CheckCircle className="w-4 h-4 text-green-600 dark:text-green-400" />}
        </Button>
      </div>
    </div>
  );
}

function AnalyticsSection() {
  const { toast } = useToast();
  const { data: analyticsData, isLoading } = useQuery({
    queryKey: ["/api/admin/analytics"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/analytics?days=30", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return res.json();
    },
  });

  const { data: languagesData } = useQuery({
    queryKey: ["/api/admin/languages"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/languages", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      return res.json();
    },
  });

  const data = analyticsData?.data;
  const languageCount = languagesData?.data?.length ?? languagesData?.length ?? null;
  // Brand palette (cyan/purple family) instead of Recharts' default demo colors
  const COLORS = ['#00F0FF', '#BF33FF', '#00B8D9', '#9B5DE5', '#4DD9E8'];

  const usersByRoleData = data?.usersByRole?.map((item: any) => ({
    name: item.role.replace('_', ' ').toUpperCase(),
    value: Number(item.count),
  })) || [];

  const dailyData = data?.dailySignups || [];

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-3xl font-bold text-primary">₹{(data?.totalRevenue || 0).toLocaleString()}</p>
            <p className="text-sm text-muted-foreground">Total Revenue</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-3xl font-bold text-green-500">{formatDuration(data?.avgCallDuration)}</p>
            <p className="text-sm text-muted-foreground">Avg answered call</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-3xl font-bold text-blue-500">{data?.successRate ?? 0}%</p>
            <p className="text-sm text-muted-foreground">Calls answered</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-3xl font-bold text-purple-500">{languageCount ?? '—'}</p>
            <p className="text-sm text-muted-foreground">Languages</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <TrendingUp className="w-4 h-4" />
              Daily Activity (Last 30 Days)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailyData}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis 
                    dataKey="date" 
                    tick={{ fontSize: 10 }} 
                    tickFormatter={(v) => v.slice(5)}
                    className="text-muted-foreground"
                  />
                  <YAxis tick={{ fontSize: 10 }} className="text-muted-foreground" />
                  <Tooltip 
                    contentStyle={{ 
                      backgroundColor: 'hsl(var(--card))', 
                      border: '1px solid hsl(var(--border))',
                      borderRadius: '8px'
                    }}
                  />
                  <Area 
                    type="monotone" 
                    dataKey="users" 
                    stroke="hsl(var(--primary))" 
                    fill="hsl(var(--primary))" 
                    fillOpacity={0.2}
                    name="New Users"
                  />
                  <Area 
                    type="monotone" 
                    dataKey="calls" 
                    stroke="hsl(142.1 76.2% 36.3%)" 
                    fill="hsl(142.1 76.2% 36.3%)" 
                    fillOpacity={0.2}
                    name="Calls"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Users className="w-4 h-4" />
              Users by Role
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={usersByRoleData}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={80}
                    paddingAngle={5}
                    dataKey="value"
                  >
                    {usersByRoleData.map((_: any, index: number) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle className="text-base">Export Reports</CardTitle>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => {
              const csvData = `Report,Date\nUser Activity,${new Date().toISOString()}\nUsers,${analyticsData?.data?.usersByRole?.map((r: any) => r.role + ':' + r.count).join(';') || 'N/A'}\n`;
              const blob = new Blob([csvData], { type: 'text/csv' });
              const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `neuratalk_report_${new Date().toISOString().split('T')[0]}.csv`; a.click();
              toast({ title: "Report exported", description: "CSV file downloaded" });
            }}>
              <Download className="w-4 h-4 mr-2" />
              Export CSV
            </Button>
            <Button variant="outline" size="sm" onClick={() => {
              window.print();
              toast({ title: "Print dialog opened", description: "Use Save as PDF to export" });
            }}>
              <FileText className="w-4 h-4 mr-2" />
              Export PDF
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground mb-3">The buttons above export everything currently loaded on this page as one file. Included:</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-lg border">
              <h4 className="font-medium">User Activity</h4>
              <p className="text-sm text-muted-foreground">Signups, logins, engagement metrics</p>
            </div>
            <div className="p-4 rounded-lg border">
              <h4 className="font-medium">Revenue</h4>
              <p className="text-sm text-muted-foreground">Subscriptions, payments, GST</p>
            </div>
            <div className="p-4 rounded-lg border">
              <h4 className="font-medium">Call Analytics</h4>
              <p className="text-sm text-muted-foreground">Duration, quality, languages</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}


/** Change a key's calls per minute, calls per day (empty = no cap) and IP allowlist. */
function AdminKeyLimits({ apiKey }: { apiKey: { id: number; rateLimitPerMinute?: number | null; dailyQuota?: number | null; allowedIps?: string[] | null } }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [perMinute, setPerMinute] = useState(String(apiKey.rateLimitPerMinute ?? 60));
  const [perDay, setPerDay] = useState(apiKey.dailyQuota ? String(apiKey.dailyQuota) : "");
  const [ips, setIps] = useState((apiKey.allowedIps ?? []).join(", "));
  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/admin/api-keys/${apiKey.id}/limits`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${getAuthToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          rateLimitPerMinute: Number(perMinute),
          dailyQuota: perDay.trim() ? Number(perDay) : null,
          allowedIps: ips.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Couldn't save");
      return data;
    },
    onSuccess: () => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/api-keys"] });
      toast({ title: "Key limits saved" });
    },
    onError: (e: Error) => toast({ title: "Couldn't save", description: e.message, variant: "destructive" }),
  });
  const allowed = apiKey.allowedIps ?? [];
  return (
    <div className="mt-3 text-xs text-muted-foreground" data-testid={`admin-key-limits-${apiKey.id}`}>
      <span>
        {apiKey.rateLimitPerMinute ?? 60} calls a minute · {apiKey.dailyQuota ? `${apiKey.dailyQuota.toLocaleString("en-IN")} calls a day` : "no daily call cap"} · {allowed.length ? `only from ${allowed.join(", ")}` : "any IP"}
      </span>
      {!open ? (
        <Button size="sm" variant="link" className="h-6 px-2 text-xs" onClick={() => setOpen(true)} data-testid={`button-edit-limits-${apiKey.id}`}>Change limits</Button>
      ) : (
        <div className="mt-2 grid gap-2 sm:grid-cols-[8rem_10rem_1fr_auto] items-end">
          <label className="space-y-1"><span>Calls a minute</span>
            <Input type="number" min={1} max={6000} value={perMinute} onChange={(e) => setPerMinute(e.target.value)} className="h-8" data-testid={`input-limit-minute-${apiKey.id}`} /></label>
          <label className="space-y-1"><span>Calls a day (empty = no cap)</span>
            <Input type="number" min={1} value={perDay} onChange={(e) => setPerDay(e.target.value)} className="h-8" data-testid={`input-limit-day-${apiKey.id}`} /></label>
          <label className="space-y-1"><span>Only these IPs / ranges (empty = any)</span>
            <Input value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.10, 203.0.113.0/24" className="h-8" data-testid={`input-limit-ips-${apiKey.id}`} /></label>
          <div className="flex gap-1">
            <Button size="sm" className="h-8" disabled={save.isPending} onClick={() => save.mutate()} data-testid={`button-save-limits-${apiKey.id}`}>Save</Button>
            <Button size="sm" variant="ghost" className="h-8" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function IntegrationsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showCreateKey, setShowCreateKey] = useState(false);
  const [createdKeyValue, setCreatedKeyValue] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<number | null>(null);
  const [confirmRotateId, setConfirmRotateId] = useState<number | null>(null);
  const [rotatedKey, setRotatedKey] = useState<string | null>(null);
  const [newKeyData, setNewKeyData] = useState({
    organizationId: "",
    name: "",
    dailyQuota: 1000,
    rateLimitPerMinute: 60,
    permissions: [
      "translate",
      "tts",
      "stt",
      "languages",
      "voice-chat",
      "calls:create",
      "calls:end",
      "calls:read",
      "usage:read",
      "billing:read",
      "ws:subscribe",
    ] as string[],
    expiresAt: "",
  });

  const { data: apiKeysData, isLoading: keysLoading } = useQuery({
    queryKey: ["/api/admin/api-keys"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/api-keys", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { keys: [] };
      return res.json();
    },
  });

  const { data: companiesData } = useQuery({
    queryKey: ["/api/admin/companies"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/companies", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { companies: [] };
      return res.json();
    },
  });

  const { data: integrationsData, isLoading: integrationsLoading, refetch } = useQuery({
    queryKey: ["/api/admin/integrations"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/integrations", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const createKeyMutation = useMutation({
    mutationFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          organizationId: parseInt(newKeyData.organizationId),
          name: newKeyData.name,
          dailyQuota: newKeyData.dailyQuota,
          rateLimitPerMinute: newKeyData.rateLimitPerMinute,
          permissions: newKeyData.permissions,
          expiresAt: newKeyData.expiresAt || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create API key");
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/api-keys"] });
      setCreatedKeyValue(data.key);
      toast({ title: "API Key Created", description: "Save the key now - it will not be shown again." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const activateMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/api-keys/${id}/activate`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to activate");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/api-keys"] });
      toast({ title: "API Key Activated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const suspendMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/api-keys/${id}/suspend`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason: "Suspended by admin" }),
      });
      if (!res.ok) throw new Error("Failed to suspend");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/api-keys"] });
      toast({ title: "API Key Suspended" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: number) => {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/api-keys/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to revoke");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/api-keys"] });
      setConfirmRevokeId(null);
      toast({ title: "API Key Revoked" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const rotateMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/admin/api-keys/${id}/rotate`, { method: "POST", headers: { Authorization: `Bearer ${getAuthToken()}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Failed to rotate");
      return data as { key: string };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/api-keys"] });
      setConfirmRotateId(null);
      setRotatedKey(data.key);
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const apiKeys = apiKeysData?.keys || [];
  const companies = companiesData?.companies || [];
  const integrations = integrationsData?.data || [];

  const iconMap: Record<string, React.ReactNode> = {
    sparkles: <Sparkles className="w-5 h-5" />,
    "credit-card": <CreditCard className="w-5 h-5" />,
    shield: <Shield className="w-5 h-5" />,
    radio: <Radio className="w-5 h-5" />,
    database: <Database className="w-5 h-5" />,
    phone: <Phone className="w-5 h-5" />,
    languages: <Languages className="w-5 h-5" />,
    "monitor-check": <MonitorCheck className="w-5 h-5" />,
    headphones: <Headphones className="w-5 h-5" />,
    video: <Video className="w-5 h-5" />,
  };

  const allPermissions = [
    "translate",
    "tts",
    "stt",
    "languages",
    "voice-chat",
    "calls:create",
    "calls:end",
    "calls:read",
    "usage:read",
    "billing:read",
    "ws:subscribe",
    "masking:manage",
    "recording:control",
  ];

  const togglePermission = (perm: string) => {
    setNewKeyData((prev) => ({
      ...prev,
      permissions: prev.permissions.includes(perm)
        ? prev.permissions.filter((p) => p !== perm)
        : [...prev.permissions, perm],
    }));
  };

  const resetCreateForm = () => {
    setNewKeyData({
      organizationId: "",
      name: "",
      dailyQuota: 1000,
      rateLimitPerMinute: 60,
      permissions: [
        "translate",
        "tts",
        "stt",
        "languages",
        "voice-chat",
        "calls:create",
        "calls:end",
        "calls:read",
        "usage:read",
        "billing:read",
        "ws:subscribe",
      ],
      expiresAt: "",
    });
    setCreatedKeyValue(null);
  };

  const statusBadge = (status: string) => {
    switch (status) {
      case "active":
        return <Badge className="bg-green-500/20 text-green-500 border-green-500/30"><CheckCircle className="w-3 h-3 mr-1" />Active</Badge>;
      case "pending":
        return <Badge variant="outline" className="text-amber-500 border-amber-500/30"><Clock className="w-3 h-3 mr-1" />Pending</Badge>;
      case "suspended":
        return <Badge variant="destructive"><XCircle className="w-3 h-3 mr-1" />Suspended</Badge>;
      case "revoked":
        return <Badge variant="secondary"><X className="w-3 h-3 mr-1" />Revoked</Badge>;
      default:
        return <Badge variant="secondary">{status}</Badge>;
    }
  };

  const formatRelativeDate = (dateStr: string | null) => {
    if (!dateStr) return "Never";
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "Never";
    return new Date(dateStr).toLocaleDateString();
  };

  const integrationBadge = (status: string) => {
    switch (status) {
      case "configured":
        return (
          <Badge className="bg-green-500/20 text-green-500 border-green-500/30">
            <CheckCircle className="w-3 h-3 mr-1" />
            Configured
          </Badge>
        );
      case "partial":
        return (
          <Badge variant="outline" className="text-amber-500 border-amber-500/30">
            <AlertTriangle className="w-3 h-3 mr-1" />
            Partial
          </Badge>
        );
      default:
        return (
          <Badge variant="outline" className="text-red-500 border-red-500/30">
            <XCircle className="w-3 h-3 mr-1" />
            Missing
          </Badge>
        );
    }
  };

  if (keysLoading || integrationsLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Key className="w-5 h-5" />
              Enterprise API Keys
            </h2>
            <p className="text-sm text-muted-foreground">Manage API keys for enterprise SDK integrations</p>
          </div>
          <Dialog open={showCreateKey} onOpenChange={(open) => { setShowCreateKey(open); if (!open) resetCreateForm(); }}>
            <DialogTrigger asChild>
              <Button data-testid="button-create-api-key">
                <Plus className="w-4 h-4 mr-2" />
                Create API Key
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{createdKeyValue ? "API Key Created" : "Create Enterprise API Key"}</DialogTitle>
                <DialogDescription>
                  {createdKeyValue
                    ? "Save this key now. It will not be shown again."
                    : "Generate a new API key for an organization."}
                </DialogDescription>
              </DialogHeader>
              {createdKeyValue ? (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label>API Key</Label>
                    <div className="flex gap-2">
                      <Input
                        value={createdKeyValue}
                        readOnly
                        className="font-mono text-sm"
                        data-testid="input-created-key"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          navigator.clipboard.writeText(createdKeyValue);
                          toast({ title: "Copied", description: "API key copied to clipboard" });
                        }}
                        data-testid="button-copy-key"
                      >
                        Copy
                      </Button>
                    </div>
                    <p className="text-xs text-destructive font-medium">This is the only time this key will be displayed.</p>
                  </div>
                  <DialogFooter>
                    <Button onClick={() => { setShowCreateKey(false); resetCreateForm(); }} data-testid="button-done-key">
                      Done
                    </Button>
                  </DialogFooter>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label>Organization</Label>
                    <Select
                      value={newKeyData.organizationId}
                      onValueChange={(val) => setNewKeyData((p) => ({ ...p, organizationId: val }))}
                    >
                      <SelectTrigger data-testid="select-organization">
                        <SelectValue placeholder="Select organization" />
                      </SelectTrigger>
                      <SelectContent>
                        {companies.map((c: any) => (
                          <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="adm-key-name-39">Key Name</Label>
                    <Input id="adm-key-name-39"
                      value={newKeyData.name}
                      onChange={(e) => setNewKeyData((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Production Key"
                      data-testid="input-key-name"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="adm-daily-quota-40">Daily Quota</Label>
                      <Input id="adm-daily-quota-40"
                        type="number"
                        value={newKeyData.dailyQuota}
                        onChange={(e) => setNewKeyData((p) => ({ ...p, dailyQuota: parseInt(e.target.value) || 0 }))}
                        data-testid="input-daily-quota"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="adm-rate-limit-min-41">Rate Limit (/min)</Label>
                      <Input id="adm-rate-limit-min-41"
                        type="number"
                        value={newKeyData.rateLimitPerMinute}
                        onChange={(e) => setNewKeyData((p) => ({ ...p, rateLimitPerMinute: parseInt(e.target.value) || 0 }))}
                        data-testid="input-rate-limit"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="adm-expiry-date-42">Expiry Date</Label>
                    <Input id="adm-expiry-date-42"
                      type="date"
                      value={newKeyData.expiresAt}
                      onChange={(e) => setNewKeyData((p) => ({ ...p, expiresAt: e.target.value }))}
                      data-testid="input-expiry-date"
                    />
                    <p className="text-xs text-muted-foreground">Leave blank to keep the key active until it is revoked.</p>
                  </div>
                  <div className="space-y-2">
                    <Label>Permissions</Label>
                    <div className="space-y-3">
                      {allPermissions.map((perm) => (
                        <div key={perm} className="flex items-center justify-between">
                          <Label className="text-sm font-normal capitalize">{perm.replace(/[:\-]/g, " ")}</Label>
                          <Switch
                            checked={newKeyData.permissions.includes(perm)}
                            onCheckedChange={() => togglePermission(perm)}
                            data-testid={`switch-perm-${perm}`}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => { setShowCreateKey(false); resetCreateForm(); }}>
                      Cancel
                    </Button>
                    <Button
                      onClick={() => createKeyMutation.mutate()}
                      disabled={!newKeyData.organizationId || !newKeyData.name || createKeyMutation.isPending}
                      data-testid="button-submit-create-key"
                    >
                      {createKeyMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                      Create Key
                    </Button>
                  </DialogFooter>
                </div>
              )}
            </DialogContent>
          </Dialog>
        </div>

        <Dialog open={!!rotatedKey} onOpenChange={(o) => { if (!o) setRotatedKey(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>New API key</DialogTitle>
              <DialogDescription>Give this to the company now. It won't be shown again; the old key no longer works.</DialogDescription>
            </DialogHeader>
            <div className="flex gap-2">
              <Input value={rotatedKey ?? ""} readOnly className="font-mono text-sm" data-testid="input-rotated-key" />
              <Button variant="outline" size="sm" onClick={() => { navigator.clipboard.writeText(rotatedKey ?? ""); toast({ title: "Copied" }); }}>Copy</Button>
            </div>
            <DialogFooter><Button onClick={() => setRotatedKey(null)} data-testid="button-rotated-done">Done</Button></DialogFooter>
          </DialogContent>
        </Dialog>
        {keysLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : apiKeys.length === 0 ? (
          <Card>
            <CardContent className="pt-6">
              <div className="text-center py-8 text-muted-foreground">
                <Key className="w-10 h-10 mx-auto mb-3 opacity-50" />
                <p className="font-medium">No API Keys</p>
                <p className="text-sm">Create an enterprise API key to get started.</p>
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {apiKeys.map((key: any) => (
              <Card key={key.id} data-testid={`card-api-key-${key.id}`}>
                <CardContent className="pt-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-4 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                        <Key className="w-5 h-5 text-primary" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold" data-testid={`text-key-name-${key.id}`}>{key.name}</h3>
                          {statusBadge(key.status)}
                        </div>
                        <p className="text-sm text-muted-foreground" data-testid={`text-org-name-${key.id}`}>{key.organizationName}</p>
                        <p className="text-xs font-mono text-muted-foreground mt-1" data-testid={`text-key-prefix-${key.id}`}>
                          {key.keyPrefix}...
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-sm">
                      <div className="text-center">
                        <p className="text-xs text-muted-foreground">Today</p>
                        <p className="font-medium" data-testid={`text-usage-today-${key.id}`}>
                          {key.usageToday ?? 0} / {key.dailyQuota ?? "---"}
                        </p>
                      </div>
                      <div className="text-center">
                        <p className="text-xs text-muted-foreground">Total</p>
                        <p className="font-medium" data-testid={`text-usage-total-${key.id}`}>{key.usageCount ?? 0}</p>
                      </div>
                      <div className="text-center">
                        <p className="text-xs text-muted-foreground">Last Used</p>
                        <p className="font-medium" data-testid={`text-last-used-${key.id}`}>
                          {formatRelativeDate(key.lastUsedAt)}
                        </p>
                      </div>
                      <div className="text-center">
                        <p className="text-xs text-muted-foreground">Expires</p>
                        <p className="font-medium" data-testid={`text-expires-${key.id}`}>
                          {formatDate(key.expiresAt)}
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {(key.permissions || []).map((permission: string) => (
                      <Badge key={permission} variant="secondary" className="capitalize">
                        {permission.replace("-", " ")}
                      </Badge>
                    ))}
                  </div>
                  <AdminKeyLimits apiKey={key} />
                  <div className="mt-4 pt-4 border-t flex flex-wrap items-center gap-2">
                    {key.status === "pending" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-green-600 border-green-500/30"
                        onClick={() => activateMutation.mutate(key.id)}
                        disabled={activateMutation.isPending}
                        data-testid={`button-activate-${key.id}`}
                      >
                        <CheckCircle className="w-3 h-3 mr-1" />
                        Activate
                      </Button>
                    )}
                    {key.status === "active" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-amber-600 border-amber-500/30"
                        onClick={() => suspendMutation.mutate(key.id)}
                        disabled={suspendMutation.isPending}
                        data-testid={`button-suspend-${key.id}`}
                      >
                        <AlertTriangle className="w-3 h-3 mr-1" />
                        Suspend
                      </Button>
                    )}
                    {key.status === "suspended" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-green-600 border-green-500/30"
                        onClick={() => activateMutation.mutate(key.id)}
                        disabled={activateMutation.isPending}
                        data-testid={`button-activate-${key.id}`}
                      >
                        <CheckCircle className="w-3 h-3 mr-1" />
                        Activate
                      </Button>
                    )}
                    {key.status !== "revoked" && (confirmRotateId === key.id ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-amber-600 font-medium">The old key stops working at once. Continue?</span>
                        <Button size="sm" onClick={() => rotateMutation.mutate(key.id)} disabled={rotateMutation.isPending} data-testid={`button-confirm-rotate-${key.id}`}>
                          {rotateMutation.isPending && <Loader2 className="w-3 h-3 mr-1 animate-spin" />}Yes, new key
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConfirmRotateId(null)}>Cancel</Button>
                      </div>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setConfirmRotateId(key.id)} data-testid={`button-rotate-${key.id}`}>
                        <Key className="w-3 h-3 mr-1" />New secret
                      </Button>
                    ))}
                    {key.status !== "revoked" && (
                      <>
                        {confirmRevokeId === key.id ? (
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-destructive font-medium">Confirm revoke?</span>
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => revokeMutation.mutate(key.id)}
                              disabled={revokeMutation.isPending}
                              data-testid={`button-confirm-revoke-${key.id}`}
                            >
                              {revokeMutation.isPending && <Loader2 className="w-3 h-3 mr-1 animate-spin" />}
                              Yes, Revoke
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setConfirmRevokeId(null)}
                              data-testid={`button-cancel-revoke-${key.id}`}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-destructive border-destructive/30"
                            onClick={() => setConfirmRevokeId(key.id)}
                            data-testid={`button-revoke-${key.id}`}
                          >
                            <XCircle className="w-3 h-3 mr-1" />
                            Revoke
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">Third-Party Integrations</h2>
            <p className="text-sm text-muted-foreground">Manage API keys and external service connections</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="w-4 h-4 mr-2" />
            Refresh Status
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {integrations.map((integration: any) => (
            <Card
              key={integration.id}
              className={
                integration.status === "configured"
                  ? "border-green-500/30"
                  : integration.status === "partial"
                    ? "border-amber-500/30"
                    : "border-red-500/30"
              }
            >
              <CardContent className="pt-6">
                <div className="flex items-start justify-between">
                  <div className="flex items-start gap-4">
                    <div className={`w-12 h-12 rounded-lg flex items-center justify-center ${
                      integration.status === "configured"
                        ? "bg-green-500/20 text-green-500"
                        : integration.status === "partial"
                          ? "bg-amber-500/20 text-amber-500"
                          : "bg-red-500/20 text-red-500"
                    }`}>
                      {iconMap[integration.icon] || <Key className="w-5 h-5" />}
                    </div>
                    <div>
                      <h3 className="font-semibold">{integration.name}</h3>
                      <p className="text-sm text-muted-foreground">{integration.description}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {integrationBadge(integration.status)}
                  </div>
                </div>
                <div className="mt-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Configured Keys</span>
                    <span>{integration.configuredCount} / {integration.totalKeys}</span>
                  </div>
                  {integration.missingRequiredKeys?.length > 0 && (
                    <p className="text-xs text-red-500">
                      Missing required: {integration.missingRequiredKeys.join(", ")}
                    </p>
                  )}
                  {integration.missingKeys?.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Missing keys: {integration.missingKeys.join(", ")}
                    </p>
                  )}
                </div>
                <div className="mt-4 pt-4 border-t flex items-center justify-between">
                  <p className="text-xs text-muted-foreground">
                    {integration.status === "configured"
                      ? "All required keys are present."
                      : integration.status === "partial"
                        ? "Service is partially configured."
                        : "Service needs configuration before it can be used."}
                  </p>
                  <Link href="/admin/config">
                    <Button variant="outline" size="sm">
                      <Settings className="w-4 h-4 mr-2" />
                      Configure
                    </Button>
                  </Link>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Integration Health</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {integrations.map((integration: any) => (
                <div key={integration.id} className="flex items-center justify-between p-3 rounded-lg bg-muted/50">
                  <div className="flex items-center gap-3">
                    <div className={`w-2 h-2 rounded-full ${integration.status === "configured" ? "bg-green-500" : "bg-amber-500"}`} />
                    <span className="font-medium">{integration.name}</span>
                  </div>
                  <span className="text-sm text-muted-foreground">
                    {integration.status === "configured" ? "Connected" : "Disconnected"}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function AuditSection() {
  const { toast } = useToast();
  const { data: auditData, isLoading } = useQuery({
    queryKey: ["/api/admin/audit-logs"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/audit-logs", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });

  const { data: statsData } = useQuery({
    queryKey: ["/api/admin/audit-stats"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/audit-stats?days=7", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { data: [] };
      return res.json();
    },
  });
  const stats: { action: string; count: number }[] = statsData?.data || [];

  const logs = auditData?.logs || [];

  const actionIcons: Record<string, React.ReactNode> = {
    user_created: <UserCheck className="w-4 h-4 text-green-500" />,
    company_approved: <Check className="w-4 h-4 text-green-500" />,
    plan_updated: <Edit className="w-4 h-4 text-blue-500" />,
    user_deleted: <Trash2 className="w-4 h-4 text-red-500" />,
    login: <Users className="w-4 h-4 text-primary" />,
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Audit Logs</h2>
          <p className="text-sm text-muted-foreground">Track all admin actions and system events</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => {
            const logsText = auditData?.logs?.map((l: any) => `${l.createdAt},${l.action},${l.entityType},${l.userId},${l.ipAddress}`).join('\n') || '';
            const csv = `Timestamp,Action,Entity,UserId,IP\n${logsText}`;
            const blob = new Blob([csv], { type: 'text/csv' });
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `audit_logs_${new Date().toISOString().split('T')[0]}.csv`; a.click();
            toast({ title: "Logs exported", description: "CSV file downloaded" });
          }}>
            <Download className="w-4 h-4 mr-2" />
            Export Logs
          </Button>
        </div>
      </div>

      {stats.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Activity Breakdown (last 7 days)</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {stats.map((s) => (
              <Badge key={s.action} variant="outline" className="text-xs">
                {s.action.replace(/_/g, ' ')}: {s.count}
              </Badge>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle className="text-base">Recent Activity</CardTitle>
          <Select defaultValue="all">
            <SelectTrigger className="w-40">
              <SelectValue placeholder="Filter" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Actions</SelectItem>
              <SelectItem value="user">User Actions</SelectItem>
              <SelectItem value="company">Company Actions</SelectItem>
              <SelectItem value="billing">Billing Actions</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent>
          {logs.length > 0 ? (
            <div className="space-y-3">
              {logs.map((log: any) => (
                <div key={log.id} className="flex items-center gap-4 p-3 rounded-lg border">
                  <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center">
                    {actionIcons[log.action] || <Activity className="w-4 h-4" />}
                  </div>
                  <div className="flex-1">
                    <p className="font-medium text-sm">{describeAuditLog(log)}</p>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{log.userName || log.userEmail || `User #${log.userId}`}</span>
                      <span>-</span>
                      <span>{log.metadata?.key || log.entityType}{log.entityId ? ` #${log.entityId}` : ''}</span>
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {new Date(log.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground">
              <History className="w-12 h-12 mx-auto mb-3 opacity-50" />
              <p>No audit logs yet</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function SettingsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [ipWhitelist, setIpWhitelist] = useState("");
  const [paymentReminders, setPaymentReminders] = useState(true);
  const [lowCreditAlerts, setLowCreditAlerts] = useState(true);
  const [newUserWelcome, setNewUserWelcome] = useState(true);
  const [callQualityAlerts, setCallQualityAlerts] = useState(true);

  const { data: gstData } = useQuery({
    queryKey: ["/api/admin/billing/gst-settings"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/billing/gst-settings", { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      return res.json();
    },
  });
  const gst = gstData?.data;

  // Load settings from backend
  const { data: settingsData } = useQuery({
    queryKey: ["/api/admin/settings"],
    queryFn: async () => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/settings", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return res.json();
    },
  });

  // Apply loaded settings
  useEffect(() => {
    if (settingsData?.data) {
      const s = settingsData.data;
      setMaintenanceMode(s.maintenanceMode ?? false);
      setIpWhitelist(s.ipWhitelist ?? "");
      setPaymentReminders(s.paymentReminders ?? true);
      setLowCreditAlerts(s.lowCreditAlerts ?? true);
      setNewUserWelcome(s.newUserWelcome ?? true);
      setCallQualityAlerts(s.callQualityAlerts ?? true);
    }
  }, [settingsData]);

  const saveSettingsMutation = useMutation({
    mutationFn: async (settings: Record<string, any>) => {
      const token = getAuthToken();
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(settings),
      });
      if (!res.ok) throw new Error("Failed to save settings");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/settings"] });
      toast({ title: "Settings Saved", description: "Platform settings updated successfully" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const handleMaintenanceToggle = (checked: boolean) => {
    setMaintenanceMode(checked);
    saveSettingsMutation.mutate({ maintenanceMode: checked });
  };

  const handleSaveNotifications = () => {
    saveSettingsMutation.mutate({
      paymentReminders,
      lowCreditAlerts,
      newUserWelcome,
      callQualityAlerts,
    });
  };

  const handleSaveIpWhitelist = () => {
    saveSettingsMutation.mutate({ ipWhitelist });
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Cog className="w-4 h-4" />
            Platform Configuration
          </CardTitle>
          <CardDescription>Configure system-wide settings and security</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-6 mb-6">
            <div className="flex items-center justify-between p-4 border rounded-lg bg-destructive/5 border-destructive/20">
              <div>
                <p className="font-bold text-destructive flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  Global Maintenance Mode
                </p>
                <p className="text-sm text-muted-foreground">Redirect all users to a maintenance page</p>
              </div>
              <Switch
                checked={maintenanceMode}
                onCheckedChange={handleMaintenanceToggle}
                data-testid="switch-maintenance-mode"
              />
            </div>

            <div className="space-y-2">
              <Label className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-primary" />
                Admin IP Whitelisting
              </Label>
              <div className="flex gap-2">
                <Input
                  placeholder="Enter IP addresses (comma separated)"
                  value={ipWhitelist}
                  onChange={(e) => setIpWhitelist(e.target.value)}
                  data-testid="input-ip-whitelist"
                />
                <Button variant="outline" onClick={handleSaveIpWhitelist}>
                  {saveSettingsMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Update Whitelist"}
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">Restrict Super Admin access to specific IP addresses for maximum security.</p>
            </div>
          </div>
          <Link href="/admin/config">
            <Button data-testid="button-open-config">
              <Settings className="w-4 h-4 mr-2" />
              Open Configuration Manager
            </Button>
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">GST & Tax Settings</CardTitle>
          <CardDescription>Tax configuration for India</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {gst ? (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="p-3 rounded-lg bg-muted/30">
                  <Label className="text-xs text-muted-foreground">Default GST Rate</Label>
                  <p className="font-bold text-lg">{gst.defaultGstRate ?? 18}%</p>
                </div>
                <div className="p-3 rounded-lg bg-muted/30">
                  <Label className="text-xs text-muted-foreground">GSTIN</Label>
                  <p className="font-bold text-lg">{gst.gstin || 'Not set'}</p>
                </div>
                <div className="p-3 rounded-lg bg-muted/30">
                  <Label className="text-xs text-muted-foreground">HSN/SAC Code</Label>
                  <p className="font-bold text-lg">{gst.hsnCode || '998314'}</p>
                </div>
                <div className="p-3 rounded-lg bg-muted/30">
                  <Label className="text-xs text-muted-foreground">Place of Supply</Label>
                  <p className="font-bold text-lg">{gst.placeOfSupply || gst.stateCode || 'India'}</p>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Platform GST settings haven't been configured yet.</p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base">Notification Settings</CardTitle>
              <CardDescription>Configure email and SMS notifications</CardDescription>
            </div>
            <Button size="sm" onClick={handleSaveNotifications} disabled={saveSettingsMutation.isPending}>
              {saveSettingsMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
              Save
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">Payment Reminders</p>
                <p className="text-sm text-muted-foreground">Send reminders before plan expiry</p>
              </div>
              <Switch checked={paymentReminders} onCheckedChange={setPaymentReminders} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">Low Credit Alerts</p>
                <p className="text-sm text-muted-foreground">Alert companies when wallet balance is running low</p>
              </div>
              <Switch checked={lowCreditAlerts} onCheckedChange={setLowCreditAlerts} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">New User Welcome</p>
                <p className="text-sm text-muted-foreground">Send welcome message on registration</p>
              </div>
              <Switch checked={newUserWelcome} onCheckedChange={setNewUserWelcome} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">Call Quality Alerts</p>
                <p className="text-sm text-muted-foreground">Alert when call quality drops below threshold</p>
              </div>
              <Switch checked={callQualityAlerts} onCheckedChange={setCallQualityAlerts} />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Employee Role Configuration</CardTitle>
          <CardDescription>Define permissions for each role in the hierarchy</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {[
              {
                role: "Super Admin",
                badge: "destructive" as const,
                permissions: ["Full platform access", "Manage all companies", "Global settings", "User management", "Billing & revenue", "API key management", "Audit logs", "Live monitoring"],
              },
              {
                role: "Company Admin",
                badge: "default" as const,
                permissions: ["Manage company agents", "View company reports", "Adjust wallet balances", "Company billing", "Agent monitoring", "Block/unblock users"],
              },
              {
                role: "Company Manager",
                badge: "default" as const,
                permissions: ["View company reports", "Monitor agents", "View billing", "Export reports", "Transfer calls"],
              },
              {
                role: "Senior Agent",
                badge: "secondary" as const,
                permissions: ["Make calls", "Transfer calls", "View team usage", "Mentor agents", "Priority queue"],
              },
              {
                role: "Agent",
                badge: "secondary" as const,
                permissions: ["Make calls", "Transfer calls", "View own usage", "Access translation"],
              },
              {
                role: "Investor",
                badge: "outline" as const,
                permissions: ["View analytics", "View revenue reports", "Platform health", "Growth metrics"],
              },
              {
                role: "Consumer",
                badge: "outline" as const,
                permissions: ["Make calls", "View own history", "Manage profile", "Subscribe to plans"],
              },
            ].map((item) => (
              <div key={item.role} className="p-4 rounded-lg border">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <h4 className="font-medium">{item.role}</h4>
                    <Badge variant={item.badge} className="text-xs">{item.permissions.length} permissions</Badge>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {item.permissions.map((perm) => (
                    <Badge key={perm} variant="secondary" className="text-xs">{perm}</Badge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Platform Limits</CardTitle>
          <CardDescription>Default limits and quotas</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-3 rounded-lg bg-muted/30">
              <Label className="text-xs text-muted-foreground">Free Trial</Label>
              <p className="font-bold text-lg">5 min</p>
              <p className="text-xs text-muted-foreground">AI translation, per new user</p>
            </div>
            <div className="p-3 rounded-lg bg-muted/30">
              <Label className="text-xs text-muted-foreground">Max Call Duration</Label>
              <p className="font-bold text-lg">120 min</p>
              <p className="text-xs text-muted-foreground">Per session</p>
            </div>
            <div className="p-3 rounded-lg bg-muted/30">
              <Label className="text-xs text-muted-foreground">API Rate Limit</Label>
              <p className="font-bold text-lg">60/min</p>
              <p className="text-xs text-muted-foreground">Default per key</p>
            </div>
            <div className="p-3 rounded-lg bg-muted/30">
              <Label className="text-xs text-muted-foreground">Languages</Label>
              <p className="font-bold text-lg">23</p>
              <p className="text-xs text-muted-foreground">Supported</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * NeuraTalk reviews every business message template (marketing, utility,
 * codes) before it can be sent -- like Meta does for WhatsApp. Check that a
 * "utility" template is really a transactional update, not an offer.
 */
/** Blue-tick requests: check the documents, then approve (tick + brand name) or reject with a reason. */
function VerificationRequestsCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"pending" | "all">("pending");
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [names, setNames] = useState<Record<number, string>>({});
  const { data, isLoading } = useQuery<{ requests: any[] }>({
    queryKey: ["/api/admin/verification-requests", status],
    queryFn: async () => {
      const res = await fetch(`/api/admin/verification-requests?status=${status}`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Failed to load verification requests");
      return res.json();
    },
    refetchInterval: 30000,
  });

  // Documents are private: fetched with the admin's token, opened from memory.
  const openDoc = async (requestId: number, index: number) => {
    const res = await fetch(`/api/admin/verification-requests/${requestId}/files/${index}`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
    if (!res.ok) {
      toast({ title: "Could not open the document", variant: "destructive" });
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const decide = useMutation({
    mutationFn: async ({ id, approve, why, brandName }: { id: number; approve: boolean; why?: string; brandName?: string }) => {
      const res = await fetch(`/api/admin/verification-requests/${id}/${approve ? "approve" : "reject"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify(approve ? (brandName ? { brandName } : {}) : { reason: why }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "Could not save the decision");
      return body;
    },
    onSuccess: (_d, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/verification-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      setRejecting(null);
      setReason("");
      toast({ title: vars.approve ? "Verified — blue tick is on" : "Sent back with your reason" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });
  const requests = data?.requests ?? [];

  return (
    <Card data-testid="card-verification-requests">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BadgeCheck className="w-5 h-5 text-blue-600" />
          Blue tick requests {status === "pending" && requests.length > 0 && <Badge variant="secondary">{requests.length}</Badge>}
        </CardTitle>
        <CardDescription>
          Check that the legal name matches the registration and PAN, and that the brand name belongs to them (no famous brand
          they don't own). Approving shows the blue tick and the brand name on every message they send.
        </CardDescription>
        <div className="flex gap-2 pt-2">
          <Button size="sm" variant={status === "pending" ? "default" : "outline"} onClick={() => setStatus("pending")}>Waiting</Button>
          <Button size="sm" variant={status === "all" ? "default" : "outline"} onClick={() => setStatus("all")}>History</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">{status === "pending" ? "No requests waiting." : "No requests yet."}</p>
        ) : requests.map((r) => (
          <div key={r.id} className="rounded-lg border p-3 space-y-2" data-testid={`verification-request-${r.id}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{r.brandName}</span>
              <Badge variant={r.status === "approved" ? "default" : r.status === "rejected" ? "destructive" : "secondary"} className="capitalize">{r.status}</Badge>
              <span className="text-xs text-muted-foreground">
                Business #{r.business?.id} (now "{r.business?.name}") · {r.submittedBy ?? ""} · {r.submittedAt ? new Date(r.submittedAt).toLocaleString() : ""}
              </span>
            </div>
            <div className="grid gap-1 text-sm sm:grid-cols-2">
              <span><span className="text-muted-foreground">Legal name:</span> {r.legalName}</span>
              <span><span className="text-muted-foreground">Registration:</span> {r.businessDocLabel}{r.businessDocNumber ? ` · ${r.businessDocNumber}` : ""}</span>
              <span><span className="text-muted-foreground">PAN:</span> {r.panNumber ?? "—"}</span>
              <span><span className="text-muted-foreground">Contact:</span> {r.business?.phone ?? ""} {r.business?.email ?? ""}</span>
              {r.website && <a className="text-primary underline" href={r.website} target="_blank" rel="noreferrer">{r.website}</a>}
              {r.socialUrl && <a className="text-primary underline" href={r.socialUrl} target="_blank" rel="noreferrer">{r.socialUrl}</a>}
            </div>
            {/* The public profile customers see: check the name against it before giving the tick. */}
            <div className="rounded-md border bg-muted/40 p-2 text-sm space-y-0.5" data-testid={`verification-profile-${r.id}`}>
              <p className="text-xs font-semibold uppercase text-muted-foreground">Public profile</p>
              <p><span className="text-muted-foreground">Category:</span> {r.business?.category || "—"}</p>
              {r.business?.about && <p><span className="text-muted-foreground">About:</span> {r.business.about}</p>}
              <p><span className="text-muted-foreground">Description:</span> {r.business?.description || "—"}</p>
              <p><span className="text-muted-foreground">Address:</span> {r.business?.address || "—"}</p>
              {(r.business?.websites ?? []).map((w: string) => (
                <a key={w} className="block text-primary underline truncate" href={w} target="_blank" rel="noreferrer">{w}</a>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              {(r.files ?? []).map((f: any) => (
                <Button key={f.index} size="sm" variant="outline" onClick={() => openDoc(r.id, f.index)}>
                  {f.kindLabel}: {f.name} ({Math.max(1, Math.round((f.sizeBytes ?? 0) / 1024))} KB)
                </Button>
              ))}
            </div>
            {r.reason && <p className="text-sm text-muted-foreground">Note: {r.reason}</p>}
            {r.status === "pending" && (rejecting === r.id ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input placeholder="What should they fix? (they will see this)" value={reason} onChange={(e) => setReason(e.target.value)} />
                <Button size="sm" variant="destructive" disabled={reason.trim().length < 5 || decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: false, why: reason })}>Send back</Button>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Input
                  className="sm:max-w-xs"
                  value={names[r.id] ?? r.brandName}
                  onChange={(e) => setNames((n) => ({ ...n, [r.id]: e.target.value }))}
                  aria-label="Brand name to approve"
                />
                <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true, brandName: (names[r.id] ?? r.brandName).trim() })}>
                  Approve blue tick
                </Button>
                <Button size="sm" variant="outline" onClick={() => setRejecting(r.id)}>Reject…</Button>
              </div>
            ))}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function TemplateReviewsCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const { data, isLoading } = useQuery<{ reviews: any[] }>({
    queryKey: ["/api/admin/template-reviews"],
    queryFn: async () => {
      const res = await fetch("/api/admin/template-reviews?status=pending", { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      if (!res.ok) throw new Error("Failed to load template reviews");
      return res.json();
    },
    refetchInterval: 30000,
  });
  const decide = useMutation({
    mutationFn: async ({ requestId, approve, why, category }: { requestId: number; approve: boolean; why?: string; category?: "marketing" | "utility" }) => {
      const res = await fetch(`/api/admin/template-reviews/${requestId}/${approve ? "approve" : "reject"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify(approve ? (category ? { category } : {}) : { reason: why }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "Could not save the decision");
      return body;
    },
    onSuccess: (_d, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/template-reviews"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/messaging-overview"] });
      setRejecting(null);
      setReason("");
      toast({ title: vars.approve ? (vars.category ? `Template approved as ${vars.category}` : "Template approved") : "Template rejected" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });
  const reviews = data?.reviews ?? [];
  const categoryLabel: Record<string, string> = { marketing: "Marketing", utility: "Utility", authentication: "OTP / code" };

  return (
    <Card data-testid="card-template-reviews">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Templates waiting for NeuraTalk review {reviews.length > 0 && <Badge variant="secondary">{reviews.length}</Badge>}</CardTitle>
        <CardDescription>
          Businesses can only send a template after you approve it. Reject a &quot;utility&quot; or &quot;OTP&quot; template that is really an offer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : reviews.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing to review.</p>
        ) : reviews.map((r) => (
          <div key={r.requestId} className="rounded-lg border p-3 space-y-2" data-testid={`template-review-${r.requestId}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{r.business?.name ?? `Business ${r.business?.id}`}</span>
              {r.business?.verified && <BadgeCheck className="w-4 h-4 text-blue-600" aria-label="Verified business" />}
              <Badge>{categoryLabel[r.template?.category] ?? r.template?.category}</Badge>
              <span className="text-xs text-muted-foreground">{r.template?.name} · v{r.template?.version} · {r.template?.language} · {r.requestedBy ?? ""} · {new Date(r.requestedAt).toLocaleString()}</span>
            </div>
            {r.template?.title && <p className="text-sm font-medium">{r.template.title}</p>}
            {r.template?.media?.url && (
              <div className="rounded border p-2">
                <p className="mb-1 text-xs text-muted-foreground">Attached {r.template.media.type === "document" ? "PDF" : r.template.media.type} — check it before approving</p>
                {r.template.media.type === "image" && <img src={r.template.media.url} alt="Template photo" className="max-h-56 rounded object-contain" />}
                {r.template.media.type === "video" && <video src={r.template.media.url} controls className="max-h-56 rounded" />}
                {r.template.media.type === "document" && (
                  <a href={r.template.media.url} target="_blank" rel="noreferrer" className="text-sm text-primary underline">Open the PDF</a>
                )}
              </div>
            )}
            {r.template?.offer && (
              <p className="text-sm" data-testid="review-offer">🏷️ Limited-time offer: <span className="font-semibold">{r.template.offer.text}</span>
                {r.template.offer.validHours ? <span className="text-muted-foreground"> · runs {r.template.offer.validHours} h after sending</span> : null}</p>
            )}
            {r.template?.callPermission && (
              <p className="text-sm" data-testid="review-call-permission">📞 Asks the customer to allow calls (Allow for 7 days / Always allow / Don't allow)</p>
            )}
            {r.template?.headerLocation && (
              <a className="text-sm text-primary underline" target="_blank" rel="noreferrer" data-testid="review-location"
                href={`https://www.google.com/maps?q=${r.template.headerLocation.latitude},${r.template.headerLocation.longitude}`}>
                📍 Location header{r.template.headerLocation.name ? `: ${r.template.headerLocation.name}` : ""} — check it on the map
              </a>
            )}
            <div className="rounded bg-muted p-2 text-sm">
              {r.template?.header && <p className="font-semibold">{r.template.header}</p>}
              <p className="whitespace-pre-wrap">{r.template?.content}</p>
              {r.template?.footer && <p className="mt-1 text-xs text-muted-foreground">{r.template.footer}</p>}
            </div>
            {Array.isArray(r.template?.carousel?.cards) && (
              <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Carousel cards — check each photo or video" data-testid="review-carousel">
                {r.template.carousel.cards.map((c: any, i: number) => (
                  <div key={i} className="w-44 shrink-0 rounded border p-1.5 text-xs space-y-1">
                    {String(c.media?.mimeType ?? "").startsWith("video/")
                      ? <video src={c.media.url} controls className="h-28 w-full rounded object-cover" />
                      : <img src={c.media?.url} alt={`Card ${i + 1}`} className="h-28 w-full rounded object-cover" />}
                    {c.body && <p className="whitespace-pre-wrap">{c.body}</p>}
                    {(c.buttons ?? []).map((b: any, j: number) => (
                      <p key={j} className="rounded-full border px-2 py-0.5">{b.type === "url" ? "🔗 " : "↩ "}{b.title}{b.type === "url" && <span className="ml-1 text-muted-foreground break-all">({b.url})</span>}</p>
                    ))}
                  </div>
                ))}
              </div>
            )}
            {Array.isArray(r.template?.buttons) && r.template.buttons.length > 0 && (
              <div className="flex flex-wrap gap-2" aria-label="Template buttons">
                {r.template.buttons.map((b: any, i: number) => (
                  <span key={i} className="rounded-full border px-3 py-1 text-xs">
                    {b.type === "url" ? "🔗 " : b.type === "call" ? "📞 " : b.type === "copy_code" ? "📋 " : "↩ "}{b.title}
                    {b.type === "url" && <span className="ml-1 text-muted-foreground break-all">({b.url})</span>}
                    {b.type === "copy_code" && <span className="ml-1 font-mono text-muted-foreground">({b.code})</span>}
                    {b.type === "call" && <span className="ml-1 text-muted-foreground">({b.phone})</span>}
                  </span>
                ))}
              </div>
            )}
            {rejecting === r.requestId ? (
              <div className="flex flex-wrap gap-2">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why? e.g. This is marketing, not utility" className="flex-1 min-w-[220px]" />
                <Button size="sm" variant="destructive" disabled={!reason.trim() || decide.isPending} onClick={() => decide.mutate({ requestId: r.requestId, approve: false, why: reason.trim() })}>Reject</Button>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ requestId: r.requestId, approve: true })} data-testid={`button-approve-template-${r.requestId}`}>
                  <Check className="w-4 h-4 mr-1" />Approve
                </Button>
                {(r.template?.category === "utility" || r.category === "utility") && (
                  <Button size="sm" variant="secondary" disabled={decide.isPending} title="It is really an offer: approve it as marketing (charged as marketing, needs offer consent)"
                    onClick={() => decide.mutate({ requestId: r.requestId, approve: true, category: "marketing" })} data-testid={`button-approve-as-marketing-${r.requestId}`}>
                    Approve as marketing
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => { setRejecting(r.requestId); setReason(""); }} data-testid={`button-reject-template-${r.requestId}`}>
                  <X className="w-4 h-4 mr-1" />Reject
                </Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
