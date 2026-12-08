import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
  ArrowLeft, BadgeCheck, Check, Copy, FileText, ImagePlus, Info, Link2, Loader2, Paperclip, Plus, RefreshCw, Send, ShieldAlert, Trash2, UserMinus, Users, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";
import { useUpload } from "@/hooks/use-upload";
import { useAuthedObjectUrl } from "@/lib/authed-media";
import { cn } from "@/lib/utils";

/**
 * Business groups on the web dashboard (WhatsApp Groups API): a verified business
 * makes a group, shares its invite link, and chats with up to 8 customers.
 * People join only by the link (optionally after the business approves them).
 * Same groups as the Business app's Groups tab and the Business API's /groups.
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

interface GroupRow { id: number; subject: string; iconUrl?: string | null; totalParticipantCount: number; pendingJoinRequests: number; suspended: boolean; joinApprovalMode: string; lastMessageAt: string | null }
interface Person { userId: number; name: string; phone: string | null; avatarUrl?: string | null; joinedAt?: string }
interface GroupInfo {
  id: number; subject: string; description: string | null; iconUrl: string | null; joinApprovalMode: "auto_approve" | "approval_required";
  suspended: boolean; totalParticipantCount: number; maxParticipants: number; participants: Person[];
  joinRequests: Array<Person & { id: number; createdAt: string }>; inviteLink: { url: string; joins: number } | null;
}
interface GroupMessage {
  id: number; senderId: number; messageType: string; originalContent: string; displayContent: string; createdAt: string;
  attachmentUrl: string | null; attachmentMime: string | null; attachmentTitle: string | null;
  sender: { id: number; username: string; isBusiness?: boolean } | null; sentByAgent?: { id: number; name: string | null } | null;
}

const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "G";
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
// One colour per person, like WhatsApp group sender names.
const NAME_COLOURS = ["text-rose-600", "text-sky-600", "text-amber-600", "text-violet-600", "text-emerald-700", "text-fuchsia-600", "text-cyan-700", "text-orange-600"];

function GroupAvatar({ subject, iconUrl, size = 40 }: { subject: string; iconUrl?: string | null; size?: number }) {
  const { url } = useAuthedObjectUrl(iconUrl ?? null, !!iconUrl);
  return url
    ? <img src={url} alt="" className="rounded-full object-cover shrink-0" style={{ width: size, height: size }} />
    : <div className="rounded-full bg-primary/15 text-primary flex items-center justify-center font-semibold shrink-0" style={{ width: size, height: size, fontSize: size / 2.6 }}>{initials(subject)}</div>;
}

function Attachment({ m }: { m: GroupMessage }) {
  const { url } = useAuthedObjectUrl(m.attachmentUrl);
  if (!m.attachmentUrl) return null;
  if ((m.attachmentMime ?? "").startsWith("image/")) {
    return url ? <a href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt={m.attachmentTitle ?? "Photo"} className="rounded-md max-h-60 mb-1" /></a> : <Loader2 className="w-4 h-4 animate-spin" />;
  }
  if ((m.attachmentMime ?? "").startsWith("video/")) return url ? <video src={url} controls className="rounded-md max-h-60 mb-1" /> : <Loader2 className="w-4 h-4 animate-spin" />;
  return <a href={url ?? undefined} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-md border bg-background/60 px-2 py-1.5 mb-1 text-sm"><FileText className="w-4 h-4" />{m.attachmentTitle ?? "File"}</a>;
}

export default function GroupsSection({ base }: { base: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery<{ groups: GroupRow[]; canCreate: boolean; maxParticipants: number }>({
    queryKey: [base, "groups"], queryFn: () => call("GET", `${base}/groups`), refetchInterval: 10_000,
  });
  const groups = list.data?.groups ?? [];

  return (
    <Card className="overflow-hidden" data-testid="groups-section">
      <div className="grid md:grid-cols-[320px_1fr] h-[70vh] min-h-[480px]">
        <div className={cn("border-r flex flex-col min-h-0", openId != null && "hidden md:flex")}>
          <div className="flex items-center justify-between px-3 py-2 border-b">
            <p className="font-semibold">Groups</p>
            <Button size="sm" onClick={() => setCreating(true)} disabled={!list.data?.canCreate} data-testid="button-new-group"><Plus className="w-4 h-4 mr-1" />New group</Button>
          </div>
          {list.data && !list.data.canCreate && (
            <p className="text-xs text-muted-foreground px-3 py-2 border-b bg-muted/40" data-testid="groups-need-verification">
              <BadgeCheck className="w-3.5 h-3.5 inline mr-1 text-primary" />Groups are for verified businesses. Get the blue tick in Settings → Verification.
            </p>
          )}
          <div className="flex-1 overflow-y-auto">
            {list.isLoading ? <Loader2 className="w-5 h-5 animate-spin m-6" /> : groups.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground space-y-2">
                <Users className="w-8 h-8 mx-auto opacity-50" />
                <p>No groups yet.</p>
                <p className="text-xs">Make a group for your regular customers (up to {list.data?.maxParticipants ?? 8} people). They join with a link.</p>
              </div>
            ) : groups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setOpenId(g.id)}
                className={cn("w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/60 border-b border-border/50", openId === g.id && "bg-muted")}
                data-testid={`group-row-${g.id}`}
              >
                <GroupAvatar subject={g.subject} iconUrl={g.iconUrl} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="font-medium truncate">{g.subject}</span>
                    {g.suspended && <Badge variant="destructive" className="text-[10px] px-1.5 py-0">Suspended</Badge>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{g.totalParticipantCount} of {list.data?.maxParticipants ?? 8} people{g.lastMessageAt ? ` · ${time(g.lastMessageAt)}` : ""}</span>
                </span>
                {g.pendingJoinRequests > 0 && <Badge className="shrink-0" data-testid={`group-requests-${g.id}`}>{g.pendingJoinRequests}</Badge>}
              </button>
            ))}
          </div>
        </div>
        <div className={cn("min-h-0 flex flex-col", openId == null && "hidden md:flex")}>
          {openId == null
            ? <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground p-6 text-center bg-muted/30">Pick a group to chat, or make a new one.</div>
            : <GroupChat key={openId} base={base} groupId={openId} onBack={() => setOpenId(null)} onDeleted={() => { setOpenId(null); void queryClient.invalidateQueries({ queryKey: [base, "groups"] }); }} />}
        </div>
      </div>
      <NewGroupDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreate={async (body) => {
          const r = await call<{ group: GroupInfo }>("POST", `${base}/groups`, body);
          toast({ title: "Group created", description: "Share the invite link so customers can join." });
          await queryClient.invalidateQueries({ queryKey: [base, "groups"] });
          setCreating(false);
          setOpenId(r.group.id);
        }}
      />
    </Card>
  );
}

function NewGroupDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (b: { subject: string; description?: string; joinApprovalMode: string }) => Promise<void> }) {
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [approval, setApproval] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setSubject(""); setDescription(""); setApproval(false); setError(null); } }, [open]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" data-testid="new-group-dialog">
        <DialogHeader><DialogTitle>New group</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label htmlFor="grp-subject">Group name</Label><Input id="grp-subject" maxLength={128} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="VIP customers" data-testid="input-group-subject" /></div>
          <div><Label htmlFor="grp-desc">Description (optional)</Label><Textarea id="grp-desc" rows={3} maxLength={2048} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="New arrivals first, every Friday" /></div>
          <label className="flex items-start justify-between gap-3 text-sm">
            <span><span className="font-medium">Approve new members</span><span className="block text-xs text-muted-foreground">People who open the link ask to join; you let them in.</span></span>
            <Switch checked={approval} onCheckedChange={setApproval} data-testid="switch-group-approval" />
          </label>
          <p className="text-xs text-muted-foreground">Up to 8 customers. You can't add people yourself: they join with the group's invite link.</p>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!subject.trim() || busy}
            onClick={async () => {
              setBusy(true); setError(null);
              try { await onCreate({ subject: subject.trim(), ...(description.trim() ? { description: description.trim() } : {}), joinApprovalMode: approval ? "approval_required" : "auto_approve" }); }
              catch (e) { setError((e as Error).message); }
              finally { setBusy(false); }
            }}
            data-testid="button-create-group"
          >
            {busy && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GroupChat({ base, groupId, onBack, onDeleted }: { base: string; groupId: number; onBack: () => void; onDeleted: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const infoKey = [base, "groups", groupId];
  const msgKey = [base, "groups", groupId, "messages"];
  const info = useQuery<{ group: GroupInfo }>({ queryKey: infoKey, queryFn: () => call("GET", `${base}/groups/${groupId}`), refetchInterval: 10_000 });
  const messages = useQuery<{ messages: GroupMessage[] }>({ queryKey: msgKey, queryFn: () => call("GET", `${base}/groups/${groupId}/messages`), refetchInterval: 4_000 });
  const [text, setText] = useState("");
  const [infoOpen, setInfoOpen] = useState(false);
  const { uploadFile, isUploading } = useUpload();
  const fileRef = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const g = info.data?.group;
  const colourOf = (id: number) => NAME_COLOURS[id % NAME_COLOURS.length];
  const messageCount = messages.data?.messages.length;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
    // Someone new usually writes soon after joining: refresh the header and the list counts.
    if (messageCount !== undefined) {
      void queryClient.invalidateQueries({ queryKey: infoKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: [base, "groups"], exact: true });
    }
  }, [messageCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useMutation({
    mutationFn: (body: Record<string, unknown>) => call("POST", `${base}/groups/${groupId}/messages`, body),
    onSuccess: () => { setText(""); void queryClient.invalidateQueries({ queryKey: msgKey }); },
    onError: (e: Error) => toast({ title: "Not sent", description: e.message, variant: "destructive" }),
  });

  return (
    <>
      <div className="flex items-center gap-3 px-3 py-2 border-b">
        <Button variant="ghost" size="icon" className="md:hidden" onClick={onBack} aria-label="Back to groups"><ArrowLeft className="w-4 h-4" /></Button>
        <button type="button" className="flex items-center gap-3 min-w-0 flex-1 text-left" onClick={() => setInfoOpen(true)} data-testid="button-group-info">
          <GroupAvatar subject={g?.subject ?? ""} iconUrl={g?.iconUrl} />
          <span className="min-w-0">
            <span className="block font-semibold truncate">{g?.subject ?? "…"}</span>
            <span className="block text-xs text-muted-foreground truncate">
              {g ? (g.participants.length ? `You, ${g.participants.map((p) => p.name).join(", ")}` : "Only you. Share the invite link.") : ""}
            </span>
          </span>
        </button>
        {(g?.joinRequests.length ?? 0) > 0 && <Badge onClick={() => setInfoOpen(true)} className="cursor-pointer">{g!.joinRequests.length} waiting</Badge>}
        <Button variant="ghost" size="icon" onClick={() => setInfoOpen(true)} aria-label="Group info"><Info className="w-4 h-4" /></Button>
      </div>
      {g?.suspended && (
        <div className="px-3 py-2 text-sm bg-destructive/10 text-destructive flex items-center gap-2" data-testid="group-suspended"><ShieldAlert className="w-4 h-4" />NeuraTalk suspended this group. Nobody can post until it's cleared.</div>
      )}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5 bg-muted/30" data-testid="group-messages">
        {messages.isLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (messages.data?.messages ?? []).length === 0 ? (
          <p className="text-center text-xs text-muted-foreground mt-8">No messages yet. Say hello to your group.</p>
        ) : messages.data!.messages.map((m) => {
          const mine = !!m.sender?.isBusiness;
          return (
            <div key={m.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
              <div className={cn("max-w-[78%] rounded-lg px-2.5 py-1.5 shadow-sm text-sm", mine ? "bg-primary/15" : "bg-card")} data-testid={mine ? "group-message-mine" : "group-message"}>
                {!mine && <p className={cn("text-xs font-semibold mb-0.5", colourOf(m.senderId))}>{m.sender?.username ?? "Member"}</p>}
                <Attachment m={m} />
                {(!m.attachmentUrl || (m.originalContent && m.originalContent !== m.attachmentTitle)) && <p className="whitespace-pre-wrap break-words">{mine ? m.originalContent : m.displayContent}</p>}
                <p className="text-[10px] text-muted-foreground text-right mt-0.5">
                  {mine && m.sentByAgent?.name ? <span data-testid="group-message-agent">{m.sentByAgent.name} · </span> : null}{time(m.createdAt)}
                </p>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      <div className="flex items-end gap-2 p-2 border-t">
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          accept="image/jpeg,image/png,image/webp,video/mp4,application/pdf,.doc,.docx"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (file.size > 16 * 1024 * 1024) { toast({ title: "File too big", description: "Keep it under 16 MB.", variant: "destructive" }); return; }
            const up = await uploadFile(file);
            if (!up) { toast({ title: "Upload failed", variant: "destructive" }); return; }
            send.mutate({ attachmentUrl: up.objectPath, attachmentMime: file.type, attachmentTitle: file.name, attachmentSize: file.size, ...(text.trim() ? { content: text.trim() } : {}) });
          }}
        />
        <Button variant="ghost" size="icon" aria-label="Attach a photo, video or document" disabled={isUploading || g?.suspended} onClick={() => fileRef.current?.click()}>
          {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Paperclip className="w-4 h-4" />}
        </Button>
        <Textarea
          rows={1}
          className="min-h-[40px] max-h-32 resize-none"
          placeholder={g?.suspended ? "This group is suspended" : "Message"}
          value={text}
          disabled={g?.suspended}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (text.trim()) send.mutate({ content: text.trim() }); } }}
          data-testid="input-group-message"
        />
        <Button size="icon" aria-label="Send" disabled={!text.trim() || send.isPending || g?.suspended} onClick={() => send.mutate({ content: text.trim() })} data-testid="button-group-send">
          {send.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </Button>
      </div>
      {g && <GroupInfoSheet base={base} group={g} open={infoOpen} onOpenChange={setInfoOpen} onDeleted={onDeleted} />}
    </>
  );
}

function GroupInfoSheet({ base, group, open, onOpenChange, onDeleted }: { base: string; group: GroupInfo; open: boolean; onOpenChange: (v: boolean) => void; onDeleted: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState(group.subject);
  const [description, setDescription] = useState(group.description ?? "");
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<null | { kind: "delete" } | { kind: "remove"; person: Person } | { kind: "reset" }>(null);
  const { uploadFile, isUploading } = useUpload();
  const iconRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setSubject(group.subject); setDescription(group.description ?? ""); } }, [open, group.subject, group.description]);
  useEffect(() => {
    if (!group.inviteLink?.url) { setQr(null); return; }
    let alive = true;
    QRCode.toDataURL(group.inviteLink.url, { margin: 1, width: 180 }).then((d) => alive && setQr(d)).catch(() => undefined);
    return () => { alive = false; };
  }, [group.inviteLink?.url]);
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: [base, "groups", group.id] }),
    queryClient.invalidateQueries({ queryKey: [base, "groups"] }),
  ]);
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try { await fn(); if (done) toast({ title: done }); await refresh(); }
    catch (e) { toast({ title: "Didn't work", description: (e as Error).message, variant: "destructive" }); }
  };
  const full = group.totalParticipantCount >= group.maxParticipants;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto" data-testid="group-info-sheet">
        <SheetHeader><SheetTitle>Group info</SheetTitle></SheetHeader>
        <div className="space-y-5 mt-4">
          <div className="flex flex-col items-center gap-2">
            <GroupAvatar subject={group.subject} iconUrl={group.iconUrl} size={88} />
            <input
              ref={iconRef} type="file" className="hidden" accept="image/jpeg,image/png"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                if (file.size > 5 * 1024 * 1024) { toast({ title: "Photo too big", description: "Up to 5 MB.", variant: "destructive" }); return; }
                const up = await uploadFile(file);
                if (up) await act(() => call("PATCH", `${base}/groups/${group.id}`, { iconUrl: up.objectPath }), "Group photo changed");
              }}
            />
            <Button variant="outline" size="sm" disabled={isUploading} onClick={() => iconRef.current?.click()}>
              {isUploading ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <ImagePlus className="w-4 h-4 mr-1.5" />}Change photo
            </Button>
          </div>
          <div className="space-y-2">
            <Label htmlFor="grp-edit-subject">Group name</Label>
            <Input id="grp-edit-subject" maxLength={128} value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="input-group-edit-subject" />
            <Label htmlFor="grp-edit-desc">Description</Label>
            <Textarea id="grp-edit-desc" rows={3} maxLength={2048} value={description} onChange={(e) => setDescription(e.target.value)} />
            <Button
              size="sm"
              disabled={!subject.trim() || (subject === group.subject && description === (group.description ?? ""))}
              onClick={() => act(() => call("PATCH", `${base}/groups/${group.id}`, { subject: subject.trim(), description: description.trim() }), "Saved")}
              data-testid="button-group-save"
            >Save</Button>
          </div>
          <label className="flex items-start justify-between gap-3 text-sm">
            <span><span className="font-medium">Approve new members</span><span className="block text-xs text-muted-foreground">People who open the link ask to join first.</span></span>
            <Switch
              checked={group.joinApprovalMode === "approval_required"}
              onCheckedChange={(v) => act(() => call("PATCH", `${base}/groups/${group.id}`, { joinApprovalMode: v ? "approval_required" : "auto_approve" }))}
              data-testid="switch-group-edit-approval"
            />
          </label>

          <section className="space-y-2" data-testid="group-invite">
            <p className="font-medium flex items-center gap-2"><Link2 className="w-4 h-4" />Invite link</p>
            {group.inviteLink ? (
              <>
                <div className="flex items-center gap-2">
                  <Input readOnly value={group.inviteLink.url} className="text-xs" data-testid="group-invite-url" />
                  <Button variant="outline" size="icon" aria-label="Copy link" onClick={async () => { await navigator.clipboard?.writeText(group.inviteLink!.url).catch(() => undefined); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                    {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  </Button>
                </div>
                {qr && <img src={qr} alt="Invite QR code" className="w-36 h-36 border rounded-md" />}
                <p className="text-xs text-muted-foreground">{group.inviteLink.joins} joined with this link. Anyone with it can {group.joinApprovalMode === "approval_required" ? "ask to join" : "join"}.</p>
                <Button variant="outline" size="sm" onClick={() => setConfirm({ kind: "reset" })} data-testid="button-group-reset-link"><RefreshCw className="w-4 h-4 mr-1.5" />Reset link</Button>
              </>
            ) : <p className="text-sm text-muted-foreground">No link.</p>}
          </section>

          {group.joinRequests.length > 0 && (
            <section className="space-y-2" data-testid="group-join-requests">
              <p className="font-medium">Waiting to join ({group.joinRequests.length})</p>
              {full && <p className="text-xs text-destructive">The group is full ({group.maxParticipants}). Remove someone to let more in.</p>}
              {group.joinRequests.map((r) => (
                <div key={r.id} className="flex items-center gap-2 rounded-md border p-2">
                  <GroupAvatar subject={r.name} size={32} />
                  <span className="min-w-0 flex-1"><span className="block text-sm font-medium truncate">{r.name}</span><span className="block text-xs text-muted-foreground">{r.phone}</span></span>
                  <Button size="sm" disabled={full} onClick={() => act(() => call("POST", `${base}/groups/${group.id}/join-requests`, { requestIds: [r.id] }), `${r.name} joined`)} data-testid={`button-approve-${r.id}`}><Check className="w-4 h-4" /></Button>
                  <Button size="sm" variant="outline" onClick={() => act(() => call("DELETE", `${base}/groups/${group.id}/join-requests`, { requestIds: [r.id] }))} aria-label={`Decline ${r.name}`} data-testid={`button-reject-${r.id}`}><X className="w-4 h-4" /></Button>
                </div>
              ))}
            </section>
          )}

          <section className="space-y-1.5" data-testid="group-participants">
            <p className="font-medium">{group.totalParticipantCount} of {group.maxParticipants} people</p>
            {group.participants.length === 0 && <p className="text-sm text-muted-foreground">Nobody yet. Share the link.</p>}
            {group.participants.map((p) => (
              <div key={p.userId} className="flex items-center gap-2 py-1">
                <GroupAvatar subject={p.name} iconUrl={p.avatarUrl} size={32} />
                <span className="min-w-0 flex-1"><span className="block text-sm truncate">{p.name}</span><span className="block text-xs text-muted-foreground">{p.phone}</span></span>
                <Button variant="ghost" size="icon" aria-label={`Remove ${p.name}`} onClick={() => setConfirm({ kind: "remove", person: p })} data-testid={`button-remove-${p.userId}`}><UserMinus className="w-4 h-4" /></Button>
              </div>
            ))}
          </section>

          <Button variant="outline" className="w-full text-destructive" onClick={() => setConfirm({ kind: "delete" })} data-testid="button-group-delete"><Trash2 className="w-4 h-4 mr-1.5" />Delete group</Button>
        </div>

        <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirm?.kind === "delete" ? `Delete "${group.subject}"?` : confirm?.kind === "remove" ? `Remove ${confirm.person.name}?` : "Reset the invite link?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirm?.kind === "delete" ? "Everyone is removed and the link stops working. This can't be undone."
                  : confirm?.kind === "remove" ? "They leave the group and can't come back with the invite link."
                  : "The current link stops working. Share the new one."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                data-testid="button-confirm"
                onClick={() => {
                  const c = confirm;
                  setConfirm(null);
                  if (c?.kind === "delete") void act(() => call("DELETE", `${base}/groups/${group.id}`), "Group deleted").then(onDeleted);
                  if (c?.kind === "remove") void act(() => call("DELETE", `${base}/groups/${group.id}/participants`, { userIds: [c.person.userId] }), `${c.person.name} removed`);
                  if (c?.kind === "reset") void act(() => call("POST", `${base}/groups/${group.id}/invite-link`), "New link ready");
                }}
              >
                {confirm?.kind === "delete" ? "Delete" : confirm?.kind === "remove" ? "Remove" : "Reset"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
