import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { 
  Code, 
  Copy, 
  Key, 
  Phone, 
  Video, 
  Languages, 
  Webhook,
  BookOpen,
  Terminal,
  Zap,
  Shield,
  Globe,
  RefreshCw,
  ArrowLeft,
  Sparkles
} from "lucide-react";

const API_ENDPOINTS = [
  {
    category: "Business API — /api/v1/me (your business; header X-API-Key). GET /api/v1/me lists every endpoint",
    endpoints: [
      { method: "GET", path: "/api/v1/me/conversations", description: "Your customer conversations, newest first (?limit=, ?offset=, ?assignment=all).", body: null, response: { success: true, conversations: [{ id: 31, customer: { id: 17, name: "Ravi" }, lastMessage: { content: "Is it ready?" }, unreadCount: 1 }] } },
      { method: "GET", path: "/api/v1/me/conversations/31/messages", description: "Message history. Customer messages include translatedContent in your language; content keeps the original.", body: null, response: { success: true, messages: [{ id: 901, content: "రెడీ నా?", translatedContent: "Is it ready?", messageType: "text" }] } },
      { method: "POST", path: "/api/v1/me/conversations/31/messages", description: "Reply within 24 hours: text, up to 3 buttons (quick reply, website, call, copy code), a list menu, a location or a location request (requestLocation: true), an attachment (see /media), a contact card, a sticker, or a reply to a message.", body: { content: "Yes, ready for pickup.", replyToMessageId: 901, buttons: [{ type: "quick_reply", id: "coming", title: "I'm coming" }] }, response: { success: true, message: { id: 902, messageType: "text", replyToMessageId: 901 } } },
      { method: "POST", path: "/api/v1/me/conversations/31/messages", description: "List menu: one button opens up to 10 options; the chosen option comes back as the customer's reply (metadata.buttonReply.buttonId).", body: { content: "What would you like?", list: { button: "View menu", sections: [{ title: "Tiffins", rows: [{ id: "idli", title: "Idli", description: "2 pcs" }, { id: "dosa", title: "Masala dosa" }] }] } }, response: { success: true, message: { id: 903, metadata: { list: { button: "View menu" } } } } },
      { method: "POST", path: "/api/v1/me/conversations/31/messages", description: "Contact card.", body: { contact: { name: "Delivery – Suresh", phone: "+91 98765 43210", organization: "Sri Sai Tiffins" } }, response: { success: true, message: { id: 904, content: "👤 Delivery – Suresh" } } },
      { method: "POST", path: "/api/v1/me/conversations/31/read", description: "Mark the customer's messages as read (blue ticks). Read history with ?markRead=false to leave them unread.", body: null, response: { success: true, marked: 3 } },
      { method: "POST", path: "/api/v1/me/conversations/31/payment-request", description: "Ask the customer to pay by UPI. The money goes straight to your UPI ID; NeuraTalk never holds it. The customer taps \"I've paid\" (with UTR); you confirm with PATCH /payment-requests/:id { status: \"paid\" }.", body: { amountPaise: 25050, note: "2 idli + dosa" }, response: { success: true, request: { id: 12, status: "requested", reference: "NT12" } } },
      { method: "PATCH", path: "/api/v1/me/payment-requests/12", description: "The money arrived (paid) or withdraw the request (cancelled). The customer is told in the chat.", body: { status: "paid" }, response: { success: true, request: { id: 12, status: "paid" } } },
      { method: "POST", path: "/api/v1/me/media", description: "Get an upload address. PUT the file to uploadURL, then send { attachment: { url: objectPath, mimeType, sizeBytes, title } }.", body: { name: "invoice.pdf", size: 52000, contentType: "application/pdf" }, response: { uploadURL: "https://…", objectPath: "/objects/uploads/…" } },
      { method: "POST", path: "/api/v1/me/conversations/31/template", description: "Send an approved template at any time.", body: { templateVersionId: 42, variables: { order_id: "A-1009" } }, response: { success: true, messageId: 903 } },
      { method: "POST", path: "/api/v1/me/conversations/31/products", description: "Send product cards (photo, today's price, Add to order).", body: { itemIds: [5, 7] }, response: { success: true, message: { id: 904, messageType: "product" } } },
      { method: "POST", path: "/api/v1/me/broadcast-templates", description: "Create a template. NeuraTalk reviews it; it can be sent once approved.", body: { name: "order_ready", category: "utility", content: "Hi {{name}}, order {{order_id}} is ready." }, response: { success: true, templateId: 12, versionId: 42, review: "pending" } },
      { method: "POST", path: "/api/v1/me/customers", description: "Add a customer (also GET/PUT /customers/:id, POST /customers/:id/consent, POST /customers/import).", body: { name: "Ravi", phone: "+919876543210" }, response: { success: true, customer: { id: 17 } } },
      { method: "POST", path: "/api/v1/me/catalog", description: "Add a catalog item (PATCH/DELETE /catalog/:id).", body: { name: "Kaju Barfi 500 g", pricePaise: 45000 }, response: { success: true, item: { id: 5 } } },
      { method: "PATCH", path: "/api/v1/me/orders/77", description: "Move an order forward; the customer sees each step in the chat.", body: { status: "accepted" }, response: { success: true } },
      { method: "GET", path: "/api/v1/me/credits", description: "Wallet balance, plan, your prices and spending (read-only).", body: null, response: { success: true, balancePaise: 250000, plan: { name: "Starter", minutesRemaining: 420 } } },
    ],
  },
  {
    category: "Business Messaging — send header X-API-Key: ntk_ent_…",
    endpoints: [
      {
        method: "GET",
        path: "/api/v1/messaging/templates",
        description: "Your templates that NeuraTalk approved (offers and updates). Only these can start a conversation.",
        body: null,
        response: { success: true, templates: [{ templateVersionId: 42, name: "Order shipped", category: "utility", language: "en", content: "Hi {{name}}, order {{order_id}} is on the way.", variables: [{ name: "order_id", type: "text", required: true }], media: null }] },
      },
      {
        method: "POST",
        path: "/api/v1/messaging/messages",
        description: "Send an approved template to a customer (any time). The customer reads it in their own language inside NeuraTalk. Charged from your wallet at your rate; an empty wallet gives 402, and 403 PAUSED_BY_NEURATALK means NeuraTalk paused your API sending (the reason is in your dashboard).",
        body: { phone: "+919876543210", name: "Ravi", templateVersionId: 42, variables: { order_id: "A-1009" } },
        response: { success: true, message: { id: 9001, customerId: 17, type: "template", chargedPaise: 10 } },
      },
      {
        method: "POST",
        path: "/api/v1/messaging/messages",
        description: "Reply with free text — only within 24 hours of the customer's last message (otherwise 409 SERVICE_WINDOW_CLOSED: send a template).",
        body: { phone: "+919876543210", text: "Your refund is processed." },
        response: { success: true, message: { id: 9002, customerId: 17, type: "text", windowClosesAt: "2026-11-01T10:00:00.000Z" } },
      },
      {
        method: "GET",
        path: "/api/v1/send?apikey=KEY&phone=9876543210&text=order_ready&Params=A-1009,Rs 450",
        description: "One-line Send API for software that can only call a URL (also POST). text = approved template name; Params fill its variables in order ({{name}} comes from the customer). message=... sends free text within 24 hours; stype=auth sends a code. Prefer the X-API-Key header: a key in a URL can end up in logs.",
        body: null,
        response: { success: true, status: "sent", type: "template", messageId: 9004, chargedPaise: 10, notes: [] },
      },
      {
        method: "GET",
        path: "/api/v1/messaging/messages/9001",
        description: "Delivery status of a message: queued, sent, delivered, read or failed.",
        body: null,
        response: { success: true, message: { id: 9001, status: "read", statusAt: "2026-10-31T10:05:00.000Z", failureReason: null } },
      },
      {
        method: "POST",
        path: "/api/v1/messaging/utility-events",
        description: "Transactional update tied to an event (order shipped, booking confirmed). eventReference makes retries safe — the same reference is never sent twice.",
        body: { phone: "+919876543210", eventType: "order_shipped", eventReference: "order-A-1009-shipped", templateVersionId: 42, variables: { order_id: "A-1009" } },
        response: { success: true, duplicate: false, event: { id: 77, status: "sent", messageId: 9003, customerId: 17 } },
      },
      {
        method: "POST",
        path: "/api/v1/messaging/otp",
        description: "Send a one-time code to the customer's NeuraTalk app.",
        body: { phone: "+919876543210", purpose: "login" },
        response: { success: true, challenge: { id: 501, channel: "in_app", status: "sent", expiresAt: "2026-10-31T10:10:00.000Z", customerId: 17 } },
      },
      {
        method: "POST",
        path: "/api/v1/messaging/otp/501/verify",
        description: "Check the code the person typed on your website or app.",
        body: { code: "482913" },
        response: { success: true, verified: true, challenge: { id: 501, status: "verified" } },
      },
    ],
  },
  {
    category: "Partner API (resellers) — /api/v1/partner (header X-Partner-Key: ntk_ptr_…, made in the partner panel). GET /api/v1/partner/endpoints lists every endpoint",
    endpoints: [
      { method: "GET", path: "/api/v1/partner", description: "Your partner account: wallet, wholesale and selling prices, earnings, businesses, pending payments.", body: null, response: { success: true, partner: { id: 5, brandName: "AndhraConnect", walletPaise: 500000 }, wholesaleRates: { marketingPaise: 30, utilityPaise: 8, otpPaise: 10 }, sellingRates: { marketingPaise: 50, utilityPaise: 12, otpPaise: null }, earnings: { todayPaise: 240, last30Paise: 18400 } } },
      { method: "POST", path: "/api/v1/partner/businesses", description: "Create a business for an owner's mobile number. Or share your sign-up link /p/<your-link>/join and businesses join by themselves.", body: { name: "Sri Sai Sweets", ownerPhone: "+919876543210", city: "Guntur" }, response: { success: true, business: { id: 123, name: "Sri Sai Sweets" } } },
      { method: "POST", path: "/api/v1/partner/businesses/123/transfer", description: "Give credit from your wallet (or take unused credit back with direction from_business).", body: { amountPaise: 100000, direction: "to_business" }, response: { success: true, partnerWalletPaise: 400000, businessBalancePaise: 100000 } },
      { method: "PUT", path: "/api/v1/partner/selling-rates", description: "What your businesses pay per delivered message (never below wholesale). You earn the difference, added to your wallet daily. PUT /businesses/123/rates sets one business's price.", body: { marketingPaise: 50, utilityPaise: 12, otpPaise: null }, response: { success: true } },
      { method: "POST", path: "/api/v1/partner/businesses/123/api-keys", description: "Make an API key for the business, then send messages for it with X-API-Key (/api/v1/messaging, /api/v1/me). Shown once.", body: { name: "Billing app" }, response: { success: true, key: "ntk_ent_…", keyId: 9 } },
      { method: "GET", path: "/api/v1/partner/businesses/123", description: "Balance, plan, prices, daily messaging limit and quality, usage by day.", body: null, response: { success: true, business: { id: 123, balancePaise: 100000, messaging: { quality: "high", dailyLimit: 2000 } } } },
      { method: "POST", path: "/api/v1/partner/payments/77/approve", description: "Confirm a business's payment to you (reject with /reject and a reason).", body: {}, response: { success: true, businessBalancePaise: 160000 } },
      { method: "PUT", path: "/api/v1/partner/webhook", description: "Get business.created, business.joined, payment.pending, topup.approved and earnings.settled events (signed X-NeuraTalk-Signature). The secret is shown once.", body: { url: "https://your-server.in/neuratalk" }, response: { success: true, secret: "whsec_…" } },
    ],
  },
  {
    category: "Authentication",
    endpoints: [
      {
        method: "POST",
        path: "/api/auth/otp/request",
        description: "Request OTP for login/signup",
        body: { identifier: "email@example.com", channel: "email" },
        response: { success: true, message: "OTP sent" },
      },
      {
        method: "POST",
        path: "/api/auth/otp/verify",
        description: "Verify OTP and get session token",
        body: { identifier: "email@example.com", channel: "email", code: "123456" },
        response: { success: true, token: "bearer_token", user: {} },
      },
    ],
  },
  {
    category: "Call Management",
    endpoints: [
      {
        method: "POST",
        path: "/api/calls/create",
        description: "Initiate a new translated call",
        body: { 
          calleeIdentifier: "+919876543210",
          callType: "voice",
          myLanguage: "en",
          theirLanguage: "bn",
          translationEnabled: true,
          translationMode: "voice"
        },
        response: {
          callId: "call_123",
          joinMethod: "app_to_pstn",
          livekitUrl: "wss://media.neuratalk.io",
          livekitToken: "lk_token",
          session: {
            callId: "call_123",
            routeType: "app_to_pstn",
            sourceLanguage: "en",
            targetLanguage: "bn",
            translationEnabled: true,
            translationMode: "voice",
            callerIdentityMode: "organization_caller_id",
          },
        },
      },
      {
        method: "GET",
        path: "/api/calls/:callId",
        description: "Get call details and status",
        response: {
          id: "call_123",
          status: "active",
          session: {
            callId: "call_123",
            routeType: "app_to_pstn",
            provider: "msg91_sip",
            sourceLanguage: "en",
            targetLanguage: "bn",
            durationSeconds: 120,
            caller: { externalId: "user_42", phoneNumber: "+919999999999" },
            callee: { externalId: "+919876543210", phoneNumber: "+919876543210" },
          },
        },
      },
      {
        method: "POST",
        path: "/api/calls/:callId/end",
        description: "End an active call",
        response: { success: true, duration: 300 },
      },
    ],
  },
  // Only endpoints that exist on the server are listed here (checked against
  // the live server). Meeting, standalone translation and voice-profile APIs
  // were listed before but never existed; they return once they are built.
];

