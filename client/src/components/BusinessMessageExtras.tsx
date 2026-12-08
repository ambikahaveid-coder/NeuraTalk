import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, ExternalLink, IndianRupee, List, MapPin, Phone, Reply, Tag, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useAuthedObjectUrl } from "@/lib/authed-media";

/**
 * Extras under a business message, shared by the customer's chat page and
 * the business inbox: reply buttons, list menus, contact cards and UPI
 * payment cards. The customer can tap; the business only sees them.
 */

export type MessageButton = { type: "quick_reply" | "url" | "call" | "copy_code"; id?: string; title: string; url?: string; phone?: string; code?: string };
export type MessageList = { button: string; sections: Array<{ title?: string; rows: Array<{ id: string; title: string; description?: string }> }> };
export type MessageContact = { name: string; phone: string; email?: string; organization?: string };
export type MessagePayment = {
  requestId: number; amountPaise: number; note?: string | null; upiId: string; payeeName: string;
  status: "requested" | "customer_paid" | "paid" | "cancelled"; upiLink: string; reference: string;
};
export type CarouselCard = { media: { url: string; mimeType: string }; body?: string; buttons: MessageButton[] };
export type DeliveryAddress = {
  name: string; phone_number: string; in_pin_code: string; house_number?: string; floor_number?: string; tower_number?: string;
  building_name?: string; address: string; landmark_area?: string; city: string; state: string;
};
export type ExtrasMeta = {
  buttons?: MessageButton[]; list?: MessageList; contact?: MessageContact; payment?: MessagePayment; locationRequest?: boolean;
  contacts?: MessageContact[]; carousel?: { cards: CarouselCard[] }; addressRequest?: { country: string }; address?: DeliveryAddress;
  productSections?: Array<{ title: string; itemIds: number[] }>; header?: string; footer?: string; layout?: "list" | "carousel";
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  buttonReply?: { messageId: number; buttonId: string; title?: string };
  offer?: MessageOffer;
};
export type MessageOffer = { text: string; expiresAt?: string };

/** Has a limited-time offer ended? */
export function offerEnded(offer?: MessageOffer | null, now = Date.now()): boolean {
  return !!offer?.expiresAt && new Date(offer.expiresAt).getTime() <= now;
}

/** "Ends in 2 days 5 hours" for a limited-time offer. */
export function offerCountdown(expiresAt: string, now = Date.now()): string {
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return "Offer ended";
  const mins = Math.floor(ms / 60_000), hours = Math.floor(mins / 60), days = Math.floor(hours / 24);
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (days > 0) return `Ends in ${part(days, "day")}${hours % 24 ? ` ${part(hours % 24, "hour")}` : ""}`;
  if (hours > 0) return `Ends in ${part(hours, "hour")}${mins % 60 ? ` ${part(mins % 60, "minute")}` : ""}`;
  return `Ends in ${part(Math.max(1, mins), "minute")}`;
}

/** The offer line and countdown above a limited-time offer (WhatsApp limited_time_offer). */
export function OfferBanner({ offer }: { offer: MessageOffer }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!offer.expiresAt) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [offer.expiresAt]);
  const ended = offerEnded(offer, now);
  return (
    <div className={cn("flex items-center gap-2 rounded-md px-2.5 py-1.5 mb-1.5 border", ended ? "border-border bg-muted text-muted-foreground" : "border-primary/30 bg-primary/10")} data-testid="message-offer">
      <Tag className="w-4 h-4 shrink-0" />
      <div className="min-w-0">
        <p className="text-sm font-semibold truncate" data-testid="message-offer-text">{offer.text}</p>
        {offer.expiresAt && <p className="text-xs" data-testid="message-offer-countdown">{offerCountdown(offer.expiresAt, now)}</p>}
      </div>
    </div>
  );
}

/** The price a customer pays: the sale price when there is one. */
export const effectivePrice = (i: { pricePaise: number | null; salePricePaise?: number | null }) => i.salePricePaise ?? i.pricePaise;

