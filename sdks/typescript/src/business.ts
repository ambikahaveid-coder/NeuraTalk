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

export type WebhookEvent =
  | "message.received" | "message.sent" | "message.delivered" | "message.read" | "message.failed"
  | "template.status_update" | "template.quality_update" | "account.update" | "customer.preferences"
  | "call_permission.reply"
  | "group.lifecycle_update" | "group.participants_update" | "group.settings_update" | "group.status_update";

/** Does a customer allow your calls (WhatsApp call permission). Temporary = 7 days. */
export interface CallPermission { status: "none" | "temporary" | "permanent"; expiresAt: string | null; source: string | null; unansweredStreak: number; canRequest?: boolean }
/** A form question (like WhatsApp Flows). `screen` 1–8 when the form has several screens. */
export interface FormField {
  id: string; label: string;
  type: "text" | "long_text" | "number" | "date" | "phone" | "email" | "choice" | "dropdown" | "checkboxes" | "opt_in" | "photo" | "document";
  required?: boolean; options?: string[]; screen?: number; link?: string;
}

/** A map pin (location-header templates). */
export interface MapPin { latitude: number; longitude: number; name?: string; address?: string }
/** One card of a carousel: an uploaded /objects/ photo or video, text up to 160, one URL button or up to 2 quick replies. */
export interface CarouselCard { media: { url: string; mimeType: string }; body?: string; buttons: MessageButton[] }
/**
 * Template send options: time-to-live, a limited-time offer's end (ISO time), a location-header pin,
 * and headerMediaUrl: THIS customer's own photo/video/PDF (from uploadMedia), private to them and your team.
 */
export interface TemplateSendOptions { ttlSeconds?: number; offerExpiresAt?: string; location?: MapPin; headerMediaUrl?: string }

