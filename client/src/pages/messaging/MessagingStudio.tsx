import { useEffect, useMemo, useRef, useState } from "react";
import { ConfirmAction } from "@/components/ConfirmAction";
import QRCode from "qrcode";
import { Switch } from "@/components/ui/switch";
import { useUpload } from "@/hooks/use-upload";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import AutoRespondersSection from "./AutoRespondersSection";
import MessageCreditsSection from "./MessageCreditsSection";
import PaymentsSection from "./PaymentsSection";
import SmsSection from "./SmsSection";
import AdsSection from "./AdsSection";
import AssistantSection from "./AssistantSection";
import {
  Bot, ClipboardList, Wallet, IndianRupee, MessageSquareText, CheckCircle2, ClipboardCheck, Copy, FileText, ImagePlus, KeyRound, Link2, Loader2, Megaphone, Plus, Send, ShieldCheck, ShoppingBag, Trash2, UserPlus, Users, XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken, useAuth } from "@/hooks/use-auth";
import TemplateAnalyticsCard from "./TemplateAnalyticsCard";
import FormsSection from "./FormsSection";
import GroupsSection from "./GroupsSection";
import { emptyLayout, layoutPayload, layoutProblem, TemplateLayoutFields, type LayoutState } from "./TemplateLayoutFields";
import { QUALITY_LABEL, TEMPLATE_QUALITY_LABEL, limitLabel, noticeTitle, rupees, type AccountHealth, type TemplateQualityRow } from "@/lib/account-health";
import { AppealControl, useAppeals } from "./AppealsPanel";
import { cn } from "@/lib/utils";
import { PriceTag } from "@/components/BusinessMessageExtras";

/**
 * Business Messaging studio: everything a business needs to message its
 * customers inside NeuraTalk -- customers & consent, templates, approvals
 * (a second person approves), audiences, campaigns, and one-time codes.
 * Delivered/read numbers come from the real in-app delivery receipts.
 */

type Section = "profile" | "credits" | "bots" | "assistant" | "catalog" | "forms" | "groups" | "payments" | "sms" | "ads" | "customers" | "templates" | "approvals" | "audiences" | "campaigns" | "codes";

interface Customer {
  id: number; name: string | null; phone: string | null; email: string | null;
  linkedUserId: number | null; status: string; createdAt: string;
}
interface Template { id: number; name: string; category: string; versionCount?: number; createdAt: string }
interface TemplateLimit { used: number; max: number; verified: boolean; custom: boolean; standard: number }
interface TemplateVersion { id: number; templateId: number; versionNumber: number; status: string; content: string; language: string; rejectionReason?: string | null }
interface ApprovalRequest { id: number; resourceType: string; resourceId: number; requestedBy: number; status: string; createdAt: string; reason: string | null }
interface Audience { id: number; name: string; memberCount?: number; status: string }
interface Campaign {
  id: number; name: string; category: string; status: string; templateVersionId: number | null; audienceId: number | null;
  createdAt: string; completedAt: string | null;
}
interface Consent { channel: string; status: string; source: string | null }
interface TemplateButton { type: "quick_reply" | "url" | "call" | "copy_code"; id?: string; title: string; url?: string; phone?: string; code?: string }

const CATEGORY_LABEL: Record<string, string> = {
  marketing: "Offers & promotions",
  utility: "Order & account updates",
  authentication: "Verification codes",
};

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${getAuthToken()}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = typeof json?.error === "string" ? json.error : json?.message || `Request failed (${res.status})`;
    const error = new Error(message) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return json as T;
}

function variablesFrom(content: string) {
  const names = Array.from(new Set(Array.from(content.matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g)).map((m) => m[1])));
  // {{name}} is filled from the customer record; {{code}} is the one-time code.
  return names.map((name) => ({ name, type: "text", required: name !== "name" }));
}

function statusBadge(status: string) {
  const tone: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
    approved: "default", completed: "default", verified: "default", granted: "default", active: "secondary",
    pending: "outline", pending_approval: "outline", draft: "outline", running: "secondary", scheduled: "secondary",
    rejected: "destructive", failed: "destructive", cancelled: "destructive", revoked: "destructive", archived: "outline",
  };
  return <Badge variant={tone[status] ?? "outline"} className="capitalize">{status.replace(/_/g, " ")}</Badge>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground py-6 text-center">{children}</p>;
}

