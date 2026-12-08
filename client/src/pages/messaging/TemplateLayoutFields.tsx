import { useRef } from "react";
import { ImagePlus, Loader2, LocateFixed, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUpload } from "@/hooks/use-upload";

/**
 * The WhatsApp template layouts beyond plain text, for the "New template" form:
 *  - carousel: text above 2–10 cards, each a photo or video, short text and one button
 *  - offer:    limited-time offer (marketing): offer line up to 16 characters and how long it runs
 *  - location: a map pin as the header
 *  - call_permission: asks the customer to allow calls (Allow for 7 days / Always / Don't allow)
 * The server checks the same rules (template-send.ts templateLayoutError).
 */
export type LayoutKind = "standard" | "carousel" | "offer" | "location" | "call_permission";
export type CarouselCardDraft = { url: string; name: string; mimeType: string; body: string; buttonTitle: string; buttonUrl: string };
export type LayoutState = {
  kind: LayoutKind;
  cardButton: "url" | "quick_reply";
  cards: CarouselCardDraft[];
  offerText: string;
  offerHours: string;
  lat: string; lng: string; placeName: string; placeAddress: string;
};
export const emptyLayout: LayoutState = { kind: "standard", cardButton: "url", cards: [], offerText: "", offerHours: "48", lat: "", lng: "", placeName: "", placeAddress: "" };

