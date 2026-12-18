import { useEffect, useRef, useState } from "react";
import { useRoute } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BadgeCheck, Building2, Loader2, MapPin, Paperclip, Phone, Send, ShoppingBag } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useUpload } from "@/hooks/use-upload";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ChatMessage } from "@/components/ChatMessage";
import { QueryErrorState } from "@/components/QueryErrorState";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";
import { ticketedStreamUrl } from "@/lib/stream-ticket";
import { apiRequest } from "@/lib/queryClient";
import { serverMessage } from "@/lib/server-message";
import { CallPermissionCard, callPermissionLabel, FormMessageCard, type CallPermission, type FlowAnswers, type FlowForm } from "@/components/BusinessFlowCards";
import { AddressRequestButton, CarouselCards, ContactCard, ContactCards, effectivePrice, LocationRequestButton, OfferBanner, offerEnded, PriceTag, MessageButtons, MessageListMenu, PaymentCard, type DeliveryAddress, type ExtrasMeta } from "@/components/BusinessMessageExtras";

/**
 * P1-3 / P1-3A / P1-4: smallest production-quality consumer UI for
 * messaging a NeuraTalk Business. Reuses existing conventions throughout --
 * apiRequest/queryClient, ChatMessage, the same header/ScrollArea/composer
 * structure ChatPage.tsx establishes for personal chat.
 *
 * P1-A fix (2026-08-25): sender attribution (role="user" vs "assistant",
 * and the sender name badge) is derived from the server-resolved
 * viewerParticipantId (see MessagesResponse below and
 * listUserInitiatedMessages in server/modules/messaging/service.ts) --
 * NEVER from the locally-authenticated user's own profile. The original
 * implementation rendered every message as role="user"/senderName=this
 * user's own username regardless of actual sender, which made a business's
 * reply indistinguishable from (and mislabeled as) the consumer's own
 * message.
 *
 * P2 (2026-08-25): Redis-backed SSE real-time delivery with polling
 * correctness fallback. NOT "guaranteed real-time delivery" -- see
 * server/modules/messaging/realtime.ts's file-level doc comment for the
 * exact narrow crash-window gap (Postgres COMMIT -> process crash -> Redis
 * PUBLISH) this design deliberately accepts rather than solving with a
 * durable outbox. Preference order: SSE (subscribes to
 * GET /api/messaging/business/:businessId/stream) -> on error, bounded
 * reconnect at 2s/4s/8s -> if still unavailable, the original 8-second
 * poll below becomes the active transport (it is NEVER removed, only
 * toggled off while SSE is healthy) -> a slow background retry keeps
 * attempting to re-establish SSE so a temporary outage self-heals without
 * a page reload.
 *
 * No optimistic pre-confirmation state: a message enters the UI only after
 * the server confirms it (201). After a successful send, the cache is
 * updated with the server-returned message AND the messages query is
 * invalidated to reconcile with server truth in the background -- the
 * invalidated refetch REPLACES the cache (react-query's normal behavior),
 * it does not append on top of the optimistic update, so the message can
 * never appear twice. The periodic poll below uses the exact same
 * full-list-replace mechanism, so duplication is structurally impossible
 * there too, not just handled by a best-effort ID merge.
 */

const MAX_MESSAGE_LENGTH = 8192; // the existing canonical-messaging limit (createMessageTx / sendUserMessageSchema), not a new one

// Conservative interim polling interval. The existing app has precedents
// ranging from 1500ms (ChatPage.tsx's own selected-thread poll) to 60000ms
// (billing contracts), so there's no single established "message polling"
// convention to inherit exactly -- deliberately NOT following the fastest
// precedent (1.5-4s, used for personal/group chat) here, per explicit
// instruction to stay conservative for this interim solution. 8s sits
// squarely in the instructed 5-10s range.
const POLL_INTERVAL_MS = 8000;

// How close to the bottom (in px) counts as "already near the bottom" for
// auto-scroll purposes -- a small, generous threshold, not a strict 0.
const NEAR_BOTTOM_THRESHOLD_PX = 120;

interface BusinessIdentity {
  id: number;
  name: string;
  logoUrl: string | null;
  description: string | null;
}

interface BusinessMessage {
  id: number;
  content: string;
  senderParticipantId: number;
  createdAt: string;
  category?: string;
  messageType?: string;
  replyToMessageId?: number | null;
  /** Ticks on MY messages: how far they got on the business side. */
  deliveryToBusiness?: string | null;
  /** The message in my language (business messages), original kept in `content`. */
  translatedContent?: string | null;
  attachments?: Array<{ type: string; url: string; mimeType: string | null; sizeBytes: number | null }>;
  metadata?: ({ products?: Array<{ id: number; name: string; description?: string | null; pricePaise: number | null; salePricePaise?: number | null; imageUrl: string | null }> } & ExtrasMeta & {
    /** A form (WhatsApp Flows) from the business, and my answer to one. */
    form?: FlowForm; formResponse?: { formMessageId: number };
    /** Call permission request from the business, my answer, and system notices after missed calls. */
    callPermissionRequest?: boolean; callPermissionReply?: { response: string; isPermanent: boolean };
    callPermissionReconsider?: boolean; callPermissionRevoked?: boolean;
  }) | null;
}

