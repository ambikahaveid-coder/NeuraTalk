import { Http, type HttpOptions } from "./http.js";

/** Prices in paise per delivered message; null = use the default (wholesale, or your standard selling price). */
export interface Rates { marketingPaise: number | null; utilityPaise: number | null; otpPaise: number | null }

export type PartnerWebhookEvent = "business.created" | "business.joined" | "payment.pending" | "topup.approved" | "earnings.settled" | "test";

/**
 * NeuraTalk Partner (reseller) API — like what WhatsApp gives a Business
 * Solution Provider. Make the key in your partner panel → Settings → Partner API.
 *
 *   const partner = new PartnerClient({ partnerKey: process.env.NEURATALK_PARTNER_KEY! });
 *   const { business } = await partner.createBusiness({ name: "Sri Sai Sweets", ownerPhone: "+919876543210" });
 *   await partner.giveCredit(business.id, 100_000);           // ₹1,000 from your wallet
 *   const { key } = await partner.createBusinessApiKey(business.id);
 *   // new BusinessClient({ apiKey: key }).sendTemplate(...)
 */
export class PartnerClient {
  private readonly http: Http;
  constructor(options: HttpOptions & { partnerKey: string }) {
    if (!options.partnerKey) throw new Error("partnerKey is required");
    this.http = new Http(["X-Partner-Key", options.partnerKey], options);
  }

  private req<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    return this.http.request<T>(method, `/api/v1/partner${path}`, body);
  }

  /** Every endpoint open to a partner key. */
  endpoints() { return this.req<{ endpoints: Array<{ method: string; path: string; description: string }> }>("GET", "/endpoints"); }

  /** Wallet, wholesale and selling prices, earnings, businesses, pending payments, ledger. */
  account() { return this.req("GET", ""); }
  /** Your selling prices for all your businesses (never below wholesale). */
  setSellingRates(rates: Rates) { return this.req("PUT", "/selling-rates", rates); }

  listBusinesses() { return this.req<{ businesses: Array<{ id: number; name: string; balancePaise: number; blocked: boolean; spent30Paise: number; messages30: number }> }>("GET", "/businesses"); }
  /** Create a business for an owner's mobile number (a number used for personal chats can't become a business). */
  createBusiness(input: { name: string; ownerPhone: string; ownerName?: string; category?: string; city?: string }) {
    return this.req<{ business: { id: number; name: string; slug: string } }>("POST", "/businesses", input);
  }
  /** Balance, plan, prices, daily messaging limit and quality, usage by day. */
  getBusiness(businessId: number) { return this.req("GET", `/businesses/${businessId}`); }
  /** This business's own selling prices. */
  setBusinessRates(businessId: number, rates: Rates) { return this.req("PUT", `/businesses/${businessId}/rates`, rates); }
  /** Move credit from your wallet to the business (amount in paise). */
  giveCredit(businessId: number, amountPaise: number, note?: string) { return this.req("POST", `/businesses/${businessId}/transfer`, { amountPaise, direction: "to_business", note }); }
  /** Take unused credit back into your wallet. */
  takeBackCredit(businessId: number, amountPaise: number, note?: string) { return this.req("POST", `/businesses/${businessId}/transfer`, { amountPaise, direction: "from_business", note }); }
  /** Start a plan (AI call minutes) for the business, paid from your wallet. */
  startPlan(businessId: number, planId: number) { return this.req("POST", `/businesses/${businessId}/plan`, { planId }); }
  pauseBusiness(businessId: number, reason: string) { return this.req("POST", `/businesses/${businessId}/pause`, { paused: true, reason }); }
  resumeBusiness(businessId: number) { return this.req("POST", `/businesses/${businessId}/pause`, { paused: false }); }

  listBusinessApiKeys(businessId: number) { return this.req("GET", `/businesses/${businessId}/api-keys`); }
  /** A key to send messages for this business (use with BusinessClient). Shown once. */
  createBusinessApiKey(businessId: number, name = "Partner key") { return this.req<{ key: string; keyId: number }>("POST", `/businesses/${businessId}/api-keys`, { name }); }
  revokeBusinessApiKey(businessId: number, keyId: number) { return this.req("DELETE", `/businesses/${businessId}/api-keys/${keyId}`); }

  /** Confirm a business's payment to you (credit moves from your wallet, or the plan starts). */
  approvePayment(requestId: number) { return this.req("POST", `/payments/${requestId}/approve`, {}); }
  rejectPayment(requestId: number, reason: string) { return this.req("POST", `/payments/${requestId}/reject`, { reason }); }
  /** Tell NeuraTalk you paid for wholesale credit (NeuraTalk confirms it with the bank). */
  requestTopup(amountPaise: number, method: "upi" | "bank_transfer" | "cheque" | "cash_deposit", paymentReference: string) {
    return this.req("POST", "/topups", { amountPaise, method, paymentReference });
  }

  /** Set (or with null remove) your webhook. Returns the signing secret once. */
  setWebhook(url: string | null) { return this.req<{ url: string | null; secret?: string }>("PUT", "/webhook", { url }); }
  testWebhook() { return this.req("POST", "/webhook/test", {}); }
}