export default function MessagingStudio({ businessId }: { businessId: number }) {
  const [section, setSection] = useState<Section>("profile");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const base = `/api/business/${businessId}`;
  const v1 = `/api/v1/business/${businessId}`;

  const customersQuery = useQuery<{ customers: Customer[] }>({ queryKey: [base, "customers"], queryFn: () => call("GET", `${base}/customers?limit=200`), enabled: businessId > 0, retry: false });
  const accessDenied = (customersQuery.error as { status?: number } | null)?.status === 403;

  const grantAccess = useMutation({
    mutationFn: async () => {
      const grantable = await call<{ permissions: string[] }>("GET", `${base}/rbac/grantable-permissions`);
      return call("POST", `${base}/rbac/grant-business-access`, { permissions: grantable.permissions });
    },
    onSuccess: () => { toast({ title: "Business messaging is on" }); queryClient.invalidateQueries(); },
    onError: (e: Error) => toast({ title: "Could not turn it on", description: e.message, variant: "destructive" }),
  });

  if (businessId <= 0) return null;

  if (accessDenied) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Turn on Business Messaging</CardTitle>
          <CardDescription>
            Send order updates, verification codes and offers to your customers inside NeuraTalk, and chat with them from the Inbox.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={() => grantAccess.mutate()} disabled={grantAccess.isPending} data-testid="button-enable-business-messaging">
            {grantAccess.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ShieldCheck className="w-4 h-4 mr-2" />}
            Turn on for my account
          </Button>
          <p className="text-xs text-muted-foreground mt-3">Only company admins can do this. You can give teammates access from the Team tab.</p>
        </CardContent>
      </Card>
    );
  }

  const sections: { id: Section; label: string; icon: React.ReactNode }[] = [
    { id: "profile", label: "Chat link & auto replies", icon: <Link2 className="w-4 h-4" /> },
    { id: "credits", label: "Wallet & plan", icon: <Wallet className="w-4 h-4" /> },
    { id: "bots", label: "Auto-reply bot", icon: <Bot className="w-4 h-4" /> },
    { id: "assistant", label: "AI receptionist", icon: <Bot className="w-4 h-4" /> },
    { id: "catalog", label: "Catalog", icon: <ShoppingBag className="w-4 h-4" /> },
    { id: "forms", label: "Forms", icon: <ClipboardList className="w-4 h-4" /> },
    { id: "groups", label: "Groups", icon: <Users className="w-4 h-4" /> },
    { id: "payments", label: "Payments (UPI)", icon: <IndianRupee className="w-4 h-4" /> },
    { id: "sms", label: "SMS", icon: <MessageSquareText className="w-4 h-4" /> },
    { id: "ads", label: "Ads", icon: <Megaphone className="w-4 h-4" /> },
    { id: "customers", label: "Customers", icon: <Users className="w-4 h-4" /> },
    { id: "templates", label: "Templates", icon: <FileText className="w-4 h-4" /> },
    { id: "approvals", label: "Approvals", icon: <ClipboardCheck className="w-4 h-4" /> },
    { id: "audiences", label: "Audiences", icon: <UserPlus className="w-4 h-4" /> },
    { id: "campaigns", label: "Campaigns", icon: <Megaphone className="w-4 h-4" /> },
    { id: "codes", label: "Verification codes", icon: <KeyRound className="w-4 h-4" /> },
  ];

  const props = { base, v1, toast, queryClient };
  return (
    <div className="space-y-4" data-testid="messaging-studio">
      <AccountHealthCard base={base} />
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Messaging sections">
        {sections.map((s) => (
          <Button
            key={s.id}
            role="tab"
            aria-selected={section === s.id}
            variant={section === s.id ? "default" : "outline"}
            size="sm"
            onClick={() => setSection(s.id)}
            data-testid={`studio-tab-${s.id}`}
          >
            {s.icon}<span className="ml-2">{s.label}</span>
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Messages are delivered inside the customer's NeuraTalk app with a notification. Customers who are not on NeuraTalk are skipped and never charged.
      </p>
      {section === "profile" && <ProfileSection {...props} businessId={businessId} />}
      {section === "credits" && <MessageCreditsSection base={base} />}
      {section === "bots" && <AutoRespondersSection base={base} />}
      {section === "assistant" && <AssistantSection base={base} />}
      {section === "catalog" && <CatalogSection {...props} />}
      {section === "forms" && <FormsSection base={base} />}
      {section === "groups" && <GroupsSection base={base} />}
      {section === "payments" && <PaymentsSection businessId={businessId} />}
      {section === "sms" && <SmsSection base={base} />}
      {section === "ads" && <AdsSection base={base} />}
      {section === "customers" && <CustomersSection {...props} customers={customersQuery.data?.customers ?? []} loading={customersQuery.isLoading} />}
      {section === "templates" && <><TemplatesSection {...props} /><TemplateAnalyticsCard base={base} /></>}
      {section === "approvals" && <ApprovalsSection {...props} />}
      {section === "audiences" && <AudiencesSection {...props} customers={customersQuery.data?.customers ?? []} />}
      {section === "campaigns" && <CampaignsSection {...props} />}
      {section === "codes" && <CodesSection {...props} customers={customersQuery.data?.customers ?? []} />}
    </div>
  );
}

/**
 * Quality rating and daily messaging limit -- how many customers a day this
 * business may start messaging, earned by keeping quality high.
 */
function AccountHealthCard({ base }: { base: string }) {
  const q = useQuery<{ health: AccountHealth }>({ queryKey: [base, "messaging", "health"], queryFn: () => call("GET", `${base}/messaging/health`), retry: false });
  const tq = useQuery<{ templates: TemplateQualityRow[] }>({ queryKey: [base, "template-quality"], queryFn: () => call("GET", `${base}/template-quality`), retry: false });
  const rated = (tq.data?.templates ?? []).filter((t) => t.quality !== "unknown" || t.status !== "active");
  const h = q.data?.health;
  const appeals = useAppeals(base, !!h);
  if (q.isLoading) return null;
  if (!h) return null;
  const quality = QUALITY_LABEL[h.quality];
  const usedPct = Math.min(100, Math.round((h.usedLast24h / Math.max(1, h.effectiveLimit)) * 100));
  return (
    <Card data-testid="card-account-health">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" /> Account health
        </CardTitle>
        <CardDescription>Keep quality high to reach more customers each day.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <p className="text-xs text-muted-foreground">Quality (last 7 days)</p>
            <span className={`inline-block mt-1 rounded-full px-3 py-1 text-sm font-semibold ${quality.className}`} data-testid="text-health-quality">{quality.text}</span>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Daily limit</p>
            <p className="mt-1 text-lg font-semibold" data-testid="text-health-limit">
              {limitLabel(h.effectiveLimit)} customers
              {h.pinned && <span className="ml-2 text-xs font-normal text-muted-foreground">set by NeuraTalk</span>}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Reached in the last 24 hours</p>
            <p className="mt-1 text-lg font-semibold">{h.usedLast24h.toLocaleString("en-IN")}</p>
            <div className="mt-1 h-1.5 w-full rounded bg-muted" aria-hidden="true">
              <div className={`h-1.5 rounded ${usedPct >= 90 ? "bg-red-500" : "bg-primary"}`} style={{ width: `${usedPct}%` }} />
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          This week: {h.reachedLast7d.toLocaleString("en-IN")} customers reached · {h.negative.blocks} blocked you · {h.negative.optOuts} turned off offers · {h.negative.reports} reported you
        </p>
        {h.restriction && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200 space-y-2" role="alert" data-testid="health-enforcement">
            <p>
              <strong>
                {h.restriction.level === "locked" ? "Account locked by NeuraTalk. No messages can be sent."
                  : h.restriction.level === "disabled" ? "Account disabled by NeuraTalk. No messages can be sent."
                  : `Campaigns paused by NeuraTalk${h.restriction.until ? ` until ${new Date(h.restriction.until).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}.`}
              </strong>{" "}
              {h.restriction.reason}
            </p>
            {h.restriction.level === "restricted" && <p className="text-xs">Replies to customers who write first, order updates and codes still go.</p>}
            <AppealControl base={base} kind="policy" targetId={h.restriction.actionId} what="NeuraTalk's decision on your account" overview={appeals.data} />
          </div>
        )}
        {/* The red box already says what's in force; the advice line would repeat it. */}
        {!h.restriction && <p className="text-sm" data-testid="text-health-advice">{h.advice}</p>}
        {(h.notices?.length ?? 0) > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">Messages from NeuraTalk</p>
            {h.notices!.slice(0, 5).map((n) => (
              <div key={n.id} className="text-xs flex flex-wrap items-center gap-x-2 gap-y-1" data-testid={`health-notice-${n.id}`}>
                <span>
                  <span className={cn("font-semibold", n.overturnedAt && "line-through")}>{noticeTitle(n)}</span> · {new Date(n.createdAt).toLocaleDateString()} — {n.reason}
                  {n.overturnedAt && <span className="ml-1 text-emerald-700 dark:text-emerald-300">Overturned after review</span>}
                </span>
                {n.action !== "lifted" && h.restriction?.actionId !== n.id && (
                  <AppealControl base={base} kind="policy" targetId={n.id} what={`"${noticeTitle(n)}" from ${new Date(n.createdAt).toLocaleDateString()}`} overview={appeals.data} />
                )}
              </div>
            ))}
            {typeof h.strikes === "number" && h.strikes > 0 && (
              <p className="text-xs text-muted-foreground">{h.strikes} active {h.strikes === 1 ? "strike" : "strikes"} in the last year. More violations lead to longer pauses, then a lock.</p>
            )}
          </div>
        )}
        {h.prices && (
          <p className="text-xs text-muted-foreground">
            Prices per delivered message: offers {rupees(h.prices.marketingPaise)} · order updates {rupees(h.prices.utilityPaise)} · codes {rupees(h.prices.otpPaise)}
          </p>
        )}
        {rated.length > 0 && (
          <div className="space-y-1" data-testid="template-quality-list">
            <p className="text-xs font-medium text-muted-foreground">Template quality</p>
            {rated.slice(0, 8).map((t) => (
              <p key={t.templateId} className="text-xs flex flex-wrap items-center gap-2">
                <span className="font-semibold">{t.name ?? `Template ${t.templateId}`}</span>
                <span className={`rounded-full px-2 py-0.5 ${TEMPLATE_QUALITY_LABEL[t.quality].className}`}>{TEMPLATE_QUALITY_LABEL[t.quality].text}</span>
                {t.status === "paused" && <span className="text-amber-700 dark:text-amber-300">Paused until {new Date(t.pausedUntil!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
                {t.status === "disabled" && <span className="text-red-700 dark:text-red-300">Turned off — change it and ask NeuraTalk support</span>}
              </p>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Replies to customers who message you first never count toward the limit. A template many customers block or report is paused
          (3 hours, then 6 hours, then turned off), like on WhatsApp. You pay only for messages that reach the customer: undelivered ones are refunded.
        </p>
      </CardContent>
    </Card>
  );
}

type SectionProps = {
  base: string; v1: string;
  toast: ReturnType<typeof useToast>["toast"];
  queryClient: ReturnType<typeof useQueryClient>;
};

function useAction<TArgs>(props: SectionProps, fn: (args: TArgs) => Promise<unknown>, success: string, invalidate: unknown[][]) {
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      props.toast({ title: success });
      invalidate.forEach((key) => props.queryClient.invalidateQueries({ queryKey: key }));
    },
    onError: (e: Error) => props.toast({ title: "Something went wrong", description: e.message, variant: "destructive" }),
  });
}

// ---------------------------------------------------------------- customers
function CustomersSection(props: SectionProps & { customers: Customer[]; loading: boolean }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const add = useAction(props, () => call("POST", `${props.base}/customers`, {
    name: name || undefined, phone: phone || undefined, email: email || undefined,
  }), "Customer added", [[props.base, "customers"]]);

  return (
    <div className="grid lg:grid-cols-[320px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Add a customer</CardTitle>
          <CardDescription>If their number is on NeuraTalk, they are connected automatically.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div><Label htmlFor="cust-name">Name</Label><Input id="cust-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div><Label htmlFor="cust-phone">Mobile number</Label><Input id="cust-phone" inputMode="tel" placeholder="+91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
          <div><Label htmlFor="cust-email">Email (optional)</Label><Input id="cust-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <Button
            className="w-full"
            disabled={add.isPending || (!name.trim() && !phone.trim() && !email.trim())}
            onClick={() => add.mutate(undefined as never, { onSuccess: () => { setName(""); setPhone(""); setEmail(""); } })}
            data-testid="button-add-customer"
          >
            {add.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}Add customer
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Customers ({props.customers.length})</CardTitle></CardHeader>
        <CardContent>
          {props.loading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : props.customers.length === 0 ? <Empty>No customers yet.</Empty> : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Contact</TableHead><TableHead>On NeuraTalk</TableHead><TableHead /></TableRow></TableHeader>
                <TableBody>
                  {props.customers.map((c) => (
                    <TableRow key={c.id} data-state={selected === c.id ? "selected" : undefined}>
                      <TableCell className="font-medium">{c.name || "—"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{c.phone || c.email || "—"}</TableCell>
                      <TableCell>{c.linkedUserId ? <Badge>Connected</Badge> : <Badge variant="outline">Not on NeuraTalk</Badge>}</TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="ghost" onClick={() => setSelected(selected === c.id ? null : c.id)}>Permissions</Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {selected !== null && <ConsentPanel {...props} customerId={selected} />}
        </CardContent>
      </Card>
    </div>
  );
}

function ConsentPanel(props: SectionProps & { customerId: number }) {
  const key = [props.base, "customers", props.customerId, "consent"];
  const consents = useQuery<{ consents: Consent[] }>({ queryKey: key, queryFn: () => call("GET", `${props.base}/customers/${props.customerId}/consent`) });
  const setConsent = useAction(props, (args: { channel: string; granted: boolean }) =>
    call("POST", `${props.base}/customers/${props.customerId}/consent`, { ...args, source: "dashboard" }), "Permission updated", [key]);
  return (
    <div className="mt-4 rounded-md border p-3 space-y-2" data-testid="consent-panel">
      <p className="text-sm font-medium">What this customer agreed to receive</p>
      {(["utility", "authentication", "marketing"] as const).map((channel) => {
        const row = consents.data?.consents.find((c) => c.channel === channel);
        const granted = row?.status === "granted";
        const lockedByCustomer = row?.status === "revoked" && row.source === "customer_app";
        return (
          <div key={channel} className="flex items-center justify-between gap-2 text-sm">
            <span>{CATEGORY_LABEL[channel]}</span>
            {lockedByCustomer ? (
              <span className="text-xs text-muted-foreground">Turned off by the customer</span>
            ) : (
              <Button size="sm" variant={granted ? "default" : "outline"} disabled={setConsent.isPending}
                onClick={() => setConsent.mutate({ channel, granted: !granted })}>
                {granted ? <><CheckCircle2 className="w-4 h-4 mr-1" />Allowed</> : "Not allowed — allow"}
              </Button>
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">Only mark a permission as allowed if the customer agreed to it. Customers can turn offers off themselves in the app.</p>
    </div>
  );
}

// ---------------------------------------------------------------- templates
function TemplatesSection(props: SectionProps) {
  const listKey = [props.base, "templates"];
  const templates = useQuery<{ templates: Template[]; limit?: TemplateLimit }>({ queryKey: listKey, queryFn: () => call("GET", `${props.base}/templates`) });
  const [deleting, setDeleting] = useState<Template | null>(null);
  const remove = useAction(props, (t: Template) => call("DELETE", `${props.base}/broadcast-templates/${t.id}`), "Template deleted", [listKey, [props.base, "approvals"], [props.base, "broadcast-templates"]]);
  const limit = templates.data?.limit;
  const full = !!limit && limit.used >= limit.max;
  const [name, setName] = useState("");
  const [category, setCategory] = useState("utility");
  const [content, setContent] = useState("");
  const [header, setHeader] = useState("");
  const [footer, setFooter] = useState("");
  const [buttons, setButtons] = useState<TemplateButton[]>([]);
  const [media, setMedia] = useState<{ url: string; name: string } | null>(null);
  const [layout, setLayout] = useState<LayoutState>(emptyLayout);
  const [openId, setOpenId] = useState<number | null>(null);
  const { uploadFile, isUploading } = useUpload();
  const mediaInput = useRef<HTMLInputElement>(null);
  const library = useQuery<{ templates: Array<{ id: string; category: string; name: string; content: string; header?: string; footer?: string; buttons?: TemplateButton[] }> }>({
    queryKey: [props.base, "template-library"],
    queryFn: () => call("GET", `${props.base}/template-library`),
    retry: false,
  });
  const reset = () => { setName(""); setContent(""); setHeader(""); setFooter(""); setButtons([]); setMedia(null); setLayout(emptyLayout); };
  // Fields a layout has no place for (WhatsApp rules; the server checks them too).
  const isCarousel = layout.kind === "carousel", isOffer = layout.kind === "offer", isLocation = layout.kind === "location";
  const showTitle = !isCarousel && !isOffer && !isLocation, showFooter = !isCarousel && !isOffer, showMedia = !isCarousel && !isLocation, showButtons = !isCarousel && layout.kind !== "call_permission";
  const buttonProblem = buttons.map((b) => !b.title.trim() ? "Each button needs a label"
    : b.type === "url" && !/^https:\/\/\S+\.\S+/.test(b.url ?? "") ? "Website buttons need a link starting with https://"
    : b.type === "call" && (b.phone ?? "").replace(/\D/g, "").length < 10 ? "Call buttons need a phone number"
    : b.type === "copy_code" && !/^\S{1,20}$/.test((b.code ?? "").trim()) ? "Copy-code buttons need a code (up to 20 characters, no spaces)"
    : null).find(Boolean)
    ?? (buttons.filter((b) => b.type === "url").length > 2 ? "Up to 2 website buttons"
      : buttons.filter((b) => b.type === "call").length > 1 ? "Only 1 call button"
      : buttons.filter((b) => b.type === "copy_code").length > 1 ? "Only 1 copy-code button"
      : buttons.filter((b, i) => i > 0 && (b.type === "quick_reply") !== (buttons[i - 1].type === "quick_reply")).length > 1 ? "Keep the quick-reply buttons together"
      : null)
    ?? (category !== "authentication" ? layoutProblem(layout, buttons, content) : null);

  const create = useAction(props, async () => {
    const created = await call<any>("POST", `${props.base}/templates`, { name: name.trim(), category });
    const draft = await call<any>("PUT", `${props.base}/templates/${created.template?.id ?? created.id}/draft`, {
      language: "en", content, variables: variablesFrom(content),
      ...(showTitle && header.trim() ? { header: header.trim() } : {}),
      ...(showFooter && footer.trim() ? { footer: footer.trim() } : {}),
      ...(showMedia && media ? { mediaUrl: media.url } : {}),
      ...(category !== "authentication" ? layoutPayload(layout) : {}),
      ...(showButtons && buttons.length ? {
        buttons: buttons.map((b, i) => b.type === "quick_reply"
          ? { type: "quick_reply", id: (b.id || b.title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || `btn${i + 1}`).slice(0, 40), title: b.title.trim() }
          : b.type === "url" ? { type: "url", title: b.title.trim(), url: (b.url ?? "").trim() }
          : b.type === "copy_code" ? { type: "copy_code", title: b.title.trim(), code: (b.code ?? "").trim() }
          : { type: "call", title: b.title.trim(), phone: (b.phone ?? "").trim() }),
      } : {}),
    });
    await call("POST", `${props.base}/approvals`, { resourceType: "template_version", resourceId: draft.version?.id ?? draft.id });
  }, "Template sent for approval", [listKey, [props.base, "approvals"]]);

  const hint = category === "authentication" ? "Must include {{code}}, e.g. “Your login code is {{code}}.”"
    : "Use {{name}} for the customer's name. Other {{fields}} are filled in when you send (e.g. by your system through the API).";

  return (
    <div className="grid lg:grid-cols-[360px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">New template</CardTitle>
          <CardDescription>Every message is sent from an approved template. A different admin approves it.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {(library.data?.templates ?? []).length > 0 && (
            <div>
              <Label>Start from a ready template (optional)</Label>
              <Select
                value=""
                onValueChange={(id) => {
                  const t = library.data!.templates.find((x) => x.id === id);
                  if (!t) return;
                  setName(t.id); setCategory(t.category); setContent(t.content);
                  setHeader(t.header ?? ""); setFooter(t.footer ?? ""); setButtons(t.buttons ?? []);
                }}
              >
                <SelectTrigger aria-label="Ready templates" data-testid="select-template-library"><SelectValue placeholder="Choose one…" /></SelectTrigger>
                <SelectContent>
                  {library.data!.templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div><Label htmlFor="tpl-name">Name</Label><Input id="tpl-name" placeholder="order_shipped" value={name} onChange={(e) => setName(e.target.value.replace(/\s+/g, "_").toLowerCase())} /></div>
          <div>
            <Label>Type</Label>
            <Select value={category} onValueChange={(c) => { setCategory(c); if (c !== "marketing" && layout.kind === "offer") setLayout(emptyLayout); }}>
              <SelectTrigger aria-label="Template type"><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(CATEGORY_LABEL).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="tpl-content">Message</Label>
            <Textarea id="tpl-content" rows={4} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Hi {{name}}, your order {{order}} has shipped." />
            <p className="text-xs text-muted-foreground mt-1">{hint}</p>
          </div>
          {category !== "authentication" && (
            <>
              <TemplateLayoutFields value={layout} onChange={setLayout} category={category} onProblem={(title, description) => props.toast({ title, description, variant: "destructive" })} />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {showTitle && <div><Label htmlFor="tpl-header">Title (optional)</Label><Input id="tpl-header" maxLength={60} value={header} onChange={(e) => setHeader(e.target.value)} placeholder="Order shipped 🚚" data-testid="input-template-header" /></div>}
                {showFooter && <div><Label htmlFor="tpl-footer">Footer (optional)</Label><Input id="tpl-footer" maxLength={60} value={footer} onChange={(e) => setFooter(e.target.value)} placeholder="Reply STOP to stop offers" data-testid="input-template-footer" /></div>}
              </div>
              {showMedia && <div>
                <Label>Photo, video or PDF (optional)</Label>
                <input
                  ref={mediaInput}
                  type="file"
                  className="hidden"
                  accept="image/jpeg,image/png,image/webp,video/mp4,application/pdf"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    const limit = file.type === "video/mp4" ? 16 : file.type === "application/pdf" ? 20 : 5;
                    if (file.size > limit * 1024 * 1024) { props.toast({ title: "File too big", description: `Keep it under ${limit} MB.`, variant: "destructive" }); return; }
                    const up = await uploadFile(file);
                    if (up) setMedia({ url: up.objectPath, name: file.name });
                    else props.toast({ title: "Upload failed", description: "Try again.", variant: "destructive" });
                  }}
                />
                <div className="flex items-center gap-2 mt-1">
                  <Button type="button" variant="outline" size="sm" disabled={isUploading} onClick={() => mediaInput.current?.click()} data-testid="button-template-media">
                    {isUploading ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <ImagePlus className="w-4 h-4 mr-1.5" />}{media ? "Change" : "Add"}
                  </Button>
                  {media && (
                    <>
                      <span className="text-xs text-muted-foreground truncate flex-1">{media.name}</span>
                      <Button type="button" variant="ghost" size="icon" aria-label="Remove file" onClick={() => setMedia(null)}><Trash2 className="w-4 h-4" /></Button>
                    </>
                  )}
                </div>
              </div>}
              {showButtons && <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Buttons (up to 10 — customers see 2, then "See all options")</Label>
                  {buttons.length < 10 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setButtons((b) => [...b, { type: "quick_reply", title: "" }])} data-testid="button-template-add-button">
                      <Plus className="w-4 h-4 mr-1" />Add button
                    </Button>
                  )}
                </div>
                {buttons.map((b, i) => (
                  <div key={i} className="rounded-md border p-2 space-y-2" data-testid={`template-button-${i}`}>
                    <div className="flex gap-2">
                      <Select value={b.type} onValueChange={(type) => setButtons((all) => all.map((x, j) => j === i ? { type: type as TemplateButton["type"], title: x.title } : x))}>
                        <SelectTrigger className="w-[9.5rem]" aria-label="Button type"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="quick_reply">Quick reply</SelectItem>
                          <SelectItem value="url">Open website</SelectItem>
                          <SelectItem value="call">Call</SelectItem>
                          <SelectItem value="copy_code">Copy code</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input aria-label="Button label" maxLength={25} placeholder={b.type === "copy_code" ? "Copy code" : "Label"} value={b.title} onChange={(e) => setButtons((all) => all.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} />
                      <Button type="button" variant="ghost" size="icon" aria-label="Remove button" onClick={() => setButtons((all) => all.filter((_, j) => j !== i))}><Trash2 className="w-4 h-4" /></Button>
                    </div>
                    {b.type === "url" && <Input aria-label="Website link" placeholder="https://yourshop.in/offers" value={b.url ?? ""} onChange={(e) => setButtons((all) => all.map((x, j) => j === i ? { ...x, url: e.target.value } : x))} />}
                    {b.type === "copy_code" && <Input aria-label="Code to copy" maxLength={20} placeholder="DIWALI20" value={b.code ?? ""} onChange={(e) => setButtons((all) => all.map((x, j) => j === i ? { ...x, code: e.target.value.replace(/\s+/g, "") } : x))} />}
                    {b.type === "call" && <Input aria-label="Phone number" inputMode="tel" placeholder="+91 98765 43210" value={b.phone ?? ""} onChange={(e) => setButtons((all) => all.map((x, j) => j === i ? { ...x, phone: e.target.value } : x))} />}
                  </div>
                ))}
              </div>}
              {buttonProblem && <p className="text-xs text-destructive" data-testid="template-problem">{buttonProblem}</p>}
            </>
          )}
          {full && (
            <p className="text-xs text-destructive" data-testid="template-limit-full">
              You have {limit!.used.toLocaleString("en-IN")} of {limit!.max.toLocaleString("en-IN")} templates. Delete one you no longer use to add another
              {!limit!.verified && !limit!.custom ? ", or get the blue tick to keep up to 6,000" : ""}.
            </p>
          )}
          <Button className="w-full" disabled={full || create.isPending || isUploading || !name.trim() || !content.trim() || !!buttonProblem} onClick={() => create.mutate(undefined as never, { onSuccess: reset })} data-testid="button-create-template">
            {create.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}Save and send for approval
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">Templates</CardTitle>
          {limit && (
            <span className={cn("text-xs", full ? "text-destructive font-medium" : "text-muted-foreground")} data-testid="template-limit"
              title={limit.custom ? "Set for your business by NeuraTalk" : limit.verified ? "Verified businesses can keep up to 6,000" : "Get the blue tick to keep up to 6,000"}>
              {limit.used.toLocaleString("en-IN")} of {limit.max.toLocaleString("en-IN")} templates
            </span>
          )}
        </CardHeader>
        <CardContent>
          {templates.isLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (templates.data?.templates ?? []).length === 0 ? <Empty>No templates yet.</Empty> : (
            <ul className="divide-y">
              {templates.data!.templates.map((t) => (
                <li key={t.id} className="py-2">
                  <div className="flex items-center gap-2">
                    <button className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === t.id ? null : t.id)} aria-expanded={openId === t.id}>
                      <span className="font-medium truncate">{t.name}</span>
                      <span className="text-xs text-muted-foreground shrink-0">{CATEGORY_LABEL[t.category] ?? t.category}</span>
                    </button>
                    <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" aria-label={`Delete ${t.name}`} onClick={() => setDeleting(t)} data-testid={`button-delete-template-${t.id}`}>
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                  {openId === t.id && <TemplateVersions {...props} templateId={t.id} />}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It can't be sent any more and frees a template slot. Messages already sent stay as they are. You can't use this name again for 30 days.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-confirm-delete-template"
              onClick={() => { if (deleting) remove.mutate(deleting); setDeleting(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function TemplateVersions(props: SectionProps & { templateId: number }) {
  const appeals = useAppeals(props.base);
  const versions = useQuery<{ versions: TemplateVersion[] }>({
    queryKey: [props.base, "templates", props.templateId, "versions"],
    queryFn: () => call("GET", `${props.base}/templates/${props.templateId}/versions`),
  });
  return (
    <div className="mt-2 space-y-2">
      {(versions.data?.versions ?? []).map((v) => (
        <div key={v.id} className="rounded-md bg-muted/40 p-2 text-sm">
          <div className="flex items-center justify-between mb-1"><span className="text-xs text-muted-foreground">Version {v.versionNumber} · ID {v.id}</span>{statusBadge(v.status)}</div>
          <p className="whitespace-pre-wrap">{v.content}</p>
          {v.status === "rejected" && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid={`template-rejected-${v.id}`}>
              {v.rejectionReason && <span className="text-red-700 dark:text-red-300">Rejected: {v.rejectionReason}</span>}
              <AppealControl base={props.base} kind="template" targetId={v.id} what="NeuraTalk rejected this template" overview={appeals.data} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- approvals
function ApprovalsSection(props: SectionProps) {
  const { user } = useAuth();
  const key = [props.base, "approvals"];
  // Requests arrive from teammates: keep this list fresh.
  const approvals = useQuery<{ requests: ApprovalRequest[] }>({
    queryKey: key, queryFn: () => call("GET", `${props.base}/approvals`), refetchOnMount: "always", refetchInterval: 10000,
  });
  const decide = useAction(props, (args: { id: number; decision: "approve" | "reject" }) =>
    call("POST", `${props.base}/approvals/${args.id}/${args.decision}`, args.decision === "reject" ? { reason: "Rejected from dashboard" } : {}),
    "Decision saved", [key, [props.base, "templates"], [props.v1, "campaigns"]]);
  const pending = (approvals.data?.requests ?? []).filter((r) => r.status === "pending");
  const done = (approvals.data?.requests ?? []).filter((r) => r.status !== "pending").slice(0, 20);
  // Show what is being approved, not just an id.
  const campaigns = useQuery<{ campaigns: Campaign[] }>({ queryKey: [props.v1, "campaigns"], queryFn: () => call("GET", `${props.v1}/campaigns`), refetchOnMount: "always" });
  const templates = useQuery<{ templates: Template[] }>({ queryKey: [props.base, "templates"], queryFn: () => call("GET", `${props.base}/templates`), refetchOnMount: "always" });
  const versions = useQuery<Array<TemplateVersion & { templateName: string }>>({
    queryKey: [props.base, "all-versions", (templates.data?.templates ?? []).map((t) => t.id).join(",")],
    enabled: templates.isSuccess,
    refetchOnMount: "always",
    queryFn: async () => {
      const out: Array<TemplateVersion & { templateName: string }> = [];
      for (const t of templates.data?.templates ?? []) {
        const res = await call<{ versions: TemplateVersion[] }>("GET", `${props.base}/templates/${t.id}/versions`);
        res.versions.forEach((v) => out.push({ ...v, templateName: t.name }));
      }
      return out;
    },
  });
  const label = (r: ApprovalRequest) => {
    if (r.resourceType === "template_version") {
      const v = versions.data?.find((x) => x.id === r.resourceId);
      return v ? `Template “${v.templateName}”: ${v.content}` : `Template version ${r.resourceId}`;
    }
    const campaign = campaigns.data?.campaigns.find((x) => x.id === r.resourceId);
    return campaign ? `Campaign “${campaign.name}” (${CATEGORY_LABEL[campaign.category] ?? campaign.category})` : `Campaign ${r.resourceId}`;
  };

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Waiting for approval ({pending.length})</CardTitle>
        <CardDescription>
          Templates (marketing, utility, codes) are checked by NeuraTalk before you can send them — like WhatsApp.
          Campaigns are approved by someone else on your team; with no teammates, you approve your own.
        </CardDescription></CardHeader>
      <CardContent className="space-y-4">
        {pending.length === 0 ? <Empty>Nothing waiting.</Empty> : pending.map((r) => {
          const own = r.requestedBy === user?.id;
          const platform = r.resourceType === "template_version";
          return (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3" data-testid={`approval-row-${r.id}`}>
              <div className="min-w-0"><p className="font-medium break-words">{label(r)}</p><p className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleString()}</p></div>
              {platform ? <span className="text-xs text-muted-foreground" data-testid={`platform-review-${r.id}`}>Waiting for NeuraTalk review</span> : (
                <div className="flex gap-2">
                  <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "approve" })} data-testid={`button-approve-${r.id}`}><CheckCircle2 className="w-4 h-4 mr-1" />Approve</Button>
                  <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "reject" })}><XCircle className="w-4 h-4 mr-1" />Reject</Button>
                </div>
              )}
            </div>
          );
        })}
        {done.length > 0 && (
          <div>
            <p className="text-sm font-medium mb-2">Recent decisions</p>
            <ul className="space-y-2 text-sm">{done.map((r) => (
              <li key={r.id} className="flex justify-between gap-2">
                <span className="min-w-0 break-words">{label(r)}{r.reason ? <span className="block text-xs text-muted-foreground">Reason: {r.reason}</span> : null}</span>
                {statusBadge(r.status)}
              </li>
            ))}</ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- audiences
function AudiencesSection(props: SectionProps & { customers: Customer[] }) {
  const key = [props.base, "audiences"];
  const audiences = useQuery<{ audiences: Audience[] }>({ queryKey: key, queryFn: () => call("GET", `${props.base}/audiences`) });
  const [name, setName] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const create = useAction(props, () => call("POST", `${props.base}/audiences`, { name: name.trim() }), "Audience created", [key]);
  return (
    <div className="grid lg:grid-cols-[320px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">New audience</CardTitle><CardDescription>A list of customers to send a campaign to.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <Input aria-label="Audience name" placeholder="e.g. Hyderabad customers" value={name} onChange={(e) => setName(e.target.value)} />
          <Button className="w-full" disabled={create.isPending || !name.trim()} onClick={() => create.mutate(undefined as never, { onSuccess: () => setName("") })}><Plus className="w-4 h-4 mr-2" />Create</Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Audiences</CardTitle></CardHeader>
        <CardContent>
          {(audiences.data?.audiences ?? []).length === 0 ? <Empty>No audiences yet.</Empty> : (
            <ul className="divide-y">
              {audiences.data!.audiences.map((a) => (
                <li key={a.id} className="py-2">
                  <button className="w-full flex justify-between text-left" onClick={() => setOpenId(openId === a.id ? null : a.id)} aria-expanded={openId === a.id}>
                    <span className="font-medium">{a.name}</span><span className="text-sm text-muted-foreground">{a.memberCount ?? 0} customers</span>
                  </button>
                  {openId === a.id && <AudienceMembers {...props} audienceId={a.id} />}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function AudienceMembers(props: SectionProps & { audienceId: number; customers: Customer[] }) {
  const key = [props.base, "audiences", props.audienceId, "members"];
  const members = useQuery<{ members: Array<{ customerId: number; name: string | null; phone: string | null }> }>({
    queryKey: key, queryFn: () => call("GET", `${props.base}/audiences/${props.audienceId}/members`),
  });
  const [pick, setPick] = useState<string>("");
  const memberIds = new Set((members.data?.members ?? []).map((m) => m.customerId));
  const add = useAction(props, (customerId: number) => call("POST", `${props.base}/audiences/${props.audienceId}/members`, { customerId }),
    "Added", [key, [props.base, "audiences"]]);
  const addAll = useAction(props, async () => {
    for (const c of props.customers) if (!memberIds.has(c.id) && c.status === "active") {
      await call("POST", `${props.base}/audiences/${props.audienceId}/members`, { customerId: c.id });
    }
  }, "All customers added", [key, [props.base, "audiences"]]);
  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Select value={pick} onValueChange={setPick}>
          <SelectTrigger className="w-56"><SelectValue placeholder="Choose a customer" /></SelectTrigger>
          <SelectContent>
            {props.customers.filter((c) => !memberIds.has(c.id)).map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name || c.phone || `Customer ${c.id}`}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" disabled={!pick || add.isPending} onClick={() => add.mutate(Number(pick), { onSuccess: () => setPick("") })}>Add</Button>
        <Button size="sm" variant="outline" disabled={addAll.isPending} onClick={() => addAll.mutate(undefined as never)}>Add all customers</Button>
      </div>
      <ul className="text-sm text-muted-foreground">
        {(members.data?.members ?? []).map((m) => <li key={m.customerId}>{m.name || m.phone || `Customer ${m.customerId}`}</li>)}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- campaigns
function useApprovedVersions(props: SectionProps, category?: string) {
  const templates = useQuery<{ templates: Template[] }>({ queryKey: [props.base, "templates"], queryFn: () => call("GET", `${props.base}/templates`), refetchOnMount: "always" });
  const relevant = (templates.data?.templates ?? []).filter((t) => !category || t.category === category);
  const versions = useQuery<Array<TemplateVersion & { templateName: string; category: string }>>({
    queryKey: [props.base, "approved-versions", category, relevant.map((t) => t.id).join(",")],
    enabled: templates.isSuccess,
    refetchOnMount: "always",
    queryFn: async () => {
      const out: Array<TemplateVersion & { templateName: string; category: string }> = [];
      for (const t of relevant) {
        const res = await call<{ versions: TemplateVersion[] }>("GET", `${props.base}/templates/${t.id}/versions`);
        for (const v of res.versions) if (v.status === "approved") out.push({ ...v, templateName: t.name, category: t.category });
      }
      return out;
    },
  });
  return versions.data ?? [];
}

function CampaignsSection(props: SectionProps) {
  const key = [props.v1, "campaigns"];
  const campaigns = useQuery<{ campaigns: Campaign[] }>({
    queryKey: key, queryFn: () => call("GET", `${props.v1}/campaigns`), refetchOnMount: "always", refetchInterval: 15000,
  });
  const audiences = useQuery<{ audiences: Audience[] }>({ queryKey: [props.base, "audiences"], queryFn: () => call("GET", `${props.base}/audiences`) });
  const [name, setName] = useState("");
  const [category, setCategory] = useState("marketing");
  const [versionId, setVersionId] = useState("");
  const [audienceId, setAudienceId] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const versions = useApprovedVersions(props, category);

  const create = useAction(props, async () => {
    const created = await call<any>("POST", `${props.v1}/campaigns`, { name: name.trim(), category });
    const campaignId = created.campaign?.id ?? created.id;
    await call("PATCH", `${props.v1}/campaigns/${campaignId}`, { templateVersionId: Number(versionId), audienceId: Number(audienceId) });
    await call("POST", `${props.base}/approvals`, { resourceType: "campaign", resourceId: campaignId });
  }, "Campaign sent for approval", [key, [props.base, "approvals"]]);

  return (
    <div className="grid lg:grid-cols-[360px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">New campaign</CardTitle><CardDescription>Send one approved template to an audience.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div><Label htmlFor="camp-name">Name</Label><Input id="camp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Diwali offer" /></div>
          <div><Label>Type</Label>
            <Select value={category} onValueChange={(v) => { setCategory(v); setVersionId(""); }}>
              <SelectTrigger aria-label="Campaign type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="marketing">{CATEGORY_LABEL.marketing}</SelectItem>
                <SelectItem value="utility">{CATEGORY_LABEL.utility}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Approved template</Label>
            <Select value={versionId} onValueChange={setVersionId}>
              <SelectTrigger aria-label="Approved template"><SelectValue placeholder={versions.length ? "Choose" : "No approved templates of this type"} /></SelectTrigger>
              <SelectContent>{versions.map((v) => <SelectItem key={v.id} value={String(v.id)}>{v.templateName} (v{v.versionNumber})</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label>Audience</Label>
            <Select value={audienceId} onValueChange={setAudienceId}>
              <SelectTrigger aria-label="Audience"><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{(audiences.data?.audiences ?? []).map((a) => <SelectItem key={a.id} value={String(a.id)}>{a.name} ({a.memberCount ?? 0})</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Button className="w-full" disabled={create.isPending || !name.trim() || !versionId || !audienceId}
            onClick={() => create.mutate(undefined as never, { onSuccess: () => { setName(""); setVersionId(""); setAudienceId(""); } })} data-testid="button-create-campaign">
            {create.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}Save and send for approval
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Campaigns</CardTitle></CardHeader>
        <CardContent>
          {(campaigns.data?.campaigns ?? []).length === 0 ? <Empty>No campaigns yet.</Empty> : (
            <ul className="divide-y">
              {campaigns.data!.campaigns.map((c) => (
                <li key={c.id} className="py-2">
                  <button className="w-full flex items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === c.id ? null : c.id)} aria-expanded={openId === c.id}>
                    <span className="font-medium">{c.name}</span>{statusBadge(c.status)}
                  </button>
                  {openId === c.id && <CampaignDetail {...props} campaign={c} />}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function CampaignDetail(props: SectionProps & { campaign: Campaign }) {
  const c = props.campaign;
  const detailKey = [props.v1, "campaigns", c.id];
  const detail = useQuery<any>({ queryKey: detailKey, queryFn: () => call("GET", `${props.v1}/campaigns/${c.id}`), refetchOnMount: "always", refetchInterval: 15000 });
  const preflight = useQuery<any>({
    queryKey: [...detailKey, "preflight"],
    queryFn: () => call("GET", `${props.v1}/campaigns/${c.id}/preflight`),
    enabled: c.status === "draft" || c.status === "scheduled",
    refetchOnMount: "always",
  });
  const run = useAction(props, () => call("POST", `${props.v1}/campaigns/${c.id}/execute`, {}), "Campaign sent", [[props.v1, "campaigns"], detailKey]);
  const report = detail.data?.report ?? detail.data?.campaign?.report;
  const pf = preflight.data?.preflight;
  const count = (m: any) => (typeof m?.count === "number" ? m.count : "—");

  return (
    <div className="mt-2 space-y-3 text-sm">
      {pf && (
        <div className="rounded-md border p-3 space-y-1">
          <p>Audience: {pf.audience.size} · will receive: <strong>{pf.eligibility.eligibleCount}</strong></p>
          <p className="text-muted-foreground">Cost about {(pf.billing.estimatedCostPaise / 100).toFixed(2)} ₹ · balance {(pf.billing.availableBalancePaise / 100).toFixed(2)} ₹</p>
          {!pf.readiness.ready && <p className="text-destructive">Not ready: {pf.readiness.reasons.join(", ")}</p>}
          <Button size="sm" disabled={!pf.readiness.ready || run.isPending} onClick={() => run.mutate(undefined as never)} data-testid={`button-run-campaign-${c.id}`}>
            {run.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Send className="w-4 h-4 mr-1" />}Send now
          </Button>
        </div>
      )}
      {report && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {[
            ["Sent", report.sent], ["Delivered", count(report.delivery?.delivered)], ["Read", count(report.delivery?.read)],
            ["Skipped", report.skipped], ["Cost ₹", ((report.cost?.totalChargedPaise ?? 0) / 100).toFixed(2)],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-md bg-muted/40 p-2 text-center">
              <div className="text-lg font-semibold">{value as React.ReactNode}</div><div className="text-xs text-muted-foreground">{label}</div>
            </div>
          ))}
        </div>
      )}
      {report?.skippedByReason && Object.keys(report.skippedByReason).length > 0 && (
        <p className="text-xs text-muted-foreground">Skipped: {Object.entries(report.skippedByReason).map(([k, v]) => `${String(k).replace(/_/g, " ")} (${v})`).join(", ")}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- codes
function CodesSection(props: SectionProps & { customers: Customer[] }) {
  const key = [props.v1, "otp"];
  const challenges = useQuery<{ challenges: Array<{ id: number; customerId: number; channel: string; purpose: string; status: string; createdAt: string }> }>({
    queryKey: key, queryFn: () => call("GET", `${props.v1}/otp/challenges`),
  });
  const [customerId, setCustomerId] = useState("");
  const [verifyFor, setVerifyFor] = useState<number | null>(null);
  const [code, setCode] = useState("");
  const send = useAction(props, () => call("POST", `${props.v1}/otp/challenges`, { customerId: Number(customerId), purpose: "verify_phone" }), "Code sent to the customer's NeuraTalk app", [key]);
  const verify = useAction(props, () => call("POST", `${props.v1}/otp/challenges/${verifyFor}/verify`, { code: code.trim() }), "Code is correct", [key]);
  const nameOf = useMemo(() => new Map(props.customers.map((c) => [c.id, c.name || c.phone || `Customer ${c.id}`])), [props.customers]);
  const connected = props.customers.filter((c) => c.linkedUserId);

  return (
    <div className="grid lg:grid-cols-[360px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Send a verification code</CardTitle>
          <CardDescription>For your own website or app, use the API (API &amp; SDK tab). This is for testing or helping a customer at the counter.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <Select value={customerId} onValueChange={setCustomerId}>
            <SelectTrigger aria-label="Customer"><SelectValue placeholder={connected.length ? "Choose a customer" : "No customers on NeuraTalk yet"} /></SelectTrigger>
            <SelectContent>{connected.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name || c.phone}</SelectItem>)}</SelectContent>
          </Select>
          <Button className="w-full" disabled={!customerId || send.isPending} onClick={() => send.mutate(undefined as never)} data-testid="button-send-code">
            {send.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <KeyRound className="w-4 h-4 mr-2" />}Send code
          </Button>
          <p className="text-xs text-muted-foreground">You never see the code — only the customer does, in their app. Ask them to read it to you, then check it here.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Recent codes</CardTitle></CardHeader>
        <CardContent>
          {(challenges.data?.challenges ?? []).length === 0 ? <Empty>No codes sent yet.</Empty> : (
            <ul className="divide-y">
              {[...challenges.data!.challenges].reverse().slice(0, 20).map((ch) => (
                <li key={ch.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span>{nameOf.get(ch.customerId) ?? `Customer ${ch.customerId}`} <span className="text-xs text-muted-foreground">· {new Date(ch.createdAt).toLocaleString()}</span></span>
                  <span className="flex items-center gap-2">
                    {statusBadge(ch.status)}
                    {ch.status === "pending" && (verifyFor === ch.id ? (
                      <>
                        <Input aria-label="Code" className="w-28 h-8" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />
                        <Button size="sm" disabled={code.trim().length < 4 || verify.isPending} onClick={() => verify.mutate(undefined as never, { onSettled: () => setCode("") })}>Check</Button>
                      </>
                    ) : <Button size="sm" variant="outline" onClick={() => { setVerifyFor(ch.id); setCode(""); }}>Check code</Button>)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- profile & link
interface ChatSettings {
  listed: boolean;
  greeting: { enabled: boolean; text: string };
  away: { enabled: boolean; text: string; hours: Record<string, { open: string; close: string }>; timezone: string };
  quickReplies: Array<{ shortcut: string; text: string }>;
  iceBreakers?: string[];
  commands?: Array<{ command: string; hint: string }>;
  callbackPermission?: boolean;
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function ProfileSection(props: SectionProps & { businessId: number }) {
  const key = [props.base, "messaging-settings"];
  const settingsQuery = useQuery<{ settings: ChatSettings }>({ queryKey: key, queryFn: () => call("GET", `${props.base}/messaging-settings`) });
  const profileQuery = useQuery<{ business: { slug: string; name: string } }>({
    queryKey: ["/api/messaging/business", props.businessId, "profile"],
    queryFn: () => call("GET", `/api/messaging/business/${props.businessId}/profile`),
    retry: false,
  });
  const [draft, setDraft] = useState<ChatSettings | null>(null);
  useEffect(() => { if (settingsQuery.data && !draft) setDraft(settingsQuery.data.settings); }, [settingsQuery.data, draft]);
  const save = useAction(props, (next: ChatSettings) => call("PUT", `${props.base}/messaging-settings`, next), "Saved", [key]);

  const slug = profileQuery.data?.business.slug;
  const link = slug ? `${window.location.origin}/b/${slug}` : null;
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!link) return;
    QRCode.toDataURL(link, { width: 480, margin: 1 }).then(setQr).catch(() => setQr(null));
  }, [link]);
  const [shortcut, setShortcut] = useState("");
  const [replyText, setReplyText] = useState("");
  const [iceText, setIceText] = useState("");
  const [cmdName, setCmdName] = useState("");
  const [cmdHint, setCmdHint] = useState("");

  if (!draft) return <Loader2 className="w-5 h-5 animate-spin mx-auto" />;
  const update = (patch: Partial<ChatSettings>) => setDraft({ ...draft, ...patch });

  return (
    <div className="grid lg:grid-cols-[340px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Your chat link</CardTitle>
          <CardDescription>Customers open it (or scan the QR code at your counter) to chat with you in NeuraTalk.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {!profileQuery.data ? (
            <p className="text-sm text-muted-foreground">Your link becomes active once your company is approved.</p>
          ) : (
            <>
              {qr && <img src={qr} alt={`QR code for ${link}`} className="w-48 h-48 mx-auto rounded-md bg-white p-2" data-testid="img-chat-qr" />}
              <div className="flex gap-2">
                <Input readOnly value={link ?? ""} aria-label="Chat link" data-testid="input-chat-link" />
                <Button size="icon" variant="outline" aria-label="Copy link" onClick={() => { void navigator.clipboard?.writeText(link ?? ""); props.toast({ title: "Link copied" }); }}>
                  <Copy className="w-4 h-4" />
                </Button>
              </div>
              {qr && <a href={qr} download={`${slug}-chat-qr.png`} className="text-sm text-primary underline">Download QR code</a>}
            </>
          )}
          <label className="flex items-center justify-between gap-2 pt-2 text-sm">
            <span>Show my business in NeuraTalk search</span>
            <Switch checked={draft.listed} onCheckedChange={(v) => update({ listed: v })} aria-label="Show in search" />
          </label>
          <label className="flex items-center justify-between gap-2 text-sm">
            <span>A customer who calls us may be called back for 7 days<span className="block text-xs text-muted-foreground">Otherwise you ask for call permission in the chat first.</span></span>
            <Switch checked={draft.callbackPermission === true} onCheckedChange={(v) => update({ callbackPermission: v })} aria-label="Call back customers who called us" data-testid="switch-callback-permission" />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Automatic replies</CardTitle></CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <label className="flex items-center justify-between gap-2 text-sm font-medium">
              Greeting — sent when a customer messages you for the first time
              <Switch checked={draft.greeting.enabled} onCheckedChange={(v) => update({ greeting: { ...draft.greeting, enabled: v } })} aria-label="Greeting message" />
            </label>
            <Textarea rows={2} value={draft.greeting.text} onChange={(e) => update({ greeting: { ...draft.greeting, text: e.target.value } })} placeholder="Welcome to our shop! How can we help you?" aria-label="Greeting text" />
          </div>

          <div className="space-y-2">
            <label className="flex items-center justify-between gap-2 text-sm font-medium">
              Away message — sent outside your opening hours
              <Switch checked={draft.away.enabled} onCheckedChange={(v) => update({ away: { ...draft.away, enabled: v } })} aria-label="Away message" />
            </label>
            <Textarea rows={2} value={draft.away.text} onChange={(e) => update({ away: { ...draft.away, text: e.target.value } })} placeholder="We are closed now. We will reply when we open at 9 AM." aria-label="Away text" />
            <div className="grid sm:grid-cols-2 gap-2">
              {DAYS.map((day, i) => {
                const hours = draft.away.hours[String(i)];
                return (
                  <div key={day} className="flex items-center gap-2 text-sm">
                    <Switch
                      checked={!!hours}
                      aria-label={`Open on ${day}`}
                      onCheckedChange={(open) => {
                        const next = { ...draft.away.hours };
                        if (open) next[String(i)] = { open: "09:00", close: "18:00" }; else delete next[String(i)];
                        update({ away: { ...draft.away, hours: next } });
                      }}
                    />
                    <span className="w-9">{day}</span>
                    {hours ? (
                      <>
                        <Input type="time" className="h-8 w-[6.5rem]" value={hours.open} aria-label={`${day} opens`}
                          onChange={(e) => update({ away: { ...draft.away, hours: { ...draft.away.hours, [String(i)]: { ...hours, open: e.target.value } } } })} />
                        <span>–</span>
                        <Input type="time" className="h-8 w-[6.5rem]" value={hours.close} aria-label={`${day} closes`}
                          onChange={(e) => update({ away: { ...draft.away, hours: { ...draft.away.hours, [String(i)]: { ...hours, close: e.target.value } } } })} />
                      </>
                    ) : <span className="text-muted-foreground">Closed</span>}
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">No days set = always open. Times are India time.</p>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium">Quick replies — your team types "/" in the Inbox to use them</p>
            <ul className="space-y-1">
              {draft.quickReplies.map((q, i) => (
                <li key={`${q.shortcut}-${i}`} className="flex items-start justify-between gap-2 rounded-md bg-muted/40 p-2 text-sm">
                  <span><strong>/{q.shortcut}</strong> — {q.text}</span>
                  <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Remove /${q.shortcut}`}
                    onClick={() => update({ quickReplies: draft.quickReplies.filter((_, j) => j !== i) })}><Trash2 className="w-3.5 h-3.5" /></Button>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Input className="w-32" placeholder="shortcut" value={shortcut} onChange={(e) => setShortcut(e.target.value.replace(/[^a-z0-9_-]/gi, "").toLowerCase())} aria-label="Quick reply shortcut" />
              <Input className="flex-1 min-w-[12rem]" placeholder="Reply text" value={replyText} onChange={(e) => setReplyText(e.target.value)} aria-label="Quick reply text" />
              <Button variant="outline" disabled={!shortcut || !replyText.trim()}
                onClick={() => { update({ quickReplies: [...draft.quickReplies, { shortcut, text: replyText.trim() }] }); setShortcut(""); setReplyText(""); }}>Add</Button>
            </div>
          </div>

          <div className="space-y-2" data-testid="ice-breakers">
            <p className="text-sm font-medium">Ice breakers — up to 4 questions customers can tap when they first open your chat</p>
            <ul className="space-y-1">
              {(draft.iceBreakers ?? []).map((q, i) => (
                <li key={`${q}-${i}`} className="flex items-center justify-between gap-2 rounded-md bg-muted/40 p-2 text-sm">
                  <span>{q}</span>
                  <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Remove ${q}`}
                    onClick={() => update({ iceBreakers: (draft.iceBreakers ?? []).filter((_, j) => j !== i) })}><Trash2 className="w-3.5 h-3.5" /></Button>
                </li>
              ))}
            </ul>
            {(draft.iceBreakers ?? []).length < 4 && (
              <div className="flex flex-wrap gap-2">
                <Input className="flex-1 min-w-[12rem]" maxLength={80} placeholder="e.g. What are your timings?" value={iceText} onChange={(e) => setIceText(e.target.value)} aria-label="Ice breaker" data-testid="input-ice-breaker" />
                <Button variant="outline" disabled={!iceText.trim()} onClick={() => { update({ iceBreakers: [...(draft.iceBreakers ?? []), iceText.trim()] }); setIceText(""); }}>Add</Button>
              </div>
            )}
          </div>

          <div className="space-y-2" data-testid="chat-commands">
            <p className="text-sm font-medium">Commands — customers type "/" in your chat to see them (up to 30). Add a keyword bot to answer each.</p>
            <ul className="space-y-1">
              {(draft.commands ?? []).map((c, i) => (
                <li key={`${c.command}-${i}`} className="flex items-start justify-between gap-2 rounded-md bg-muted/40 p-2 text-sm">
                  <span><strong>/{c.command}</strong> — {c.hint}</span>
                  <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Remove /${c.command}`}
                    onClick={() => update({ commands: (draft.commands ?? []).filter((_, j) => j !== i) })}><Trash2 className="w-3.5 h-3.5" /></Button>
                </li>
              ))}
            </ul>
            {(draft.commands ?? []).length < 30 && (
              <div className="flex flex-wrap gap-2">
                <Input className="w-32" maxLength={32} placeholder="menu" value={cmdName} onChange={(e) => setCmdName(e.target.value.replace(/[^a-z0-9_]/gi, "").toLowerCase())} aria-label="Command name" data-testid="input-command-name" />
                <Input className="flex-1 min-w-[12rem]" maxLength={256} placeholder="What it does, e.g. See today's menu" value={cmdHint} onChange={(e) => setCmdHint(e.target.value)} aria-label="Command hint" />
                <Button variant="outline" disabled={!cmdName || !cmdHint.trim()}
                  onClick={() => { update({ commands: [...(draft.commands ?? []), { command: cmdName, hint: cmdHint.trim() }] }); setCmdName(""); setCmdHint(""); }}>Add</Button>
              </div>
            )}
          </div>

          <Button onClick={() => save.mutate(draft)} disabled={save.isPending} data-testid="button-save-chat-settings">
            {save.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-2" />}Save
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- catalog
interface CatalogRow {
  id: number; name: string; description: string | null; pricePaise: number | null; imageUrl: string | null; isAvailable: boolean;
  salePricePaise: number | null; itemCode: string | null; link: string | null; collection: string | null;
}

const paiseToText = (p: number | null | undefined) => (p == null ? "" : String(p / 100));

function CatalogSection(props: SectionProps) {
  const key = [props.base, "catalog"];
  const items = useQuery<{ items: CatalogRow[] }>({ queryKey: key, queryFn: () => call("GET", `${props.base}/catalog`) });
  // Same fields as WhatsApp's catalog: price, sale price, item code, link, collection, photo.
  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [sale, setSale] = useState("");
  const [code, setCode] = useState("");
  const [link, setLink] = useState("");
  const [collection, setCollection] = useState("");
  const [description, setDescription] = useState("");
  const [imagePath, setImagePath] = useState<string | null>(null);
  const [imageChanged, setImageChanged] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { uploadFile, isUploading } = useUpload();
  const reset = () => { setEditingId(null); setName(""); setPrice(""); setSale(""); setCode(""); setLink(""); setCollection(""); setDescription(""); setImagePath(null); setImageChanged(false); };
  const edit = (row: CatalogRow) => {
    setEditingId(row.id); setName(row.name); setPrice(paiseToText(row.pricePaise)); setSale(paiseToText(row.salePricePaise));
    setCode(row.itemCode ?? ""); setLink(row.link ?? ""); setCollection(row.collection ?? ""); setDescription(row.description ?? "");
    setImagePath(row.imageUrl); setImageChanged(false);
  };
  const body = () => ({
    name: name.trim(),
    description: description.trim() || null,
    pricePaise: price.trim() ? Math.round(Number(price) * 100) : null,
    salePricePaise: sale.trim() ? Math.round(Number(sale) * 100) : null,
    itemCode: code.trim() || null,
    link: link.trim() ? (/^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`) : null,
    collection: collection.trim() || null,
    ...(editingId == null || imageChanged ? { imageUrl: imagePath } : {}),
  });
  const save = useAction(props, () => (editingId == null ? call("POST", `${props.base}/catalog`, body()) : call("PATCH", `${props.base}/catalog/${editingId}`, body())),
    "Catalog saved", [key]);
  const toggle = useAction(props, (row: CatalogRow) => call("PATCH", `${props.base}/catalog/${row.id}`, { isAvailable: !row.isAvailable }), "Updated", [key]);
  const remove = useAction(props, (id: number) => call("DELETE", `${props.base}/catalog/${id}`), "Removed", [key]);
  const num = (t: string) => !t.trim() || (Number.isFinite(Number(t)) && Number(t) >= 0);
  const saleProblem = sale.trim() && !price.trim() ? "Add the price before a sale price"
    : sale.trim() && Number(sale) >= Number(price) ? "The sale price must be lower than the price" : null;
  const valid = Boolean(name.trim()) && num(price) && num(sale) && !saleProblem;

  return (
    <div className="grid lg:grid-cols-[340px_1fr] gap-4">
      <Card>
        <CardHeader><CardTitle className="text-base">{editingId == null ? "Add a product or service" : "Edit item"}</CardTitle>
          <CardDescription>Customers see your catalog in your chat and can order or ask about any item. The same catalog as in the NeuraTalk Business app.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div><Label htmlFor="cat-name">Name</Label><Input id="cat-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><Label htmlFor="cat-price">Price (₹)</Label><Input id="cat-price" inputMode="decimal" placeholder="On request" value={price} onChange={(e) => setPrice(e.target.value)} /></div>
            <div><Label htmlFor="cat-sale">Sale price (₹)</Label><Input id="cat-sale" inputMode="decimal" placeholder="Optional" value={sale} onChange={(e) => setSale(e.target.value)} data-testid="input-catalog-sale" /></div>
          </div>
          {saleProblem && <p className="text-xs text-destructive">{saleProblem}</p>}
          <div><Label htmlFor="cat-desc">Description</Label><Textarea id="cat-desc" rows={2} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><Label htmlFor="cat-code">Item code</Label><Input id="cat-code" maxLength={64} placeholder="SAR-102" value={code} onChange={(e) => setCode(e.target.value)} data-testid="input-catalog-code" /></div>
            <div><Label htmlFor="cat-coll">Collection</Label><Input id="cat-coll" maxLength={40} placeholder="Sarees" value={collection} onChange={(e) => setCollection(e.target.value)} /></div>
          </div>
          <div><Label htmlFor="cat-link">Link</Label><Input id="cat-link" inputMode="url" maxLength={500} placeholder="yourshop.in/saree-102" value={link} onChange={(e) => setLink(e.target.value)} data-testid="input-catalog-link" /></div>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              const upload = await uploadFile(file);
              if (upload) { setImagePath(upload.objectPath); setImageChanged(true); }
            }} />
          <Button variant="outline" className="w-full" onClick={() => fileRef.current?.click()} disabled={isUploading}>
            {isUploading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ImagePlus className="w-4 h-4 mr-2" />}{imagePath ? "Photo added — change" : "Add a photo"}
          </Button>
          <div className="flex gap-2">
            {editingId != null && <Button variant="ghost" onClick={reset}>Cancel</Button>}
            <Button className="flex-1" disabled={!valid || save.isPending}
              onClick={() => save.mutate(undefined as never, { onSuccess: reset })} data-testid="button-add-catalog-item">
              <Plus className="w-4 h-4 mr-2" />{editingId == null ? "Add to catalog" : "Save changes"}
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Catalog ({items.data?.items.length ?? 0})</CardTitle>
          <CardDescription>Click an item to edit it.</CardDescription></CardHeader>
        <CardContent>
          {(items.data?.items ?? []).length === 0 ? <Empty>No items yet.</Empty> : (
            <ul className="divide-y">
              {items.data!.items.map((row) => (
                <li key={row.id} className={cn("py-2 flex items-center gap-3", editingId === row.id && "bg-primary/5 rounded-md")}>
                  <button type="button" className="flex items-center gap-3 min-w-0 flex-1 text-left" onClick={() => edit(row)} data-testid={`catalog-edit-${row.id}`}>
                    {row.imageUrl ? <img src={row.imageUrl} alt="" className="w-12 h-12 rounded-md object-cover" /> : <div className="w-12 h-12 rounded-md bg-muted" />}
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{row.name}</p>
                      <p className="text-sm text-muted-foreground flex flex-wrap gap-x-2">
                        <PriceTag item={row} />
                        {row.itemCode && <span>#{row.itemCode}</span>}
                        {row.collection && <span>· {row.collection}</span>}
                      </p>
                    </div>
                  </button>
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    {row.isAvailable ? "Shown" : "Hidden"}
                    <Switch checked={row.isAvailable} onCheckedChange={() => toggle.mutate(row)} aria-label={`Show ${row.name}`} />
                  </label>
                  <ConfirmAction title="Remove this?" description="It is removed from your business tools." confirmLabel="Remove" onConfirm={() => remove.mutate(row.id)}><Button size="icon" variant="ghost" aria-label={`Remove ${row.name}`}><Trash2 className="w-4 h-4" /></Button></ConfirmAction>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}