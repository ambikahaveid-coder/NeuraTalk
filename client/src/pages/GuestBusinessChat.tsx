import { useCallback, useEffect, useRef, useState } from "react";
import { BadgeCheck, Check, CheckCheck, Clock, Loader2, Paperclip, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/**
 * A business's link opened by someone without NeuraTalk: they type a name and
 * chat right here in the browser (server: modules/messaging/guest-chat.ts).
 * The chat login is kept for this link only, separate from a NeuraTalk login.
 */

const RETURN_TO_KEY = "neuratalk_return_to";
const storageKey = (slug: string) => `neuratalk_guest_chat:${slug}`;

type GuestLogin = { token: string; businessId: number; name: string };

interface PublicProfile {
  id: number; name: string; slug: string; logoUrl: string | null; description: string | null;
  category: string | null; city: string | null; verified: boolean; openNow: boolean; about?: string | null;
}

interface ChatMessage {
  id: number;
  content: string;
  senderParticipantId: number;
  createdAt: string;
  deliveryToBusiness?: string | null;
  translatedContent?: string | null;
  attachments?: Array<{ type: string }>;
}

const LANGUAGES: Array<[string, string]> = [
  ["en", "English"], ["te", "తెలుగు (Telugu)"], ["hi", "हिन्दी (Hindi)"], ["ta", "தமிழ் (Tamil)"],
  ["kn", "ಕನ್ನಡ (Kannada)"], ["ml", "മലയാളം (Malayalam)"], ["mr", "मराठी (Marathi)"], ["bn", "বাংলা (Bengali)"],
  ["gu", "ગુજરાતી (Gujarati)"], ["pa", "ਪੰਜਾਬੀ (Punjabi)"], ["or", "ଓଡ଼ିଆ (Odia)"], ["ur", "اردو (Urdu)"],
];

function readLogin(slug: string): GuestLogin | null {
  try {
    const v = JSON.parse(localStorage.getItem(storageKey(slug)) ?? "null");
    return v && typeof v.token === "string" && Number.isInteger(v.businessId) ? v : null;
  } catch {
    return null;
  }
}

function browserLanguage(): string {
  const code = (navigator.language || "en").slice(0, 2).toLowerCase();
  return LANGUAGES.some(([c]) => c === code) ? code : "en";
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toUpperCase();

function Avatar({ profile }: { profile: PublicProfile }) {
  const [broken, setBroken] = useState(false);
  if (profile.logoUrl && !broken) return <img src={profile.logoUrl} alt="" onError={() => setBroken(true)} className="w-10 h-10 rounded-full object-cover" />;
  return (
    <div className="w-10 h-10 rounded-full bg-primary/10 text-primary dark:bg-primary/20 flex items-center justify-center font-medium">
      {profile.name.slice(0, 1).toUpperCase()}
    </div>
  );
}

function Ticks({ status }: { status?: string | null }) {
  if (status === "read") return <CheckCheck className="w-4 h-4 text-sky-500" aria-label="Read" />;
  if (status === "delivered") return <CheckCheck className="w-4 h-4 text-muted-foreground" aria-label="Delivered" />;
  if (status === "sent") return <Check className="w-4 h-4 text-muted-foreground" aria-label="Sent" />;
  return <Clock className="w-3.5 h-3.5 text-muted-foreground" aria-label="Sending" />;
}

export default function GuestBusinessChat({ slug }: { slug: string }) {
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [login, setLogin] = useState<GuestLogin | null>(() => readLogin(slug));

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/messaging/public/business-link/${encodeURIComponent(slug)}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (cancelled) return;
        if (r.ok && body.business) setProfile(body.business);
        else setNotFound(true);
      })
      .catch(() => { if (!cancelled) setNotFound(true); });
    return () => { cancelled = true; };
  }, [slug]);

  const endChat = useCallback(() => {
    const current = readLogin(slug);
    if (current) void fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${current.token}` } }).catch(() => undefined);
    localStorage.removeItem(storageKey(slug));
    setLogin(null);
  }, [slug]);

  if (notFound) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6 text-center">
        <div>
          <p className="font-medium">This business link isn't active</p>
          <p className="text-sm text-muted-foreground mt-1">Check the link with the business.</p>
        </div>
      </div>
    );
  }
  if (!profile) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  }
  if (!login || login.businessId !== profile.id) {
    return <StartChat slug={slug} profile={profile} onStarted={setLogin} />;
  }
  return <ChatView profile={profile} login={login} onSignedOut={endChat} />;
}

function StartChat({ slug, profile, onStarted }: { slug: string; profile: PublicProfile; onStarted: (l: GuestLogin) => void }) {
  const [name, setName] = useState("");
  const [language, setLanguage] = useState(browserLanguage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/messaging/guest/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, name, language }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.token) throw new Error(body.error || body.message || "Couldn't start the chat. Try again.");
      const next: GuestLogin = { token: body.token, businessId: body.businessId, name: name.trim() };
      localStorage.setItem(storageKey(slug), JSON.stringify(next));
      onStarted(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the chat. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const signIn = () => {
    try { sessionStorage.setItem(RETURN_TO_KEY, `/b/${slug}`); } catch { /* storage unavailable */ }
    window.location.href = "/login";
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl border bg-card p-6 space-y-5" data-testid="guest-start">
        <div className="flex items-center gap-3">
          <Avatar profile={profile} />
          <div className="min-w-0">
            <p className="font-medium flex items-center gap-1 truncate">
              {profile.name}
              {profile.verified && <BadgeCheck className="w-4 h-4 text-primary shrink-0" aria-label="Verified business" />}
            </p>
            <p className="text-sm text-muted-foreground truncate">
              {[profile.category, profile.city].filter(Boolean).join(" · ") || (profile.openNow ? "Open now" : "Business")}
            </p>
          </div>
        </div>
        {(profile.about || profile.description) && <p className="text-sm text-muted-foreground">{profile.about || profile.description}</p>}

        <form onSubmit={start} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="guest-name" className="text-sm font-medium">Your name</label>
            <Input id="guest-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="name" placeholder="Name the business will see" data-testid="guest-name" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="guest-language" className="text-sm font-medium">Your language</label>
            <select
              id="guest-language" value={language} onChange={(e) => setLanguage(e.target.value)}
              className="w-full h-10 rounded-md border bg-background px-3 text-sm" data-testid="guest-language"
            >
              {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">The business's replies are translated into this language.</p>
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={busy || name.trim().length < 2} data-testid="guest-start-button">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Start chat"}
          </Button>
        </form>

        <p className="text-xs text-muted-foreground">
          No app needed. By chatting you agree to NeuraTalk's <a href="/terms" className="underline">Terms</a> and{" "}
          <a href="/privacy" className="underline">Privacy Policy</a>. Messages are translated by NeuraTalk and are not end-to-end encrypted.
        </p>
        <button type="button" onClick={signIn} className="text-sm text-primary">Have NeuraTalk? Sign in</button>
      </div>
    </div>
  );
}

function ChatView({ profile, login, onSignedOut }: { profile: PublicProfile; login: GuestLogin; onSignedOut: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [mine, setMine] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [originals, setOriginals] = useState<Set<number>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const lastSeenBusinessMessage = useRef(0);
  const base = `/api/messaging/business/${login.businessId}`;
  const auth = { Authorization: `Bearer ${login.token}` };

  const load = useCallback(async () => {
    const r = await fetch(`${base}/messages?limit=100`, { headers: auth });
    if (r.status === 401) { onSignedOut(); return; }
    if (!r.ok) return;
    const body = await r.json();
    // Oldest first, newest at the bottom (the server may send newest first).
    const list: ChatMessage[] = [...(body.messages ?? [])].sort((a: ChatMessage, b: ChatMessage) => a.id - b.id);
    body.messages = list;
    setMessages(list);
    setMine(body.viewerParticipantId ?? null);
    setTyping(!!body.businessTyping);
    const newestFromBusiness = (body.messages ?? []).filter((m: ChatMessage) => m.senderParticipantId !== body.viewerParticipantId).at(-1)?.id ?? 0;
    if (newestFromBusiness > lastSeenBusinessMessage.current && document.visibilityState === "visible") {
      lastSeenBusinessMessage.current = newestFromBusiness;
      void fetch(`${base}/read`, { method: "POST", headers: auth }).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, login.token, onSignedOut]);

  useEffect(() => {
    void load();
    // A few seconds while the page is in front, slower in the background.
    let timer = 0;
    const tick = () => {
      timer = window.setTimeout(async () => { await load().catch(() => undefined); tick(); }, document.visibilityState === "visible" ? 3000 : 20000);
    };
    tick();
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  const send = async () => {
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    setError(null);
    try {
      const r = await fetch(`${base}/messages`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ content }) });
      if (r.status === 401) { onSignedOut(); return; }
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Message not sent. Try again.");
      setText("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Message not sent. Try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="h-[100dvh] flex flex-col bg-background" data-testid="guest-chat">
      <header className="flex items-center gap-3 px-4 py-3 border-b bg-card">
        <Avatar profile={profile} />
        <div className="min-w-0 flex-1">
          <p className="font-medium flex items-center gap-1 truncate">
            {profile.name}
            {profile.verified && <BadgeCheck className="w-4 h-4 text-primary shrink-0" aria-label="Verified business" />}
          </p>
          <p className="text-xs text-muted-foreground truncate">{typing ? "typing…" : `Chatting as ${login.name}`}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onSignedOut} data-testid="guest-end">End chat</Button>
      </header>

      <div className="px-4 py-2 text-xs text-center text-muted-foreground bg-muted/50">
        Keep this page open, or open this link again later to see replies.
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-4 space-y-2" data-testid="guest-messages">
        {messages.length === 0 && (
          <p className="text-sm text-center text-muted-foreground py-10">Send a message to start. {profile.name} will reply here.</p>
        )}
        {messages.map((m) => {
          const isMine = mine != null && m.senderParticipantId === mine;
          const translated = !isMine && m.translatedContent && m.translatedContent !== m.content;
          const showOriginal = originals.has(m.id);
          return (
            <div key={m.id} className={`flex ${isMine ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-[15px] ${isMine ? "bg-primary/10 dark:bg-primary/20" : "bg-card border"}`}>
                {m.attachments && m.attachments.length > 0 && (
                  <p className="flex items-center gap-1 text-sm text-muted-foreground"><Paperclip className="w-3.5 h-3.5" /> A file was shared. Open it in the NeuraTalk app.</p>
                )}
                {(m.content || m.translatedContent) && (
                  <p className="whitespace-pre-wrap break-words">{translated && !showOriginal ? m.translatedContent : m.content}</p>
                )}
                <div className="flex items-center justify-end gap-1 mt-0.5 text-[11px] text-muted-foreground">
                  {translated && (
                    <button type="button" className="mr-auto underline" onClick={() => setOriginals((s) => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })}>
                      {showOriginal ? "Show translation" : "Translated · Show original"}
                    </button>
                  )}
                  <span>{timeOf(m.createdAt)}</span>
                  {isMine && <Ticks status={m.deliveryToBusiness} />}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {error && <p className="px-4 text-sm text-destructive" role="alert">{error}</p>}
      <div className="flex items-end gap-2 p-3 border-t bg-card">
        <Textarea
          value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000}
          placeholder="Message" className="min-h-[44px] max-h-32 resize-none"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
          data-testid="guest-input"
        />
        <Button size="icon" onClick={() => void send()} disabled={!text.trim() || sending} aria-label="Send" data-testid="guest-send">
          {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </Button>
      </div>
    </div>
  );
}