interface PublicProfile {
  id: number; name: string; slug: string; logoUrl: string | null; description: string | null;
  category: string | null; city: string | null; website: string | null; verified: boolean; openNow: boolean;
  about?: string | null; websites?: string[]; email?: string | null; address?: string | null;
  iceBreakers?: string[]; commands?: Array<{ command: string; hint: string }>;
  hours?: Record<string, { open: string; close: string } | null> | null;
}

/** "21:30" -> "9:30 PM" (as the app shows it). */
const ampm = (t: string) => { const [h = 0, m = "00"] = [Number(t.split(":")[0]), t.split(":")[1]]; return `${h % 12 === 0 ? 12 : h % 12}:${m ?? "00"} ${h < 12 ? "AM" : "PM"}`; };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Business info", like WhatsApp: about line, description, address, hours, websites, email. */
/** "Calls from this business" (like WhatsApp's option on the business profile): change it any time. */
function CallsFromBusiness({ businessId }: { businessId: number }) {
  const queryClient = useQueryClient();
  const key = ["/api/messaging/business", businessId, "call-permission"];
  const q = useQuery<{ permission: CallPermission }>({ queryKey: key, queryFn: async () => (await apiRequest("GET", `/api/messaging/business/${businessId}/call-permission`)).json() });
  const p = q.data?.permission;
  const change = async (response: "accept" | "reject", permanent: boolean) => {
    await apiRequest("POST", `/api/messaging/business/${businessId}/call-permission`, { response, permanent });
    await queryClient.invalidateQueries({ queryKey: key });
  };
  return (
    <div className="py-3 space-y-2" data-testid="calls-from-business">
      <p className="flex items-center justify-between"><span className="font-medium">Calls from this business</span><span className="text-muted-foreground text-xs" data-testid="calls-permission-status">{callPermissionLabel(p)}</span></p>
      <div className="flex flex-wrap gap-1.5">
        {p?.status !== "temporary" && <Button size="sm" variant="outline" onClick={() => change("accept", false)}>Allow for 7 days</Button>}
        {p?.status !== "permanent" && <Button size="sm" variant="outline" onClick={() => change("accept", true)} data-testid="button-profile-allow-always">Always allow</Button>}
        {p && p.status !== "none" && <Button size="sm" variant="ghost" onClick={() => change("reject", false)} data-testid="button-profile-stop-calls">Don't allow</Button>}
      </div>
    </div>
  );
}

function BusinessInfoDialog({ open, onOpenChange, profile, logoUrl }: { open: boolean; onOpenChange: (v: boolean) => void; profile: PublicProfile; logoUrl?: string | null }) {
  const websites = profile.websites ?? (profile.website ? [profile.website] : []);
  const hours = profile.hours ?? null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto" data-testid="dialog-business-info">
        <DialogHeader><DialogTitle className="sr-only">Business info</DialogTitle></DialogHeader>
        <div className="flex flex-col items-center text-center gap-1">
          {logoUrl ? <img src={logoUrl} alt="" className="w-24 h-24 rounded-full object-cover" /> : <div className="w-24 h-24 rounded-full bg-muted flex items-center justify-center"><Building2 className="w-10 h-10 text-muted-foreground" /></div>}
          <p className="text-xl font-bold flex items-center gap-1 mt-2">{profile.name}{profile.verified && <BadgeCheck className="w-5 h-5 text-primary" aria-label="Verified business" />}</p>
          {profile.category && <p className="text-sm text-muted-foreground">{profile.category}</p>}
          {profile.about && <p className="text-sm">{profile.about}</p>}
          <p className={cn("text-xs", profile.verified ? "text-primary" : "text-muted-foreground")}>
            {profile.verified ? "Verified business — NeuraTalk checked this business" : "Business account — not verified by NeuraTalk yet"}
          </p>
        </div>
        <div className="divide-y text-sm">
          {profile.description && <p className="py-3 whitespace-pre-wrap">{profile.description}</p>}
          {(profile.address || profile.city) && (
            <a className="flex items-start gap-2 py-3 hover:underline" target="_blank" rel="noopener noreferrer"
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${profile.name} ${profile.address ?? profile.city}`)}`}>
              <MapPin className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />{profile.address ?? profile.city}
            </a>
          )}
          <div className="py-3">
            <p className={cn("font-medium", profile.openNow ? "text-green-600" : "text-orange-600")}>{profile.openNow ? "Open now" : "Closed now"}</p>
            {hours && Object.keys(hours).length > 0 && (
              <ul className="mt-1 text-muted-foreground text-xs space-y-0.5">
                {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                  const h = hours[String(d)];
                  return <li key={d}>{DAYS[d]}: {h ? `${ampm(h.open)} – ${ampm(h.close)}` : "Closed"}</li>;
                })}
              </ul>
            )}
          </div>
          {websites.map((w) => (
            <a key={w} href={w} target="_blank" rel="noopener noreferrer" className="block py-3 text-primary hover:underline truncate">{w.replace(/^https?:\/\//, "")}</a>
          ))}
          {profile.email && <a href={`mailto:${profile.email}`} className="block py-3 text-primary hover:underline">{profile.email}</a>}
          <CallsFromBusiness businessId={profile.id} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
interface CatalogItem { id: number; name: string; description: string | null; pricePaise: number | null; salePricePaise?: number | null; link?: string | null; imageUrl: string | null }

const rupees = (paise: number | null) => (paise == null ? "Price on request" : `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);

const TICK_LABEL: Record<string, string> = { queued: "Sending", sent: "Sent", delivered: "Delivered", read: "Seen", played: "Played", failed: "Not delivered" };

interface MessagesResponse {
  success: true;
  messages: BusinessMessage[];
  total: number;
  limit: number;
  offset: number;
  // P1-A fix (2026-08-25): the consumer's OWN messaging_participants.id in
  // this conversation, resolved server-side (see listUserInitiatedMessages
  // in server/modules/messaging/service.ts) -- never a client-supplied
  // value. This is the only signal used to tell "my message" from "the
  // business's reply"; no employee identity of any kind is exposed here.
  viewerParticipantId: number | null;
}

export default function BusinessChatPage() {
  const [, params] = useRoute("/business-chat/:businessId");
  const businessId = Number(params?.businessId);
  const isValidBusinessId = Number.isFinite(businessId) && businessId > 0;

  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [messageInput, setMessageInput] = useState("");
  // P2: true only while a live SSE connection is open and has received at
  // least its "ready" frame. While true, the poll below is disabled
  // (refetchInterval: false) since SSE is the active transport; false
  // means either "still connecting" or "degraded", in both of which the
  // poll stays on as the correctness backstop -- never both, never neither.
  const [sseHealthy, setSseHealthy] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  // Tracked via a real scroll listener (updated on every scroll, no
  // re-render) rather than computed reactively -- by the time a data
  // update triggers a re-render, the DOM has already changed, so "was the
  // user near the bottom" has to be captured continuously, not derived
  // after the fact. Starts true so the initial load lands at the bottom.
  const isNearBottomRef = useRef(true);

  const messagesQueryKey = ["/api/messaging/business", businessId, "messages"];

  const identityQuery = useQuery<{ success: true; business: BusinessIdentity }>({
    queryKey: ["/api/messaging/business", businessId],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/messaging/business/${businessId}`);
      return res.json();
    },
    enabled: isValidBusinessId,
  });

  const messagesQuery = useQuery<MessagesResponse>({
    queryKey: messagesQueryKey,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/messaging/business/${businessId}/messages`);
      return res.json();
    },
    enabled: isValidBusinessId,
    // P2: the poll is the fallback transport, active whenever SSE isn't
    // confirmed healthy (see sseHealthy above) -- `false` here means
    // "SSE has the ready frame, stop polling", not "polling was removed".
    // refetchIntervalInBackground defaults to false in this project's
    // TanStack Query version -- set explicitly here so the "does not poll
    // while the tab isn't focused" behavior is a documented decision, not
    // an implicit default a future reader has to go verify. react-query
    // itself already stops the interval entirely once this component (and
    // therefore this query observer) unmounts -- no manual cleanup needed
    // for that part.
    refetchInterval: sseHealthy ? false : POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
  });

  // listMessages (reused server-side, unmodified) returns newest-first for
  // pagination purposes -- reversed here only for chronological display.
  const chronologicalMessages = messagesQuery.data
    ? [...messagesQuery.data.messages].reverse()
    : [];

  // P1-A fix: a message is "mine" iff its senderParticipantId matches the
  // server-resolved viewerParticipantId -- never inferred from anything
  // client-supplied. null/undefined viewerParticipantId (e.g. before the
  // very first message in a brand-new conversation resolves) means no
  // message can be classified as mine yet, which is correct since none
  // exist to misattribute.
  const viewerParticipantId = messagesQuery.data?.viewerParticipantId ?? null;
  const businessName = identityQuery.data?.business?.name || undefined;

  useEffect(() => {
    const viewport = scrollAreaRef.current?.querySelector<HTMLDivElement>("[data-radix-scroll-area-viewport]");
    if (!viewport) return;
    const handleScroll = () => {
      const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      isNearBottomRef.current = distanceFromBottom < NEAR_BOTTOM_THRESHOLD_PX;
    };
    handleScroll();
    viewport.addEventListener("scroll", handleScroll);
    return () => viewport.removeEventListener("scroll", handleScroll);
  }, [isValidBusinessId]);

  useEffect(() => {
    // Only auto-scroll if the user was already near the bottom -- someone
    // reading older messages when a poll lands (or their own send resolves)
    // should not be yanked back down.
    if (isNearBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [chronologicalMessages.length]);

  // P2: SSE connection lifecycle -- bounded reconnect (2s/4s/8s), then a
  // slow background retry (30s) while the 8s poll above carries the load.
  // Deliberately does NOT copy ChatPage.tsx's personal-chat pattern of
  // permanently giving up on SSE after the first error; this reconnects.
  useEffect(() => {
    if (!isValidBusinessId) return;
    const token = getAuthToken();
    if (!token) return;

    let closed = false;
    let eventSource: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let retryAttempt = 0;
    const RECONNECT_DELAYS_MS = [2000, 4000, 8000];
    const DEGRADED_RETRY_MS = 30000;

    const scheduleReconnect = () => {
      if (closed) return;
      const delay = retryAttempt < RECONNECT_DELAYS_MS.length
        ? RECONNECT_DELAYS_MS[retryAttempt++]
        : DEGRADED_RETRY_MS;
      reconnectTimer = window.setTimeout(() => { void connect(); }, delay);
    };

    async function connect() {
      if (closed) return;
      // A fresh single-use ticket per attempt (never the login token in the URL).
      const opened = await ticketedStreamUrl(`/api/messaging/business/${businessId}/stream`);
      if (closed) return;
      if (!opened.url) {
        setSseHealthy(false);
        if (opened.error !== "auth") scheduleReconnect();
        return;
      }
      try {
        eventSource = new EventSource(opened.url);

        eventSource.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data);
            if (!payload?.type) return;
            if (payload.type === "ready") {
              retryAttempt = 0;
              setSseHealthy(true);
              return;
            }
            if (payload.type === "heartbeat") return;

            // Refetch rather than inserting the pushed payload: the live
            // frame carries the stored (redacted) text, while the fetch
            // returns this customer's own view -- e.g. a one-time code --
            // and also confirms delivery to the business (ticks).
            if (payload.type === "message.created" || payload.type === "delivery.updated") {
              queryClient.invalidateQueries({ queryKey: messagesQueryKey });
              if (payload.type === "message.created") queryClient.invalidateQueries({ queryKey: ["/api/messaging/business-threads"] });
            }
          } catch {
            // Ignore malformed real-time payloads -- the poll fallback (or
            // the next valid event) keeps the view eventually consistent.
          }
        };

        eventSource.onerror = () => {
          eventSource?.close();
          eventSource = null;
          setSseHealthy(false);
          scheduleReconnect();
        };
      } catch {
        setSseHealthy(false);
        scheduleReconnect();
      }
    }

    void connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      eventSource?.close();
      setSseHealthy(false);
    };
    // messagesQueryKey is derived from businessId every render (new array
    // identity each time) -- intentionally omitted from deps to avoid
    // tearing down/reconnecting the SSE connection every render; businessId
    // itself is the real dependency and is included below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, isValidBusinessId, queryClient]);

  /** The reply button / list option I already chose on a business message. */
  const tappedReply = (messageId: number): string | null => {
    for (const m of messagesQuery.data?.messages ?? []) {
      const br = m.metadata?.buttonReply;
      if (br?.messageId === messageId && viewerParticipantId != null && m.senderParticipantId === viewerParticipantId) return br.buttonId;
    }
    return null;
  };
  const refreshMessages = () => queryClient.invalidateQueries({ queryKey: messagesQueryKey });
  async function replyWithButton(messageId: number, buttonId: string) {
    try {
      await apiRequest("POST", `/api/messaging/business/${businessId}/messages`, { buttonReply: { messageId, buttonId } });
    } catch (e) {
      toast({ title: "Couldn't send", description: serverMessage(e, "Try again."), variant: "destructive" });
    }
    await refreshMessages();
  }
  /** Did I already send a location after this business message asked for it? */
  const sentLocationAfter = (message: BusinessMessage): boolean =>
    (messagesQuery.data?.messages ?? []).some((m) => m.messageType === "location" && viewerParticipantId != null
      && m.senderParticipantId === viewerParticipantId && m.createdAt >= message.createdAt);
  async function sendLocation(messageId: number, loc: { latitude: number; longitude: number }) {
    try {
      await apiRequest("POST", `/api/messaging/business/${businessId}/messages`, { location: loc, replyToMessageId: messageId });
    } catch (e) {
      throw new Error(serverMessage(e, "Could not send. Try again."));
    } finally {
      await refreshMessages();
    }
  }
  /** Did I already send an address after this business message asked for it? */
  const sentAddressAfter = (message: BusinessMessage): boolean =>
    (messagesQuery.data?.messages ?? []).some((m) => Boolean(m.metadata?.address) && viewerParticipantId != null
      && m.senderParticipantId === viewerParticipantId && m.replyToMessageId === message.id);
  async function sendAddress(messageId: number, address: DeliveryAddress) {
    try {
      await apiRequest("POST", `/api/messaging/business/${businessId}/messages`, { address, replyToMessageId: messageId });
    } catch (e) {
      throw new Error(serverMessage(e, "Could not send. Try again."));
    } finally {
      await refreshMessages();
    }
  }
  /** Forms (WhatsApp Flows): did I already send this one? */
  const formAnswered = (messageId: number): boolean =>
    (messagesQuery.data?.messages ?? []).some((m) => m.metadata?.formResponse?.formMessageId === messageId);
  async function submitForm(messageId: number, answers: FlowAnswers) {
    try {
      await apiRequest("POST", `/api/messaging/business/${businessId}/forms/${messageId}/submit`, { answers });
    } catch (e) {
      throw new Error(serverMessage(e, "Could not send. Try again."));
    } finally {
      await refreshMessages();
    }
  }
  /** My answer to a call permission request (shown under it). */
  const callPermissionAnswer = (messageId: number): string | null =>
    (messagesQuery.data?.messages ?? []).find((m) => m.metadata?.callPermissionReply && m.replyToMessageId === messageId)?.content ?? null;
  async function answerCallPermission(messageId: number | undefined, response: "accept" | "reject", permanent: boolean) {
    try {
      await apiRequest("POST", `/api/messaging/business/${businessId}/call-permission`, { response, permanent, ...(messageId ? { messageId } : {}) });
    } catch (e) {
      throw new Error(serverMessage(e, "Could not save. Try again."));
    } finally {
      await refreshMessages();
      await queryClient.invalidateQueries({ queryKey: ["/api/messaging/business", businessId, "call-permission"] });
    }
  }
  /** I played a voice message from the business: it sees "Played" (blue mic). Once per message. */
  const playedRef = useRef(new Set<number>());
  function markPlayed(messageId: number) {
    if (playedRef.current.has(messageId)) return;
    playedRef.current.add(messageId);
    void apiRequest("POST", `/api/messaging/business/${businessId}/messages/${messageId}/played`, {}).catch(() => playedRef.current.delete(messageId));
  }
  async function sayPaid(requestId: number, reference?: string) {
    try {
      await apiRequest("POST", `/api/messaging/business/${businessId}/payment-requests/${requestId}/paid`, reference ? { reference } : {});
    } catch (e) {
      throw new Error(serverMessage(e, "Could not send. Try again."));
    } finally {
      await refreshMessages();
    }
  }

  const sendMessageMutation = useMutation({
    mutationFn: async (content: string) => {
      const res = await apiRequest("POST", `/api/messaging/business/${businessId}/messages`, { content });
      return res.json() as Promise<{ success: true; message: BusinessMessage }>;
    },
    onSuccess: (data) => {
      if (data?.message) {
        queryClient.setQueryData<MessagesResponse>(messagesQueryKey, (current) => {
          if (!current) return current;
          // Newest-first, matching the server's own order -- prepend, not append.
          return {
            ...current,
            messages: [data.message, ...current.messages],
            total: current.total + 1,
            // P1-A fix: a successful send is always OUR OWN message, so its
            // senderParticipantId IS the viewer's participant id -- backfill
            // it here (only if not already known) so a brand-new
            // conversation's very first message renders as "mine"
            // immediately, instead of a one-tick flash as "assistant"
            // before the background invalidate/refetch below resolves.
            viewerParticipantId: current.viewerParticipantId ?? data.message.senderParticipantId,
          };
        });
      }
      // Reconciles with server truth in the background; REPLACES the cache
      // on completion (react-query's normal invalidate behavior), so this
      // can never double the message the setQueryData call above already added.
      queryClient.invalidateQueries({ queryKey: messagesQueryKey });
      setMessageInput("");
    },
    onError: () => {
      toast({
        title: "Message failed",
        description: "Could not send this message. Try again.",
        variant: "destructive",
      });
    },
  });

  const handleSend = () => {
    const trimmed = messageInput.trim();
    if (!trimmed || sendMessageMutation.isPending) return;
    sendMessageMutation.mutate(trimmed);
  };

  // Opening the chat = everything the business sent is seen (blue ticks).
  const newestId = messagesQuery.data?.messages?.[0]?.id;
  useEffect(() => {
    if (!isValidBusinessId || newestId === undefined) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    apiRequest("POST", `/api/messaging/business/${businessId}/read`)
      .then(() => queryClient.invalidateQueries({ queryKey: ["/api/messaging/business-threads"] }))
      .catch(() => {});
  }, [businessId, isValidBusinessId, newestId, queryClient]);

  const preferencesQuery = useQuery<{ success: true; known: boolean; promotions: boolean }>({
    queryKey: ["/api/messaging/business", businessId, "preferences"],
    queryFn: async () => (await apiRequest("GET", `/api/messaging/business/${businessId}/preferences`)).json(),
    enabled: isValidBusinessId,
  });
  const promotionsMutation = useMutation({
    mutationFn: async (promotions: boolean) =>
      (await apiRequest("PUT", `/api/messaging/business/${businessId}/preferences`, { promotions })).json(),
    onSuccess: (_data, promotions) => {
      queryClient.invalidateQueries({ queryKey: ["/api/messaging/business", businessId, "preferences"] });
      toast({ title: promotions ? "Offers turned on" : "Offers turned off", description: promotions ? "This business can send you offers again." : "You will no longer get offers from this business. Order updates and codes still arrive." });
    },
    onError: () => toast({ title: "Could not update", description: "Please try again.", variant: "destructive" }),
  });

  const profileQuery = useQuery<{ success: true; business: PublicProfile }>({
    queryKey: ["/api/messaging/business", businessId, "profile"],
    queryFn: async () => (await apiRequest("GET", `/api/messaging/business/${businessId}/profile`)).json(),
    enabled: isValidBusinessId,
    retry: false,
  });
  const profile = profileQuery.data?.business;
  const catalogQuery = useQuery<{ success: true; items: CatalogItem[] }>({
    queryKey: ["/api/messaging/business", businessId, "catalog"],
    queryFn: async () => (await apiRequest("GET", `/api/messaging/business/${businessId}/catalog`)).json(),
    enabled: isValidBusinessId,
    retry: false,
  });
  const catalog = catalogQuery.data?.items ?? [];
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const { uploadFile, isUploading } = useUpload();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sendFileMutation = useMutation({
    mutationFn: async (file: File) => {
      const upload = await uploadFile(file);
      if (!upload) throw new Error("Upload failed");
      const res = await apiRequest("POST", `/api/messaging/business/${businessId}/messages`, {
        content: messageInput.trim(),
        attachment: { url: upload.objectPath, mimeType: file.type || undefined, sizeBytes: file.size || undefined, title: file.name.slice(0, 240) },
      });
      return res.json();
    },
    onSuccess: () => {
      setMessageInput("");
      queryClient.invalidateQueries({ queryKey: messagesQueryKey });
    },
    onError: () => toast({ title: "File not sent", description: "Could not send this file. Try again.", variant: "destructive" }),
  });

  const startBusinessCall = async () => {
    try {
      const res = await apiRequest("GET", `/api/messaging/business/${businessId}/call-target`);
      const target = await res.json() as { calleeIdentifier: string; businessName: string };
      const params = new URLSearchParams({ identifier: target.calleeIdentifier, name: target.businessName, autostart: "1", mode: "voice" });
      window.location.href = `/calls/c2c?${params.toString()}`;
    } catch {
      toast({ title: "Can't call right now", description: "No one at this business can take calls at the moment. Send a message instead.", variant: "destructive" });
    }
  };

  const headerName = identityQuery.data?.business?.name || "Business Chat";

  return (
    <div className="min-h-screen bg-gradient-to-br from-background via-background to-primary/5 flex flex-col">
      <div className="border-b px-4 py-3 bg-background/70 backdrop-blur-sm flex items-center gap-3">
        <a href="/business-messages">
          <Button variant="ghost" size="icon" data-testid="button-business-chat-back">
            <ArrowLeft className="w-5 h-5" />
          </Button>
        </a>
        <button type="button" className="min-w-0 flex items-center gap-2 text-left rounded-md hover:bg-muted/60 px-1 -mx-1" onClick={() => profile && setInfoOpen(true)} aria-label="Business info" data-testid="button-business-info">
          {identityQuery.data?.business?.logoUrl ? (
            <img
              src={identityQuery.data.business.logoUrl}
              alt=""
              className="w-6 h-6 rounded-full object-cover shrink-0"
            />
          ) : (
            <Building2 className="w-4 h-4 text-muted-foreground shrink-0 hidden sm:block" />
          )}
          <div className="min-w-0">
            <div className="font-semibold truncate flex items-center gap-1" data-testid="text-business-chat-name">
              {identityQuery.isLoading ? "Loading..." : headerName}
              {profile?.verified && <BadgeCheck className="w-4 h-4 text-primary shrink-0" aria-label="Verified business" />}
            </div>
            {profile && (
              <div className="text-xs text-muted-foreground truncate" data-testid="text-business-chat-subtitle">
                {[profile.category, profile.city, profile.openNow ? "Open now" : "Closed now"].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
        </button>
        {profile && <BusinessInfoDialog open={infoOpen} onOpenChange={setInfoOpen} profile={profile} logoUrl={identityQuery.data?.business?.logoUrl} />}
        <div className="ml-auto flex items-center gap-1 shrink-0">
          {catalog.length > 0 && (
            <Button variant="ghost" size="icon" onClick={() => setCatalogOpen(true)} aria-label="Catalog" data-testid="button-business-catalog">
              <ShoppingBag className="w-5 h-5" />
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={startBusinessCall} aria-label="Call this business" data-testid="button-business-call">
            <Phone className="w-5 h-5" />
          </Button>
        </div>
        {preferencesQuery.data?.known && (
          <label className="flex items-center gap-1.5 text-xs sm:text-sm text-muted-foreground shrink-0">
            <span>Offers</span>
            <Switch
              checked={preferencesQuery.data.promotions}
              disabled={promotionsMutation.isPending}
              onCheckedChange={(value) => promotionsMutation.mutate(value)}
              aria-label="Receive offers from this business"
              data-testid="switch-business-offers"
            />
          </label>
        )}
      </div>

      <main className="flex-1 flex flex-col">
        {!isValidBusinessId ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <Card className="w-full max-w-md">
              <CardContent className="py-10 text-center text-muted-foreground">
                <p>This business chat link isn't valid.</p>
              </CardContent>
            </Card>
          </div>
        ) : (
          <>
            {/* The scroll area's inner box is display:table by default, which lets a wide row of
                cards stretch the whole chat past a phone screen (cut off on the right). Block keeps
                it to the screen width; card rows scroll sideways on their own. */}
            <ScrollArea className="flex-1 p-4 [&_[data-radix-scroll-area-viewport]>div]:!block" ref={scrollAreaRef}>
              <div className="max-w-2xl mx-auto space-y-4 min-w-0">
                {messagesQuery.isLoading ? (
                  <div className="flex justify-center py-8" data-testid="loading-business-chat-messages">
                    <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
                  </div>
                ) : messagesQuery.isError ? (
                  <QueryErrorState error={messagesQuery.error} onRetry={() => messagesQuery.refetch()} label="this conversation" />
                ) : chronologicalMessages.length === 0 ? (
                  <Card>
                    <CardContent className="py-12 text-center text-muted-foreground">
                      <Building2 className="w-10 h-10 mx-auto mb-3 opacity-50" />
                      <p>No messages sent yet. Say hello to get started.</p>
                    </CardContent>
                  </Card>
                ) : (
                  chronologicalMessages.map((message) => {
                    // P1-A fix: role is derived ONLY from the server-resolved
                    // viewerParticipantId, never assumed. A message whose
                    // sender isn't the viewer is the business's reply.
                    const isMine = viewerParticipantId != null && message.senderParticipantId === viewerParticipantId;
                    const products = message.metadata?.products ?? [];
                    return (
                      <div key={message.id} className="space-y-1.5">
                      {!isMine && message.metadata?.header && (
                        <p className="text-sm font-semibold" data-testid={`message-header-${message.id}`}>{message.metadata.header}</p>
                      )}
                      {products.length > 0 && !isMine && (message.metadata?.productSections?.length
                        ? message.metadata.productSections.map((sec) => ({ title: sec.title as string | null, items: products.filter((p) => sec.itemIds.includes(p.id)) }))
                        : [{ title: null as string | null, items: products }]).map((group, gi) => (
                        <div key={gi} className="space-y-1" data-testid={gi === 0 ? `customer-product-cards-${message.id}` : undefined}>
                          {group.title && <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" data-testid="product-section-title">{group.title}</p>}
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {group.items.map((p) => (
                            <div key={p.id} className="w-40 shrink-0 overflow-hidden rounded-xl border bg-card">
                              <div className="flex h-24 items-center justify-center bg-muted text-3xl">{p.imageUrl ? <img src={p.imageUrl} alt="" className="h-24 w-full object-cover" /> : "🛍️"}</div>
                              <div className="space-y-1 p-2">
                                <p className="truncate text-sm font-medium">{p.name}</p>
                                <p className="text-sm text-muted-foreground"><PriceTag item={p} /></p>
                                <Button size="sm" variant="outline" className="w-full" onClick={() => setMessageInput(`Hi, I am interested in ${p.name} (${rupees(effectivePrice(p))}).`)}>
                                  Ask about this
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                        </div>
                      ))}
                      {!isMine && message.metadata?.location && (
                        <div className={cn("flex", isMine && "justify-end")}>
                        <a
                          href={`https://www.google.com/maps?q=${message.metadata.location.latitude},${message.metadata.location.longitude}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-primary underline"
                          data-testid={`open-location-${message.id}`}
                        >
                          <MapPin className="w-3.5 h-3.5" aria-hidden />{!isMine && message.metadata.location.name ? `${message.metadata.location.name} · Open in Maps` : "Open in Maps"}
                        </a>
                        </div>
                      )}
                      {!isMine && message.metadata?.offer && (
                        <div className="max-w-[85%] sm:max-w-[70%]"><OfferBanner offer={message.metadata.offer} /></div>
                      )}
                      {/* The original text goes in secondaryContent when a translation is shown.
                          A contact or payment card from the business is shown on its own, like WhatsApp. */}
                      {!(!isMine && (message.metadata?.contact || message.metadata?.payment)) && <ChatMessage
                        role={isMine ? "user" : "assistant"}
                        content={message.translatedContent || message.content}
                        secondaryContent={message.translatedContent ? message.content : null}
                        messageType={message.attachments?.length ? (String(message.attachments[0]?.mimeType ?? "").startsWith("audio/") ? "voice_note" : "attachment") : "text"}
                        onMediaPlay={!isMine && String(message.attachments?.[0]?.mimeType ?? "").startsWith("audio/") ? () => markPlayed(message.id) : undefined}
                        attachmentUrl={message.attachments?.[0]?.url ?? null}
                        attachmentMime={message.attachments?.[0]?.mimeType ?? null}
                        attachmentSize={message.attachments?.[0]?.sizeBytes ?? null}
                        attachmentTitle={message.attachments?.length ? message.content : null}
                        timestamp={new Date(message.createdAt)}
                        // Never the consumer's own username on a business
                        // reply. Only a consumer-safe business identity
                        // (already fetched from GET /api/messaging/business/
                        // :businessId, which projects nothing but
                        // id/name/logoUrl/description) is ever shown here --
                        // no employee name/id/email/phone is available to
                        // this component at all. Omitted entirely (not a
                        // fallback label) when unavailable, and omitted for
                        // the consumer's own messages, matching the
                        // no-name-badge-for-"me" convention this component
                        // already had no counter-example against.
                        senderName={isMine ? undefined : businessName}
                        status={isMine && message.deliveryToBusiness ? TICK_LABEL[message.deliveryToBusiness] ?? null : null}
                      />}
                      {!isMine && message.metadata?.footer && (
                        <p className="text-xs text-muted-foreground" data-testid={`message-footer-${message.id}`}>{message.metadata.footer}</p>
                      )}
                      {isMine && message.metadata?.location && (
                        <div className={cn("flex", isMine && "justify-end")}>
                        <a
                          href={`https://www.google.com/maps?q=${message.metadata.location.latitude},${message.metadata.location.longitude}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-primary underline"
                          data-testid={`open-location-${message.id}`}
                        >
                          <MapPin className="w-3.5 h-3.5" aria-hidden />{!isMine && message.metadata.location.name ? `${message.metadata.location.name} · Open in Maps` : "Open in Maps"}
                        </a>
                        </div>
                      )}
                      {!isMine && (message.metadata?.buttons?.length || message.metadata?.list || message.metadata?.contact || message.metadata?.contacts?.length || message.metadata?.carousel || message.metadata?.addressRequest || message.metadata?.payment || message.metadata?.locationRequest
                        || message.metadata?.form || message.metadata?.callPermissionRequest || message.metadata?.callPermissionReconsider || message.metadata?.callPermissionRevoked) && (
                        <div className="max-w-[85%] sm:max-w-[70%]" data-testid={`business-extras-${message.id}`}>
                          {message.metadata?.buttons?.length ? (
                            <MessageButtons buttons={message.metadata.buttons} tappedId={tappedReply(message.id)} onReply={(id) => replyWithButton(message.id, id)} offerEnded={offerEnded(message.metadata.offer)} />
                          ) : null}
                          {message.metadata?.list && (
                            <MessageListMenu list={message.metadata.list} pickedId={tappedReply(message.id)} onPick={(id) => replyWithButton(message.id, id)} />
                          )}
                          {message.metadata?.locationRequest && (
                            <LocationRequestButton sent={sentLocationAfter(message)} onSend={(loc) => sendLocation(message.id, loc)} />
                          )}
                          {message.metadata?.contact && <ContactCard contact={message.metadata.contact} />}
                          {message.metadata?.contacts?.length ? <ContactCards contacts={message.metadata.contacts} /> : null}
                          {message.metadata?.carousel && (
                            <CarouselCards cards={message.metadata.carousel.cards} tappedId={tappedReply(message.id)} onReply={(id) => replyWithButton(message.id, id)} />
                          )}
                          {message.messageType === "form" && message.metadata?.form && (
                            <FormMessageCard form={message.metadata.form} submitted={formAnswered(message.id)} onSubmit={(a) => submitForm(message.id, a)} />
                          )}
                          {message.metadata?.callPermissionRequest && (
                            <CallPermissionCard answered={callPermissionAnswer(message.id)} onAnswer={(r, perm) => answerCallPermission(message.id, r, perm)} />
                          )}
                          {(message.metadata?.callPermissionReconsider || message.metadata?.callPermissionRevoked) && (
                            <CallPermissionCard title="Change whether this business may call you" onAnswer={(r, perm) => answerCallPermission(undefined, r, perm)} />
                          )}
                          {message.metadata?.addressRequest && (
                            <AddressRequestButton sent={sentAddressAfter(message)} onSend={(a) => sendAddress(message.id, a)} />
                          )}
                          {message.metadata?.payment && (
                            <PaymentCard payment={message.metadata.payment} onPaid={(ref) => sayPaid(message.metadata!.payment!.requestId, ref)} />
                          )}
                          {(message.metadata?.contact || message.metadata?.payment) && (
                            <p className="text-[11px] text-muted-foreground mt-1">
                              {businessName ? `${businessName} · ` : ""}{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                            </p>
                          )}
                        </div>
                      )}
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>
            </ScrollArea>

            <div className="border-t bg-background/80 backdrop-blur-md p-4">
              {(() => {
                // Ice breakers: shown until the customer has written to this business (like WhatsApp).
                const msgs = messagesQuery.data?.messages ?? [];
                const wroteBefore = viewerParticipantId != null && msgs.some((m) => m.senderParticipantId === viewerParticipantId);
                const ice = profile?.iceBreakers ?? [];
                const typed = messageInput.trimStart();
                const cmds = typed.startsWith("/") && !typed.includes(" ")
                  ? (profile?.commands ?? []).filter((c) => c.command.startsWith(typed.slice(1).toLowerCase()))
                  : [];
                return (
                  <>
                    {!wroteBefore && ice.length > 0 && !messageInput && (
                      <div className="max-w-2xl mx-auto mb-2 flex flex-wrap gap-2" data-testid="ice-breakers">
                        {ice.map((q) => (
                          <Button key={q} size="sm" variant="outline" className="rounded-full" disabled={sendMessageMutation.isPending}
                            onClick={() => sendMessageMutation.mutate(q)}>{q}</Button>
                        ))}
                      </div>
                    )}
                    {cmds.length > 0 && (
                      <ul className="max-w-2xl mx-auto mb-2 rounded-md border bg-card max-h-48 overflow-y-auto" role="listbox" aria-label="Commands" data-testid="command-suggestions">
                        {cmds.map((c) => (
                          <li key={c.command}>
                            <button type="button" className="w-full text-left px-3 py-2 hover:bg-muted text-sm" onClick={() => setMessageInput(`/${c.command}`)}>
                              <span className="font-semibold text-primary">/{c.command}</span> <span className="text-muted-foreground">{c.hint}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                );
              })()}
              <div className="max-w-2xl mx-auto flex gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.xls,.xlsx,.txt"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) sendFileMutation.mutate(file);
                  }}
                  data-testid="input-business-chat-file"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading || sendFileMutation.isPending}
                  aria-label="Attach a photo or file"
                  data-testid="button-business-chat-attach"
                >
                  {isUploading || sendFileMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Paperclip className="w-4 h-4" />}
                </Button>
                <Input
                  value={messageInput}
                  onChange={(event) => setMessageInput(event.target.value)}
                  placeholder="Type your message..."
                  maxLength={MAX_MESSAGE_LENGTH}
                  disabled={sendMessageMutation.isPending}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      handleSend();
                    }
                  }}
                  data-testid="input-business-chat-message"
                />
                <Button
                  onClick={handleSend}
                  disabled={!messageInput.trim() || sendMessageMutation.isPending}
                  data-testid="button-send-business-chat"
                >
                  {sendMessageMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </Button>
              </div>
            </div>
          </>
        )}
      </main>

      <Dialog open={catalogOpen} onOpenChange={setCatalogOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{headerName} — catalog</DialogTitle></DialogHeader>
          <ul className="space-y-3" data-testid="list-business-catalog">
            {catalog.map((item) => (
              <li key={item.id} className="flex gap-3 rounded-lg border p-3">
                {item.imageUrl ? (
                  <img src={item.imageUrl} alt="" className="w-16 h-16 rounded-md object-cover shrink-0" />
                ) : (
                  <div className="w-16 h-16 rounded-md bg-muted flex items-center justify-center shrink-0"><ShoppingBag className="w-6 h-6 text-muted-foreground" /></div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{item.name}</p>
                  <p className="text-sm text-primary"><PriceTag item={item} /></p>
                  {item.link && <a href={item.link} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">More details</a>}
                  {item.description && <p className="text-xs text-muted-foreground line-clamp-2">{item.description}</p>}
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    onClick={() => { setMessageInput(`Hi, I am interested in ${item.name} (${rupees(effectivePrice(item))}).`); setCatalogOpen(false); }}
                  >
                    Ask about this
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}