/** Who to block/unblock: customer ids and/or phone numbers (up to 1,000 in all). */
export interface BlockTargets { customerIds?: number[]; phones?: string[] }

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
  sendTemplate(to: Recipient, templateVersionId: number, variables?: Record<string, unknown>, options: TemplateSendOptions = {}): Promise<SendResult> {
    return this.http.request("POST", "/api/v1/messaging/messages", { ...to, templateVersionId, variables, ...options });
  }

  /**
   * Upload a photo, video or PDF and get its "/objects/..." path, e.g. a customer's lab report to send with
   * sendTemplate(..., { headerMediaUrl }). Files you send that way are private to that customer and your team.
   */
  async uploadMedia(name: string, contentType: string, data: Uint8Array | ArrayBuffer | Blob): Promise<string> {
    const size = data instanceof Blob ? data.size : data.byteLength;
    const up = await this.http.request<{ uploadURL: string; objectPath: string }>("POST", "/api/v1/me/media", { name, size, contentType });
    await this.http.putBytes(up.uploadURL, contentType, data);
    return up.objectPath;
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
  /** ttlSeconds 30–900 (default 600): a code not on the phone by then is dropped and refunded. */
  sendOtp(to: Recipient, purpose: string, templateVersionId?: number, options: { ttlSeconds?: number } = {}): Promise<{ success: boolean; challenge: { id: number; expiresAt: string } }> {
    return this.http.request("POST", "/api/v1/messaging/otp", { ...to, purpose, templateVersionId, ...options });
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
  /** Media carousel: 2–10 cards (uploaded /objects/ photo or video, text up to 160, one URL button or up to 2 quick replies, same on every card). */
  sendCarousel(conversationId: number, text: string, cards: CarouselCard[]) {
    return this.me("POST", `/conversations/${conversationId}/messages`, { content: text, carousel: { cards } });
  }
  /** Up to 257 contact cards in one message. */
  sendContacts(conversationId: number, contacts: Array<{ name: string; phone: string; email?: string; organization?: string }>) {
    return this.me("POST", `/conversations/${conversationId}/messages`, { contacts });
  }
  /** Ask for a delivery address (India); the answer arrives as message.received with `address`. */
  requestAddress(conversationId: number, text = "Please share your delivery address.") {
    return this.me("POST", `/conversations/${conversationId}/messages`, { content: text, requestAddress: true });
  }
  /** Ask the customer to allow your calls (Allow for 7 days / Always / Don't allow). 1 request a day, 2 a week; 24-hour rule. */
  askToCall(conversationId: number, text?: string) {
    return this.me<{ success: boolean; messageId: number }>("POST", `/conversations/${conversationId}/call-permission`, text ? { text } : {});
  }
  /** A customer's call permission, and whether you may ask now. Answers also arrive as the call_permission.reply webhook. */
  callPermission(customerId: number) { return this.me<{ permission: CallPermission }>("GET", `/customers/${customerId}/call-permission`); }
  /** Create a form: one screen, or up to 8 `screens` with each field's `screen` number. Up to 50 questions. */
  createForm(input: { name: string; title: string; intro?: string; screens?: Array<{ title: string }>; fields: FormField[] }) { return this.me("POST", "/forms", input); }
  forms() { return this.me("GET", "/forms"); }
  /** Send a form in a chat; the answers arrive as message.received with formResponse. */
  sendForm(conversationId: number, formId: number) { return this.me("POST", `/conversations/${conversationId}/form`, { formId }); }
  formResponses(formId: number) { return this.me("GET", `/forms/${formId}/responses`); }
  /** Quality, daily limit, what NeuraTalk has in force (restricted / locked / disabled, until), strikes and notices. */
  accountHealth() { return this.me("GET", "/messaging/health"); }
  /** Your review requests, and which rejected templates / notices you can still ask NeuraTalk to review. */
  appeals() { return this.me("GET", "/appeals"); }
  /** Ask NeuraTalk to review a rejected template (kind "template", template version id) or a notice (kind "policy"). Once per decision; message 20-2000 characters. */
  requestReview(kind: "template" | "policy", targetId: number, message: string) { return this.me("POST", "/appeals", { kind, targetId, message }); }
  withdrawReview(appealId: number) { return this.me("DELETE", `/appeals/${appealId}`); }
  /** The name change waiting for NeuraTalk's review (change it with updateProfile({ name })), or the last decision. */
  nameReview() { return this.me("GET", "/name-review"); }
  withdrawNameChange() { return this.me("DELETE", "/name-review"); }
  /** Blue tick: status, the eligibility checklist and the latest request. */
  verification() { return this.me("GET", "/verification"); }
  /** GST tax invoices for your payments to NeuraTalk. */
  listInvoices() { return this.me("GET", "/invoices"); }
  /** A 15-minute link to open / print one invoice. */
  invoiceLink(invoiceId: number) { return this.me("GET", `/invoices/${invoiceId}/link`); }
  taxDetails() { return this.me("GET", "/tax-details"); }
  /** GSTIN (optional), legal name, billing address, state code; used on new invoices. */
  setTaxDetails(input: { gstin?: string | null; legalName: string; address: string; stateCode?: string | null }) { return this.me("PUT", "/tax-details", input); }
  /** Last 50 deliveries of a webhook; onlyFailed for failed / gave up. */
  webhookDeliveries(webhookId: number, onlyFailed = false) { return this.me("GET", `/webhooks/${webhookId}/deliveries${onlyFailed ? "?status=failed" : ""}`); }
  retryWebhookDelivery(webhookId: number, deliveryId: number) { return this.me("POST", `/webhooks/${webhookId}/deliveries/${deliveryId}/retry`, {}); }
  /** Groups (verified businesses): up to 8 customers join with the invite link; you can't add people yourself. */
  listGroups() { return this.me("GET", "/groups"); }
  createGroup(input: { subject: string; description?: string; joinApprovalMode?: "auto_approve" | "approval_required" }) { return this.me("POST", "/groups", input); }
  group(groupId: number) { return this.me("GET", `/groups/${groupId}`); }
  updateGroup(groupId: number, input: { subject?: string; description?: string; joinApprovalMode?: "auto_approve" | "approval_required"; iconUrl?: string }) { return this.me("PATCH", `/groups/${groupId}`, input); }
  /** Removes every participant and turns the invite link off. */
  deleteGroup(groupId: number) { return this.me("DELETE", `/groups/${groupId}`); }
  groupInviteLink(groupId: number) { return this.me("GET", `/groups/${groupId}/invite-link`); }
  /** New link; the old one stops working. */
  resetGroupInviteLink(groupId: number) { return this.me("POST", `/groups/${groupId}/invite-link`); }
  /** Up to 8 at a time; removed people can't rejoin with the link. */
  removeGroupParticipants(groupId: number, userIds: number[]) { return this.me("DELETE", `/groups/${groupId}/participants`, { userIds }); }
  groupJoinRequests(groupId: number) { return this.me("GET", `/groups/${groupId}/join-requests`); }
  approveGroupJoinRequests(groupId: number, requestIds: number[]) { return this.me("POST", `/groups/${groupId}/join-requests`, { requestIds }); }
  rejectGroupJoinRequests(groupId: number, requestIds: number[]) { return this.me("DELETE", `/groups/${groupId}/join-requests`, { requestIds }); }
  groupMessages(groupId: number, query: { limit?: number; offset?: number } = {}) { return this.me("GET", `/groups/${groupId}/messages`, undefined, query); }
  /** Text and media only (no calls, view-once, buttons or catalog messages in groups). */
  sendGroupMessage(groupId: number, input: { content?: string; attachmentUrl?: string; attachmentMime?: string; attachmentTitle?: string; attachmentSize?: number }) {
    return this.me("POST", `/groups/${groupId}/messages`, input);
  }
  /** Products from your catalog: up to 30, optionally in up to 10 titled sections, or a carousel of 2–10. */
  sendProducts(conversationId: number, input: { itemIds?: number[]; sections?: Array<{ title: string; itemIds: number[] }>; header?: string; text?: string; layout?: "list" | "carousel" }) {
    return this.me("POST", `/conversations/${conversationId}/products`, input);
  }
  replyWindow(conversationId: number) { return this.me<{ open: boolean; closesAt: string | null }>("GET", `/conversations/${conversationId}/window`); }
  listCustomers(query: { search?: string; limit?: number; offset?: number } = {}) { return this.me("GET", "/customers", undefined, query); }
  addCustomer(input: { name?: string; phone: string; email?: string }) { return this.me("POST", "/customers", input); }
  /** Record what the customer agreed to receive: channel "marketing" | "utility" | "authentication". */
  setConsent(customerId: number, channel: "marketing" | "utility" | "authentication", granted: boolean, source = "api") { return this.me("POST", `/customers/${customerId}/consent`, { channel, granted, source }); }
  /**
   * Create a template; NeuraTalk reviews it before it can be sent. Layouts (one at most):
   * carousel (2–10 cards, no header/footer/media/buttons), offer (marketing, text up to 16, needs a URL button,
   * no footer; validHours = how long after sending), headerLocation (map pin header).
   */
  createTemplate(input: {
    name: string; category: "marketing" | "utility"; content: string; header?: string; footer?: string; buttons?: MessageButton[]; mediaUrl?: string;
    carousel?: { cards: CarouselCard[] }; offer?: { text: string; validHours?: number }; headerLocation?: MapPin;
    /** A call permission request template (no buttons; one customer at a time, not broadcasts). */
    callPermission?: true;
  }) { return this.me("POST", "/broadcast-templates", input); }
  /** Your templates, plus `limit` { used, max }: 250, or 6,000 with the blue tick. */
  templates() { return this.me("GET", "/broadcast-templates"); }
  /** Delete a template: frees a slot; its name is free again after 30 days. */
  deleteTemplate(templateId: number) { return this.me("DELETE", `/broadcast-templates/${templateId}`); }
  credits() { return this.me("GET", "/credits"); }
  /** Per template, by day: sent, delivered, read, failed, quick-reply taps, link clicks (days 1–90, up to 10 template ids). */
  templateAnalytics(days = 30, templateIds: number[] = []) { return this.me("GET", "/template-analytics", undefined, { days, templateIds: templateIds.length ? templateIds.join(",") : undefined }); }
  templateQuality() { return this.me("GET", "/template-quality"); }
  /** Block customers who wrote in the last 24 hours (up to 1,000). Per-customer results. */
  blockUsers(targets: BlockTargets) { return this.me("POST", "/block-users", targets); }
  unblockUsers(targets: BlockTargets) { return this.me("DELETE", "/block-users", targets); }
  blockedUsers(query: { limit?: number; offset?: number } = {}) { return this.me("GET", "/block-users", undefined, query); }
  profile() { return this.me("GET", "/profile"); }
  /** Change the profile. A new `name` waits for NeuraTalk's review (`pendingName`); customers see the old name until it is approved. */
  updateProfile(patch: { name?: string; description?: string; industry?: string; website?: string; website2?: string; email?: string; address?: string; addressCity?: string; about?: string }) {
    return this.me("PATCH", "/profile", patch);
  }

  // ---- Webhooks (/api/v1/me/webhooks) ----
  listWebhooks() { return this.me("GET", "/webhooks"); }
  /** Returns the signing secret once — verify deliveries with verifyWebhookSignature(rawBody, header X-NeuraTalk-Signature, secret). */
  addWebhook(url: string, subscribedEvents: WebhookEvent[]) { return this.me<{ webhook: { id: number; secret?: string } }>("POST", "/webhooks", { url, subscribedEvents }); }
  removeWebhook(webhookId: number) { return this.me("DELETE", `/webhooks/${webhookId}`); }
}
