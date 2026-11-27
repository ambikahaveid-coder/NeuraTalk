import { Http, type HttpOptions } from "./http.js";

/** Who to message: a customer id, or a phone number (the customer is added if new). */
export type Recipient = { customerId: number; phone?: never } | { phone: string; customerId?: never; name?: string };

export type MessageButton =
  | { type: "quick_reply"; id: string; title: string }
  | { type: "url"; title: string; url: string }
  | { type: "call"; title: string; phone: string }
  | { type: "copy_code"; title?: string; code: string };

export interface ListMenu {
  button: string;
  sections: Array<{ title?: string; rows: Array<{ id: string; title: string; description?: string }> }>;
}

export interface SendResult { success: boolean; message: { id: number; customerId: number; type: string; chargedPaise?: number } }

export type WebhookEvent = "message.received" | "message.sent" | "message.delivered" | "message.read" | "message.failed";

/**
 * NeuraTalk Business API client — the business's own key (X-API-Key), like the
 * WhatsApp Cloud API. A partner can make keys for its businesses
 * (PartnerClient.createBusinessApiKey) and use this client for them.
 *
 *   const biz = new BusinessClient({ apiKey: process.env.NEURATALK_API_KEY! });
 *   await biz.sendTemplate({ phone: "+919876543210" }, 42, { name: "Ravi", order: "A-17" });
 */
export class BusinessClient {
  private readonly http: Http;
  constructor(options: HttpOptions & { apiKey: string }) {
    if (!options.apiKey) throw new Error("apiKey is required");
    this.http = new Http(["X-API-Key", options.apiKey], options);
  }

  // ---- Messages (/api/v1/messaging) ----

  /** Send an approved template, any time. Charged at your price for its category; free inside an ad's free window. */
  sendTemplate(to: Recipient, templateVersionId: number, variables?: Record<string, unknown>): Promise<SendResult> {
    return this.http.request("POST", "/api/v1/messaging/messages", { ...to, templateVersionId, variables });
  }

  /** Send free text (optionally with up to 3 buttons, a list menu or a location request). Only inside the 24-hour window. */
  sendText(to: Recipient, text: string, extras: { buttons?: MessageButton[]; list?: ListMenu; requestLocation?: boolean } = {}): Promise<SendResult> {
    return this.http.request("POST", "/api/v1/messaging/messages", { ...to, text, ...extras });
  }

  /** Delivery status of a message you sent (sent / delivered / read / failed). */
  getMessage(messageId: number): Promise<unknown> {
    return this.http.request("GET", `/api/v1/messaging/messages/${messageId}`);
  }

  /** Approved templates you can send. */
  listTemplates(): Promise<{ success: boolean; templates: Array<{ templateId: number; versionId: number; name: string; category: string; content: string }> }> {
    return this.http.request("GET", "/api/v1/messaging/templates");
  }

  /** Order / account update from an approved utility template. `eventReference` makes it safe to retry (sent once). */
  sendUtilityEvent(to: Recipient, input: { eventType: string; eventReference: string; templateVersionId: number; variables?: Record<string, unknown> }): Promise<unknown> {
    return this.http.request("POST", "/api/v1/messaging/utility-events", { ...to, ...input });
  }

  /** Send a one-time code to the customer's NeuraTalk app. */
  sendOtp(to: Recipient, purpose: string, templateVersionId?: number): Promise<{ success: boolean; challenge: { id: number; expiresAt: string } }> {
    return this.http.request("POST", "/api/v1/messaging/otp", { ...to, purpose, templateVersionId });
  }

  /** Check the code the customer typed. */
  verifyOtp(challengeId: number, code: string): Promise<{ success: boolean; verified?: boolean }> {
    return this.http.request("POST", `/api/v1/messaging/otp/${challengeId}/verify`, { code });
  }

  // ---- Full business API (/api/v1/me) ----

  /** List every /api/v1/me endpoint. */
  endpoints(): Promise<{ endpoints: Array<{ method: string; path: string; description: string }> }> {
    return this.http.request("GET", "/api/v1/me");
  }

  /** Call any /api/v1/me endpoint, e.g. me("GET", "/catalog"). */
  me<T = unknown>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    return this.http.request(method, `/api/v1/me${path.startsWith("/") ? path : `/${path}`}`, body, query);
  }

  listConversations(query: { status?: string; limit?: number; offset?: number } = {}) { return this.me("GET", "/conversations", undefined, query); }
  conversationMessages(conversationId: number, markRead = true) { return this.me("GET", `/conversations/${conversationId}/messages`, undefined, { markRead }); }
  reply(conversationId: number, content: string, extras: Record<string, unknown> = {}) { return this.me("POST", `/conversations/${conversationId}/messages`, { content, ...extras }); }
  replyWindow(conversationId: number) { return this.me<{ open: boolean; closesAt: string | null }>("GET", `/conversations/${conversationId}/window`); }
  listCustomers(query: { search?: string; limit?: number; offset?: number } = {}) { return this.me("GET", "/customers", undefined, query); }
  addCustomer(input: { name?: string; phone: string; email?: string }) { return this.me("POST", "/customers", input); }
  /** Record what the customer agreed to receive: channel "marketing" | "utility" | "authentication". */
  setConsent(customerId: number, channel: "marketing" | "utility" | "authentication", granted: boolean, source = "api") { return this.me("POST", `/customers/${customerId}/consent`, { channel, granted, source }); }
  /** Create a template; NeuraTalk reviews it before it can be sent. */
  createTemplate(input: { name: string; category: "marketing" | "utility"; content: string; header?: string; footer?: string; buttons?: MessageButton[]; mediaUrl?: string }) { return this.me("POST", "/broadcast-templates", input); }
  templates() { return this.me("GET", "/broadcast-templates"); }
  credits() { return this.me("GET", "/credits"); }
  profile() { return this.me("GET", "/profile"); }

  // ---- Webhooks (/api/v1/me/webhooks) ----
  listWebhooks() { return this.me("GET", "/webhooks"); }
  /** Returns the signing secret once — verify deliveries with verifyWebhookSignature(rawBody, header X-NeuraTalk-Signature, secret). */
  addWebhook(url: string, subscribedEvents: WebhookEvent[]) { return this.me<{ webhook: { id: number; secret?: string } }>("POST", "/webhooks", { url, subscribedEvents }); }
  removeWebhook(webhookId: number) { return this.me("DELETE", `/webhooks/${webhookId}`); }
}