/** What's wrong with the layout, or null. `buttons` are the template's own buttons (the offer needs a website one). */
export function layoutProblem(s: LayoutState, buttons: Array<{ type: string; code?: string }>, content: string): string | null {
  if (s.kind === "carousel") {
    if (s.cards.length < 2) return "A carousel needs at least 2 cards";
    if (new Set(s.cards.map((c) => c.mimeType.split("/")[0])).size > 1) return "Use photos on every card, or videos on every card";
    for (const c of s.cards) {
      if (!c.buttonTitle.trim()) return "Each card needs a button label";
      if (s.cardButton === "url" && !/^https:\/\/\S+\.\S+/.test(c.buttonUrl)) return "Card website buttons need a link starting with https://";
    }
  }
  if (s.kind === "offer") {
    if (!s.offerText.trim()) return "Write the offer line (e.g. 20% off)";
    if (content.length > 600) return "An offer's message is up to 600 characters";
    if (!buttons.some((b) => b.type === "url")) return "An offer needs an Open website button";
    if (buttons.some((b) => b.type === "copy_code" && (b.code ?? "").length > 15)) return "An offer code is up to 15 characters";
    const h = Number(s.offerHours);
    if (s.offerHours && (!Number.isInteger(h) || h < 1 || h > 720)) return "The offer runs 1 to 720 hours";
  }
  if (s.kind === "location") {
    const lat = Number(s.lat), lng = Number(s.lng);
    if (!s.lat || !s.lng || !(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) return "Set the shop's location";
  }
  return null;
}

/** The request fields for the server (merged into the template draft). */
export function layoutPayload(s: LayoutState): Record<string, unknown> {
  if (s.kind === "carousel") {
    return {
      carousel: {
        cards: s.cards.map((c, i) => ({
          media: { url: c.url, mimeType: c.mimeType },
          ...(c.body.trim() ? { body: c.body.trim() } : {}),
          buttons: [s.cardButton === "url"
            ? { type: "url", title: c.buttonTitle.trim(), url: c.buttonUrl.trim() }
            : { type: "quick_reply", id: `card${i + 1}_${c.buttonTitle.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`.slice(0, 40), title: c.buttonTitle.trim() }],
        })),
      },
    };
  }
  if (s.kind === "offer") return { offer: { text: s.offerText.trim(), ...(s.offerHours ? { validHours: Number(s.offerHours) } : {}) } };
  if (s.kind === "call_permission") return { callPermission: true };
  if (s.kind === "location") {
    return { headerLocation: { latitude: Number(s.lat), longitude: Number(s.lng), ...(s.placeName.trim() ? { name: s.placeName.trim() } : {}), ...(s.placeAddress.trim() ? { address: s.placeAddress.trim() } : {}) } };
  }
  return {};
}

export function TemplateLayoutFields({ value, onChange, category, onProblem }: {
  value: LayoutState; onChange: (s: LayoutState) => void; category: string; onProblem: (title: string, description: string) => void;
}) {
  const { uploadFile, isUploading } = useUpload();
  const cardInput = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<LayoutState>) => onChange({ ...value, ...patch });
  const setCard = (i: number, patch: Partial<CarouselCardDraft>) => set({ cards: value.cards.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  return (
    <div className="space-y-2" data-testid="template-layout">
      <Label>Layout</Label>
      <Select value={value.kind} onValueChange={(kind) => set({ kind: kind as LayoutKind })}>
        <SelectTrigger aria-label="Template layout" data-testid="select-template-layout"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="standard">Standard (text, photo, buttons)</SelectItem>
          <SelectItem value="carousel">Carousel (2–10 cards)</SelectItem>
          {category === "marketing" && <SelectItem value="offer">Limited-time offer</SelectItem>}
          <SelectItem value="location">Location at the top</SelectItem>
          <SelectItem value="call_permission">Ask to call (call permission)</SelectItem>
        </SelectContent>
      </Select>
      {value.kind === "call_permission" && (
        <p className="text-xs text-muted-foreground" data-testid="template-call-permission-note">
          The customer gets Allow for 7 days / Always allow / Don't allow under your text. You can ask one customer at a time: once a day, twice a week. Not for broadcasts.
        </p>
      )}

      {value.kind === "carousel" && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">The message above shows first, then the cards side by side. Each card has a photo or video, short text and one button.</p>
          <Select value={value.cardButton} onValueChange={(b) => set({ cardButton: b as LayoutState["cardButton"] })}>
            <SelectTrigger aria-label="Card button"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="url">Card button opens a website</SelectItem>
              <SelectItem value="quick_reply">Card button is a quick reply</SelectItem>
            </SelectContent>
          </Select>
          <input
            ref={cardInput}
            type="file"
            className="hidden"
            accept="image/jpeg,image/png,image/webp,video/mp4"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              const limit = file.type === "video/mp4" ? 16 : 5;
              if (file.size > limit * 1024 * 1024) { onProblem("File too big", `Keep it under ${limit} MB.`); return; }
              const up = await uploadFile(file);
              if (!up) { onProblem("Upload failed", "Try again."); return; }
              set({ cards: [...value.cards, { url: up.objectPath, name: file.name, mimeType: file.type, body: "", buttonTitle: "", buttonUrl: "" }] });
            }}
          />
          {value.cards.map((c, i) => (
            <div key={i} className="rounded-md border p-2 space-y-2" data-testid={`template-card-${i}`}>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium">Card {i + 1}</span>
                <span className="text-xs text-muted-foreground truncate flex-1">{c.name}</span>
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove card ${i + 1}`} onClick={() => set({ cards: value.cards.filter((_, j) => j !== i) })}><Trash2 className="w-4 h-4" /></Button>
              </div>
              <Textarea aria-label={`Card ${i + 1} text`} rows={2} maxLength={160} placeholder="Silk saree, ₹2,499" value={c.body} onChange={(e) => setCard(i, { body: e.target.value })} />
              <Input aria-label={`Card ${i + 1} button label`} maxLength={25} placeholder={value.cardButton === "url" ? "Buy now" : "I want this"} value={c.buttonTitle} onChange={(e) => setCard(i, { buttonTitle: e.target.value })} />
              {value.cardButton === "url" && <Input aria-label={`Card ${i + 1} website link`} placeholder="https://yourshop.in/item" value={c.buttonUrl} onChange={(e) => setCard(i, { buttonUrl: e.target.value })} />}
            </div>
          ))}
          {value.cards.length < 10 && (
            <Button type="button" variant="outline" size="sm" disabled={isUploading} onClick={() => cardInput.current?.click()} data-testid="button-template-add-card">
              {isUploading ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : value.cards.length ? <Plus className="w-4 h-4 mr-1.5" /> : <ImagePlus className="w-4 h-4 mr-1.5" />}Add card (photo or video)
            </Button>
          )}
        </div>
      )}

      {value.kind === "offer" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div><Label htmlFor="tpl-offer">Offer line</Label><Input id="tpl-offer" maxLength={16} placeholder="20% off today" value={value.offerText} onChange={(e) => set({ offerText: e.target.value })} data-testid="input-template-offer" /></div>
          <div><Label htmlFor="tpl-offer-hours">Runs for (hours after sending)</Label><Input id="tpl-offer-hours" inputMode="numeric" value={value.offerHours} onChange={(e) => set({ offerHours: e.target.value.replace(/\D/g, "") })} data-testid="input-template-offer-hours" /></div>
          <p className="text-xs text-muted-foreground sm:col-span-2">Customers see a countdown; when it ends the code can't be copied. Add an Open website button (and optionally a Copy code, up to 15 characters). No footer.</p>
        </div>
      )}

      {value.kind === "location" && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Input aria-label="Latitude" inputMode="decimal" placeholder="Latitude" value={value.lat} onChange={(e) => set({ lat: e.target.value })} data-testid="input-template-lat" />
            <Input aria-label="Longitude" inputMode="decimal" placeholder="Longitude" value={value.lng} onChange={(e) => set({ lng: e.target.value })} data-testid="input-template-lng" />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigator.geolocation?.getCurrentPosition(
              (p) => set({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6) }),
              () => onProblem("Location not available", "Allow location access, or type the numbers from Google Maps."),
            )}
          >
            <LocateFixed className="w-4 h-4 mr-1.5" />Use where I am now
          </Button>
          <Input aria-label="Place name" maxLength={100} placeholder="Ravi Sweets, Ameerpet" value={value.placeName} onChange={(e) => set({ placeName: e.target.value })} />
          <Input aria-label="Place address" maxLength={300} placeholder="Shop 4, Main Road, Hyderabad" value={value.placeAddress} onChange={(e) => set({ placeAddress: e.target.value })} />
        </div>
      )}
    </div>
  );
}
