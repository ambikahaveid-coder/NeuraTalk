import { NeuraTalkApiError, NeuraTalkNetworkError } from "./errors.js";

export interface HttpOptions {
  /** Defaults to https://neuratalk.in. */
  baseUrl?: string;
  /** Retries for network errors and 429/5xx. Defaults to 3. */
  maxRetries?: number;
  /** First backoff delay in ms (doubles each retry). Defaults to 300. */
  retryBaseDelayMs?: number;
  fetch?: typeof fetch;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/** A random UUID for the Idempotency-Key header. */
export function newIdempotencyKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Small JSON-over-HTTP helper shared by the business and partner clients. Sends one auth header. */
export class Http {
  readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly delay: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly authHeader: [string, string], options: HttpOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://neuratalk.in").replace(/\/+$/, "");
    this.maxRetries = options.maxRetries ?? 3;
    this.delay = options.retryBaseDelayMs ?? 300;
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error("No fetch available — pass options.fetch on Node < 18.");
    this.fetchImpl = f;
  }

  /** PUT raw bytes to a one-time upload URL (no auth header: the URL is signed). */
  async putBytes(url: string, contentType: string, data: Uint8Array | ArrayBuffer | Blob): Promise<void> {
    const res = await this.fetchImpl(url, { method: "PUT", headers: { "Content-Type": contentType }, body: data as BodyInit });
    if (!res.ok) throw new NeuraTalkApiError(res.status, { error: `Upload failed (${res.status})` });
  }

  async request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>, idempotencyKey?: string): Promise<T> {
    const qs = query
      ? Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&")
      : "";
    const url = `${this.baseUrl}${path}${qs ? `?${qs}` : ""}`;
    const headers: Record<string, string> = { [this.authHeader[0]]: this.authHeader[1], Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    // Business API (X-API-Key): every write carries one Idempotency-Key, kept on retries,
    // so NeuraTalk runs it once even if a timeout makes us send it again.
    const keyed = this.authHeader[0].toLowerCase() === "x-api-key" && method !== "GET";
    if (keyed) headers["Idempotency-Key"] = idempotencyKey ?? newIdempotencyKey();
    // Safe-to-repeat requests are retried on 5xx / network errors; any request is retried on 429 (it was not processed).
    const idempotent = keyed || method === "GET" || method === "PUT" || method === "DELETE";
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      } catch (cause) {
        if (attempt > this.maxRetries || !idempotent) throw new NeuraTalkNetworkError(cause);
        await this.wait(attempt);
        continue;
      }
      if (!res.ok) {
        const retry = res.status === 429 || (idempotent && RETRYABLE.has(res.status))
          // The first try with this Idempotency-Key is still running: wait, then get its answer.
          || (keyed && res.status === 409 && res.headers.get("Retry-After") !== null);
        if (retry && attempt <= this.maxRetries) { await this.wait(attempt, res.headers.get("Retry-After")); continue; }
        let errBody: unknown;
        try { errBody = await res.json(); } catch { errBody = undefined; }
        throw new NeuraTalkApiError(res.status, errBody);
      }
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  private wait(attempt: number, retryAfter?: string | null): Promise<void> {
    const ra = retryAfter ? Number(retryAfter) * 1000 : NaN;
    const ms = Number.isFinite(ra) ? ra : this.delay * 2 ** (attempt - 1);
    return new Promise((r) => setTimeout(r, ms));
  }
}