const SDK_EXAMPLES = {
  javascript: `// npm install @neuratalk/sdk   (sdks/typescript in the NeuraTalk repo)
import { BusinessClient, PartnerClient, verifyWebhookSignature } from '@neuratalk/sdk';

// Your business (header X-API-Key) — like the WhatsApp Cloud API
const biz = new BusinessClient({ apiKey: process.env.NEURATALK_API_KEY });
await biz.sendTemplate({ phone: '+919876543210' }, 42, { name: 'Ravi', order_id: 'A-1009' });
await biz.sendText({ customerId: 17 }, 'Ready for pickup', {
  buttons: [{ type: 'quick_reply', id: 'coming', title: "I'm coming" }],
});
const { challenge } = await biz.sendOtp({ phone: '+919876543210' }, 'login');
await biz.verifyOtp(challenge.id, '482913');

// Resellers (header X-Partner-Key)
const partner = new PartnerClient({ partnerKey: process.env.NEURATALK_PARTNER_KEY });
const { business } = await partner.createBusiness({ name: 'Sri Sai Sweets', ownerPhone: '+919812345678' });
await partner.giveCredit(business.id, 100000);          // paise = ₹1,000
const { key } = await partner.createBusinessApiKey(business.id);

// Webhook check (raw body!)
verifyWebhookSignature(rawBody, req.get('X-NeuraTalk-Signature'), secret);`,

  python: `# pip install neuratalk   (sdks/python in the NeuraTalk repo)
from neuratalk import BusinessClient, PartnerClient, verify_webhook_signature

# Your business (header X-API-Key) — like the WhatsApp Cloud API
biz = BusinessClient(os.environ["NEURATALK_API_KEY"])
biz.send_template(42, phone="+919876543210", variables={"name": "Ravi", "order_id": "A-1009"})
otp = biz.send_otp("login", phone="+919876543210")
biz.verify_otp(otp["challenge"]["id"], "482913")

# Resellers (header X-Partner-Key)
partner = PartnerClient(os.environ["NEURATALK_PARTNER_KEY"])
b = partner.create_business("Sri Sai Sweets", owner_phone="+919812345678")["business"]
partner.give_credit(b["id"], 100000)                    # paise = ₹1,000
key = partner.create_business_api_key(b["id"])["key"]`,

  curl: `# Send an approved template (business key)
curl -X POST https://neuratalk.in/api/v1/messaging/messages \\
  -H "X-API-Key: ntk_ent_..." -H "Content-Type: application/json" \\
  -d '{"phone":"+919876543210","templateVersionId":42,"variables":{"name":"Ravi"}}'

# Reply inside 24 hours
curl -X POST https://neuratalk.in/api/v1/me/conversations/31/messages \\
  -H "X-API-Key: ntk_ent_..." -H "Content-Type: application/json" \\
  -d '{"content":"Yes, ready for pickup."}'

# Reseller: create a business and give it ₹1,000
curl -X POST https://neuratalk.in/api/v1/partner/businesses \\
  -H "X-Partner-Key: ntk_ptr_..." -H "Content-Type: application/json" \\
  -d '{"name":"Sri Sai Sweets","ownerPhone":"+919812345678"}'
curl -X POST https://neuratalk.in/api/v1/partner/businesses/123/transfer \\
  -H "X-Partner-Key: ntk_ptr_..." -H "Content-Type: application/json" \\
  -d '{"amountPaise":100000,"direction":"to_business"}'`,

  websocket: `// Legacy meeting signaling example (not the primary LiveKit calling path)
const ws = new WebSocket('wss://neuratalk.in/signaling');

// Register client
ws.send(JSON.stringify({
  type: 'register',
  capabilities: {
    supportsWebRTC: true,
    audioCodecs: ['opus'],
    videoCodecs: ['VP8', 'H264']
  }
}));

// Initiate call
ws.send(JSON.stringify({
  type: 'call_initiate',
  to: 'user@example.com',
  metadata: {
    myLanguage: 'en',
    theirLanguage: 'bn',
    translationEnabled: true
  }
}));

// Handle incoming messages
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  switch (msg.type) {
    case 'call_ringing':
      console.log('Ringing...');
      break;
    case 'call_accept':
      // Start WebRTC negotiation
      break;
    case 'translation':
      console.log('Translation:', msg.payload);
      break;
  }
};`,
};