/** "₹499 ₹699" with the old price struck through when on sale (like WhatsApp's catalog). */
export function PriceTag({ item, className }: { item: { pricePaise: number | null; salePricePaise?: number | null }; className?: string }) {
  if (item.pricePaise == null) return <span className={cn("text-muted-foreground", className)}>Price on request</span>;
  if (item.salePricePaise == null) return <span className={className}>{rupeesText(item.pricePaise)}</span>;
  return (
    <span className={cn("inline-flex items-baseline gap-1.5", className)} data-testid="price-sale">
      <span className="font-semibold text-green-600 dark:text-green-400">{rupeesText(item.salePricePaise)}</span>
      <span className="text-xs text-muted-foreground line-through">{rupeesText(item.pricePaise)}</span>
    </span>
  );
}

export const rupeesText = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: paise % 100 ? 2 : 0 })}`;

export function MessageButtons({ buttons, tappedId, onReply, offerEnded }: { buttons: MessageButton[]; tappedId?: string | null; onReply?: (id: string) => void; offerEnded?: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  // Like WhatsApp: with more than 3 buttons, show 2 and "See all options".
  const shown = buttons.length > 3 && !showAll ? buttons.slice(0, 2) : buttons;
  return (
    <div className="flex flex-col gap-1.5 mt-1.5" data-testid="message-buttons">
      {shown.map((b, i) => {
        const icon = b.type === "url" ? <ExternalLink className="w-3.5 h-3.5" /> : b.type === "call" ? <Phone className="w-3.5 h-3.5" /> : b.type === "copy_code" ? <Copy className="w-3.5 h-3.5" /> : <Reply className="w-3.5 h-3.5" />;
        if (b.type === "copy_code" && b.code && offerEnded) {
          // Like WhatsApp: an ended offer's code can't be copied any more.
          return <Button key={i} variant="outline" size="sm" disabled data-testid="message-copy-code-ended">{icon}<span className="ml-1.5">Offer ended</span></Button>;
        }
        if (b.type === "copy_code" && b.code) {
          return (
            <Button
              key={i}
              variant="outline"
              size="sm"
              data-testid="message-copy-code"
              onClick={() => {
                void navigator.clipboard?.writeText(b.code!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => undefined);
              }}
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : icon}
              <span className="ml-1.5">{copied ? "Copied" : b.title}</span>
              <span className="ml-1.5 font-mono text-xs text-muted-foreground">{b.code}</span>
            </Button>
          );
        }
        if (b.type === "url" && b.url) {
          return <Button key={i} asChild variant="outline" size="sm"><a href={b.url} target="_blank" rel="noopener noreferrer">{icon}<span className="ml-1.5">{b.title}</span></a></Button>;
        }
        if (b.type === "call" && b.phone) {
          return <Button key={i} asChild variant="outline" size="sm"><a href={`tel:${b.phone.replace(/\s/g, "")}`}>{icon}<span className="ml-1.5">{b.title}</span></a></Button>;
        }
        return (
          <Button
            key={i}
            variant="outline"
            size="sm"
            className={cn(tappedId && tappedId === b.id && "border-primary")}
            disabled={!onReply || !!tappedId}
            onClick={() => b.id && onReply?.(b.id)}
          >
            {icon}<span className="ml-1.5">{b.title}</span>
          </Button>
        );
      })}
      {buttons.length > 3 && !showAll && (
        <Button variant="ghost" size="sm" onClick={() => setShowAll(true)} data-testid="message-buttons-all">
          <List className="w-3.5 h-3.5" /><span className="ml-1.5">See all options</span>
        </Button>
      )}
    </div>
  );
}

/** "Send location" under a business message that asked for it. */
export function LocationRequestButton({ onSend, sent }: { onSend?: (loc: { latitude: number; longitude: number }) => Promise<void>; sent?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function share() {
    if (!onSend) return;
    if (!navigator.geolocation) { setError("This browser can't share a location."); return; }
    setBusy(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onSend({ latitude: pos.coords.latitude, longitude: pos.coords.longitude })
          .catch((e) => setError(e instanceof Error ? e.message : "Could not send."))
          .finally(() => setBusy(false));
      },
      () => { setBusy(false); setError("Allow location access in your browser, then try again."); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }
  return (
    <div className="mt-1.5">
      <Button variant="outline" size="sm" className="w-full" disabled={!onSend || busy || sent} onClick={share} data-testid="message-location-request">
        <MapPin className="w-3.5 h-3.5" /><span className="ml-1.5">{sent ? "Location sent" : busy ? "Finding you…" : "Send location"}</span>
      </Button>
      {error && <p className="text-xs text-destructive mt-1" role="alert">{error}</p>}
    </div>
  );
}

export function MessageListMenu({ list, pickedId, onPick }: { list: MessageList; pickedId?: string | null; onPick?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="mt-1.5 w-full" onClick={() => setOpen(true)} data-testid="message-list-open">
        <List className="w-4 h-4 mr-1.5" />{list.button}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{list.button}</DialogTitle></DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto space-y-3">
            {list.sections.map((s, si) => (
              <div key={si}>
                {s.title && <p className="text-xs font-semibold uppercase text-primary mb-1">{s.title}</p>}
                <div className="divide-y rounded-md border">
                  {s.rows.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      disabled={!onPick || !!pickedId}
                      onClick={() => { onPick?.(r.id); setOpen(false); }}
                      className={cn("w-full text-left px-3 py-2 hover:bg-muted disabled:hover:bg-transparent disabled:cursor-default", pickedId === r.id && "bg-primary/10")}
                      data-testid={`message-list-row-${r.id}`}
                    >
                      <p className="text-sm font-medium">{r.title}</p>
                      {r.description && <p className="text-xs text-muted-foreground">{r.description}</p>}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ContactCard({ contact }: { contact: MessageContact }) {
  return (
    <div className="mt-1.5 flex items-center gap-3 rounded-lg bg-primary/10 p-2.5" data-testid="message-contact">
      <div className="w-9 h-9 shrink-0 rounded-full bg-primary text-primary-foreground flex items-center justify-center"><User className="w-5 h-5" /></div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold truncate">{contact.name}</p>
        {contact.organization && <p className="text-xs text-muted-foreground truncate">{contact.organization}</p>}
        <p className="text-xs text-muted-foreground">{contact.phone}</p>
      </div>
      <Button asChild variant="ghost" size="icon" aria-label={`Call ${contact.name}`}>
        <a href={`tel:${contact.phone.replace(/\s/g, "")}`}><Phone className="w-4 h-4" /></a>
      </Button>
    </div>
  );
}

const STATUS_CUSTOMER: Record<MessagePayment["status"], string> = {
  requested: "Waiting for payment",
  customer_paid: "You said you paid · the business is checking",
  paid: "Paid ✓",
  cancelled: "Cancelled",
};
const STATUS_BUSINESS: Record<MessagePayment["status"], string> = {
  requested: "Waiting for the customer",
  customer_paid: "Customer says they paid · check your bank",
  paid: "Paid ✓",
  cancelled: "Cancelled",
};

/**
 * UPI payment request. Customer: scan the QR with any UPI app (or tap Pay on
 * a phone), then "I've paid". Business: confirm once the money arrived.
 */
export function PaymentCard({ payment, onPaid, onSettle }: {
  payment: MessagePayment;
  /** Customer view. */
  onPaid?: (reference: string | undefined) => Promise<void>;
  /** Business view. */
  onSettle?: (status: "paid" | "cancelled") => void;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const business = !!onSettle;
  const canPay = !business && !!onPaid && payment.status === "requested";
  const open = payment.status === "requested" || payment.status === "customer_paid";

  useEffect(() => {
    if (!canPay) return;
    let alive = true;
    QRCode.toDataURL(payment.upiLink, { margin: 1, width: 180 }).then((d) => { if (alive) setQr(d); }).catch(() => undefined);
    return () => { alive = false; };
  }, [canPay, payment.upiLink]);

  async function confirmPaid() {
    setBusy(true);
    setError(null);
    try {
      await onPaid?.(reference.trim() || undefined);
      setAsking(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send.");
    } finally {
      setBusy(false);
    }
  }

  const tone = payment.status === "paid" ? "text-green-600" : payment.status === "cancelled" ? "text-muted-foreground" : "text-orange-600";
  return (
    <div className="mt-1.5 rounded-lg border bg-card p-3 space-y-1.5" data-testid="message-payment">
      <div className="flex items-center gap-1">
        <IndianRupee className="w-4 h-4 text-primary" aria-hidden />
        <span className="text-xl font-bold">{rupeesText(payment.amountPaise).slice(1)}</span>
      </div>
      {payment.note && <p className="text-sm text-muted-foreground">{payment.note}</p>}
      <p className="text-xs text-muted-foreground">To {payment.payeeName} · {payment.upiId}</p>
      <p className={cn("text-sm font-semibold", tone)} data-testid="payment-status">{(business ? STATUS_BUSINESS : STATUS_CUSTOMER)[payment.status]}</p>
      {canPay && (
        <div className="space-y-2 pt-1">
          {qr && (
            <div className="flex flex-col items-center gap-1">
              <img src={qr} alt="UPI QR code to pay" className="w-40 h-40 rounded bg-white p-1" />
              <p className="text-xs text-muted-foreground">Scan with any UPI app</p>
            </div>
          )}
          <Button asChild className="w-full md:hidden"><a href={payment.upiLink}>Pay with UPI app</a></Button>
          <Button variant="outline" className="w-full" onClick={() => setAsking(true)} data-testid="payment-i-paid">I've paid</Button>
        </div>
      )}
      {business && open && (
        <div className="flex gap-2 pt-1">
          <Button size="sm" className="flex-1" onClick={() => onSettle?.("paid")} data-testid="payment-received">Money received</Button>
          <Button size="sm" variant="ghost" onClick={() => onSettle?.("cancelled")}>Cancel</Button>
        </div>
      )}
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>I've paid</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">The business will check that {rupeesText(payment.amountPaise)} reached them.</p>
          <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UTR / reference (optional, 12 digits)" maxLength={30} aria-label="UTR or reference" />
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
            <Button onClick={confirmPaid} disabled={busy}>{busy ? "Sending…" : "Tell the business"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}


/**
 * Media carousel from a business (WhatsApp interactive media carousel):
 * swipeable photo/video cards, each with text and a website or quick-reply
 * button. A quick-reply tap is sent back like any reply button.
 */
export function CarouselCards({ cards, tappedId, onReply }: { cards: CarouselCard[]; tappedId?: string | null; onReply?: (id: string) => void }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-1 mt-1.5 snap-x" data-testid="message-carousel">
      {cards.map((c, i) => (
        <div key={i} className="w-56 shrink-0 snap-start overflow-hidden rounded-xl border bg-card">
          <CardMedia media={c.media} />
          <div className="space-y-1.5 p-2">
            {c.body && <p className="text-sm whitespace-pre-wrap">{c.body}</p>}
            <MessageButtons buttons={c.buttons} tappedId={tappedId} onReply={onReply} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A card's photo/video: stored privately, loaded with the viewer's login (same as chat attachments). */
function CardMedia({ media }: { media: { url: string; mimeType: string } }) {
  const { url } = useAuthedObjectUrl(media.url);
  if (!url) return <div className="h-36 w-full animate-pulse bg-muted" aria-hidden />;
  return media.mimeType.startsWith("video/")
    ? <video src={url} controls preload="metadata" className="h-36 w-full bg-black object-cover" />
    : <img src={url} alt="" className="h-36 w-full object-cover" loading="lazy" />;
}

/** Several contact cards in one message (up to 257); the first few, then "Show all". */
export function ContactCards({ contacts }: { contacts: MessageContact[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? contacts : contacts.slice(0, 3);
  return (
    <div className="space-y-1.5" data-testid="message-contacts">
      {shown.map((c, i) => <ContactCard key={`${c.phone}-${i}`} contact={c} />)}
      {contacts.length > 3 && !all && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {contacts.length} contacts</Button>
      )}
    </div>
  );
}

const STATES = ["Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal", "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir", "Ladakh", "Lakshadweep", "Puducherry"];

/**
 * The business asked for a delivery address (WhatsApp address message, India):
 * the customer fills in a short form; it goes back as a reply.
 */
export function AddressRequestButton({ sent, onSend, defaults }: { sent?: boolean; onSend?: (a: DeliveryAddress) => Promise<void>; defaults?: Partial<DeliveryAddress> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [a, setA] = useState<DeliveryAddress>({ name: "", phone_number: "", in_pin_code: "", address: "", city: "", state: "", ...defaults });
  const set = (k: keyof DeliveryAddress) => (e: { target: { value: string } }) => setA({ ...a, [k]: e.target.value });
  const ok = a.name.trim() && /^\+?[0-9 ]{8,16}$/.test(a.phone_number.trim()) && /^[1-9][0-9]{5}$/.test(a.in_pin_code.trim()) && a.address.trim().length >= 3 && a.city.trim().length >= 2 && a.state;
  if (sent) return <p className="mt-1.5 text-xs text-muted-foreground" data-testid="address-sent">Address sent</p>;
  return (
    <>
      <Button size="sm" variant="outline" className="mt-1.5 w-full" disabled={!onSend} onClick={() => setOpen(true)} data-testid="button-send-address">
        <MapPin className="w-3.5 h-3.5 mr-1" />Send address
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Delivery address</DialogTitle></DialogHeader>
          <div className="grid gap-2">
            <Input placeholder="Full name" value={a.name} onChange={set("name")} maxLength={80} aria-label="Full name" data-testid="address-name" />
            <Input placeholder="Phone number" value={a.phone_number} onChange={set("phone_number")} inputMode="tel" maxLength={16} aria-label="Phone number" data-testid="address-phone" />
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="House / flat no." value={a.house_number ?? ""} onChange={set("house_number")} maxLength={40} aria-label="House number" />
              <Input placeholder="Floor" value={a.floor_number ?? ""} onChange={set("floor_number")} maxLength={20} aria-label="Floor" />
            </div>
            <Input placeholder="Building / apartment" value={a.building_name ?? ""} onChange={set("building_name")} maxLength={80} aria-label="Building" />
            <Input placeholder="Street, area" value={a.address} onChange={set("address")} maxLength={300} aria-label="Street and area" data-testid="address-street" />
            <Input placeholder="Landmark (optional)" value={a.landmark_area ?? ""} onChange={set("landmark_area")} maxLength={120} aria-label="Landmark" />
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="City" value={a.city} onChange={set("city")} maxLength={60} aria-label="City" data-testid="address-city" />
              <Input placeholder="PIN code" value={a.in_pin_code} onChange={set("in_pin_code")} inputMode="numeric" maxLength={6} aria-label="PIN code" data-testid="address-pin" />
            </div>
            <select className="h-9 rounded-md border bg-background px-3 text-sm" value={a.state} onChange={set("state")} aria-label="State" data-testid="address-state">
              <option value="">State</option>
              {STATES.map((st) => <option key={st} value={st}>{st}</option>)}
            </select>
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!ok || busy} data-testid="button-address-submit" onClick={async () => {
              setBusy(true); setError(null);
              const clean = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]).filter(([, v]) => v !== "")) as DeliveryAddress;
              try { await onSend!(clean); setOpen(false); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
            }}>Send</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