export default function ApiDocs() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [selectedLanguage, setSelectedLanguage] = useState<keyof typeof SDK_EXAMPLES>("javascript");
  const qc = useQueryClient();

  const { data: apiKeyData } = useQuery<{ key: string | null }>({
    queryKey: ["/api/company/api-key"],
    queryFn: () => fetch("/api/company/api-key", { credentials: "include" }).then(r => r.json()),
  });

  const generateMutation = useMutation({
    mutationFn: () => fetch("/api/company/api-key/generate", { method: "POST", credentials: "include" }).then(r => r.json()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/company/api-key"] });
      toast({ title: "API Key Generated", description: "Your new API key is ready to use." });
    },
    onError: () => toast({ title: "Error", description: "Failed to generate API key. Try from Company Dashboard.", variant: "destructive" }),
  });

  const apiKey = apiKeyData?.key ?? "";

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast({ title: "Copied to clipboard" });
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-muted/50 backdrop-blur-md sticky top-0 z-50">
        <div className="container mx-auto px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/company">
              <Button variant="ghost" size="sm" className="gap-1" data-testid="link-back">
                <ArrowLeft className="w-4 h-4" />
                Back
              </Button>
            </Link>
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              <span className="font-bold hidden sm:block">API Documentation</span>
            </div>
          </div>
          <Badge variant="secondary" className="gap-1">
            <Code className="w-3 h-3" />
            Developer Portal
          </Badge>
        </div>
      </header>
      
      <div className="p-4 md:p-8">
        <div className="max-w-6xl mx-auto space-y-8">
          <div>
            <h1 className="text-3xl font-bold" data-testid="text-page-title">API & SDK Documentation</h1>
            <p className="text-muted-foreground mt-2">
              Send messages, one-time codes and updates to your customers on NeuraTalk from your own systems. Each business uses its own API key.{" "}
              <a href="/api/v1/openapi.json" className="underline" data-testid="link-openapi">OpenAPI (JSON)</a> for Postman and code generators.
            </p>
          </div>

        <div className="grid md:grid-cols-4 gap-4">
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-cyan-500/10 rounded-lg">
                <Zap className="w-5 h-5 text-cyan-500" />
              </div>
              <div>
                <div className="font-semibold">Safe retries</div>
                <div className="text-sm text-muted-foreground">Idempotency-Key: never sent twice</div>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-500/10 rounded-lg">
                <Shield className="w-5 h-5 text-green-500" />
              </div>
              <div>
                <div className="font-semibold">Your own key</div>
                <div className="text-sm text-muted-foreground">Per business, IP allowlist</div>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-500/10 rounded-lg">
                <Globe className="w-5 h-5 text-purple-500" />
              </div>
              <div>
                <div className="font-semibold">23 languages</div>
                <div className="text-sm text-muted-foreground">Customers read in their language</div>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-orange-500/10 rounded-lg">
                <RefreshCw className="w-5 h-5 text-orange-500" />
              </div>
              <div>
                <div className="font-semibold">Signed webhooks</div>
                <div className="text-sm text-muted-foreground">Delivered, read, replies</div>
              </div>
            </div>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Key className="w-5 h-5" />
              API Keys
            </CardTitle>
            <CardDescription>
              Generate API keys to authenticate your applications
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-4">
              <div className="flex-1">
                <Label>API Key</Label>
                <div className="flex gap-2 mt-1">
                  <Input
                    data-testid="input-api-key"
                    value={apiKey ? `ntk_live_••••••••${apiKey.slice(-8)}` : ""}
                    placeholder="No API key yet — click Generate"
                    readOnly
                    className="font-mono"
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    onClick={() => copyToClipboard(apiKeyData?.key ?? "")}
                    disabled={!apiKey}
                    data-testid="button-copy-key"
                  >
                    <Copy className="w-4 h-4" />
                  </Button>
                </div>
              </div>
              <div className="flex items-end">
                <Button onClick={() => generateMutation.mutate()} disabled={generateMutation.isPending} data-testid="button-generate-key">
                  <Key className="w-4 h-4 mr-2" />
                  {generateMutation.isPending ? "Generating..." : "Generate Key"}
                </Button>
              </div>
            </div>

            <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-lg">
              <p className="text-sm text-amber-600 dark:text-amber-400">
                Keep your API keys secure. Never expose them in client-side code or public repositories.
              </p>
            </div>
          </CardContent>
        </Card>

        <Tabs defaultValue="endpoints" className="w-full">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="endpoints" data-testid="tab-endpoints">
              <BookOpen className="w-4 h-4 mr-2" />
              API Endpoints
            </TabsTrigger>
            <TabsTrigger value="sdk" data-testid="tab-sdk">
              <Code className="w-4 h-4 mr-2" />
              SDK Examples
            </TabsTrigger>
            <TabsTrigger value="webhooks" data-testid="tab-webhooks">
              <Webhook className="w-4 h-4 mr-2" />
              Webhooks
            </TabsTrigger>
          </TabsList>

          <TabsContent value="endpoints" className="mt-6 space-y-6">
            {API_ENDPOINTS.map((category) => (
              <Card key={category.category}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    {category.category === "Authentication" && <Key className="w-5 h-5" />}
                    {category.category === "Call Management" && <Phone className="w-5 h-5" />}
                    {category.category === "Meeting Rooms" && <Video className="w-5 h-5" />}
                    {category.category === "Translation" && <Languages className="w-5 h-5" />}
                    {category.category === "Voice Profiles" && <Terminal className="w-5 h-5" />}
                    {category.category}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {category.endpoints.map((endpoint, idx) => (
                    <div key={idx} className="p-4 border rounded-lg space-y-3">
                      <div className="flex items-center gap-3">
                        <Badge variant={endpoint.method === "GET" ? "secondary" : "default"}>
                          {endpoint.method}
                        </Badge>
                        <code className="font-mono text-sm">{endpoint.path}</code>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="ml-auto h-8 w-8"
                          onClick={() => copyToClipboard(endpoint.path)}
                        >
                          <Copy className="w-4 h-4" />
                        </Button>
                      </div>
                      <p className="text-sm text-muted-foreground">{endpoint.description}</p>
                      
                      {endpoint.body && (
                        <div>
                          <Label className="text-xs">Request Body</Label>
                          <pre className="mt-1 p-3 bg-muted rounded text-xs overflow-x-auto">
                            {JSON.stringify(endpoint.body, null, 2)}
                          </pre>
                        </div>
                      )}
                      
                      <div>
                        <Label className="text-xs">Response</Label>
                        <pre className="mt-1 p-3 bg-muted rounded text-xs overflow-x-auto">
                          {JSON.stringify(endpoint.response, null, 2)}
                        </pre>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
          </TabsContent>

          <TabsContent value="sdk" className="mt-6">
            <Card>
              <CardHeader>
                <CardTitle>SDK Integration Examples</CardTitle>
                <CardDescription>
                  Get started quickly with our official SDKs and code examples
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex gap-2 mb-4">
                  {(Object.keys(SDK_EXAMPLES) as (keyof typeof SDK_EXAMPLES)[]).map((lang) => (
                    <Button
                      key={lang}
                      variant={selectedLanguage === lang ? "default" : "outline"}
                      size="sm"
                      onClick={() => setSelectedLanguage(lang)}
                      data-testid={`button-lang-${lang}`}
                    >
                      {lang.charAt(0).toUpperCase() + lang.slice(1)}
                    </Button>
                  ))}
                </div>

                <div className="relative">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="absolute top-2 right-2"
                    onClick={() => copyToClipboard(SDK_EXAMPLES[selectedLanguage])}
                    data-testid="button-copy-code" aria-label="Copy code"
                  >
                    <Copy className="w-4 h-4" />
                  </Button>
                  <pre className="p-4 bg-slate-900 text-slate-100 rounded-lg overflow-x-auto text-sm">
                    {SDK_EXAMPLES[selectedLanguage]}
                  </pre>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="webhooks" className="mt-6">
            <Card>
              <CardHeader>
                <CardTitle>Webhook Events</CardTitle>
                <CardDescription>
                  NeuraTalk POSTs JSON to your https address. Add it in Company dashboard → API → Message webhooks.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  {[
                    { event: "message.received", description: "A customer wrote to you (text, and the message type)" },
                    { event: "message.sent", description: "Your message reached NeuraTalk and was pushed to the customer's app" },
                    { event: "message.delivered", description: "The customer's app received it (messageIds)" },
                    { event: "message.read", description: "The customer opened the chat (messageIds)" },
                    { event: "message.failed", description: "Not delivered: customer not on NeuraTalk, or blocked you, or it expired (TTL)" },
                    { event: "template.status_update", description: "A template was approved, rejected (with reason), moved to another category, paused, turned off or turned back on" },
                    { event: "template.quality_update", description: "A template's quality changed (unknown / high / medium / low)" },
                    { event: "account.update", description: "Daily messaging limit upgraded, or NeuraTalk warned, restricted or lifted a restriction" },
                    { event: "customer.preferences", description: "A customer stopped or resumed your offers (customerId, marketing: stopped | resumed)" },
                    { event: "call.initiated / call.connected / call.ended / call.failed", description: "Calls made with the calling API" },
                    { event: "translation.started / translation.completed / recording.ready", description: "Call translation and recordings" },
                  ].map((item) => (
                    <div key={item.event} className="p-3 border rounded-lg">
                      <code className="font-mono text-sm">{item.event}</code>
                      <p className="text-sm text-muted-foreground">{item.description}</p>
                    </div>
                  ))}
                </div>

                <div>
                  <Label className="text-xs">Example body</Label>
                  <pre className="mt-1 p-3 bg-muted rounded text-xs overflow-x-auto">{JSON.stringify({
                    event: "message.received",
                    occurredAt: "2026-10-31T10:00:00.000Z",
                    data: { messageId: 9004, customerId: 17, text: "Is my order shipped?", messageType: "text", createdAt: "2026-10-31T10:00:00.000Z" },
                  }, null, 2)}</pre>
                </div>

                <div>
                  <Label className="text-xs">Check it really came from NeuraTalk (Node.js)</Label>
                  <pre className="mt-1 p-3 bg-muted rounded text-xs overflow-x-auto">{`const crypto = require("crypto");
// rawBody = the exact request body text; secret = shown once when you added the webhook
const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.get("X-NeuraTalk-Signature")));
// The event name is also in the X-NeuraTalk-Event header. Reply 2xx within 10 s; failures are retried.`}</pre>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Card>
          <CardHeader>
            <CardTitle>Architecture Overview</CardTitle>
            <CardDescription>
              Self-hosted, zero third-party telecom dependencies
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <h4 className="font-semibold">Media Pipeline</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="w-20">Audio</Badge>
                    <span>Processed for translation, emotion detection</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="w-20">Video</Badge>
                    <span>Passed through untouched (no processing)</span>
                  </div>
                </div>
              </div>
              
              <div className="space-y-4">
                <h4 className="font-semibold">Core Components</h4>
                <div className="space-y-2 text-sm">
                  <div className="p-2 bg-muted rounded">WebSocket Signaling Server</div>
                  <div className="p-2 bg-muted rounded">RTP/UDP Media Relay</div>
                  <div className="p-2 bg-muted rounded">Emotion Detection Engine</div>
                  <div className="p-2 bg-muted rounded">Voice Identity Preservation</div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
        </div>
      </div>
    </div>
  );
}
