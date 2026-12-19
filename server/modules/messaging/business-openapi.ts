/**
 * OpenAPI 3.1 description of the Business API, for integration teams
 * (Postman, Swagger, code generators): GET /api/v1/openapi.json, no login.
 *
 * The /api/v1/me paths come from the bridge's own ROUTES list, so the
 * description can't drift from what the server actually accepts. The main
 * sending endpoints (/api/v1/messaging/*) carry full request bodies.
 */
import type { Express, Request, Response } from "express";
import { ROUTES } from "./business-api";

const idParam = (name: string) => ({ name, in: "path", required: true, schema: { type: "integer", minimum: 1 } });

const errorResponses = {
  "400": { description: "The request is not valid; `error` says what to fix.", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
  "401": { description: "Missing or wrong X-API-Key." },
  "402": { description: "Not enough message credit (top up the wallet)." },
  "403": { description: "Key not active, no permission, `IP_NOT_ALLOWED`, or the business is not active." },
  "409": { description: "Conflict, e.g. `SERVICE_WINDOW_CLOSED` (use a template) or `IDEMPOTENCY_IN_PROGRESS`." },
  "422": { description: "`IDEMPOTENCY_KEY_REUSED`, or the message could not be sent (`reason`)." },
  "429": { description: "Per-minute or daily limit reached; see Retry-After." },
};

const address = {
  customerId: { type: "integer", description: "A customer you already have" },
  phone: { type: "string", description: "Customer phone, e.g. +919812345678 (made a customer if new)" },
  name: { type: "string", maxLength: 120 },
};

function op(method: string, summary: string, extra: Record<string, unknown> = {}) {
  const writes = method !== "get";
  return {
    summary,
    security: [{ ApiKey: [] }],
    ...(writes ? { parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }] } : {}),
    responses: { "200": { description: "OK" }, ...(writes ? { "201": { description: "Created" } } : {}), ...errorResponses },
    ...extra,
  };
}

export function businessOpenApi(baseUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  const add = (path: string, method: string, value: unknown) => { (paths[path] ??= {})[method] = value; };

  // Every /api/v1/me endpoint the bridge opens.
  for (const r of ROUTES) {
    let n = 0;
    const params: unknown[] = [];
    const path = "/api/v1/me" + r.pattern.replace(/:id/g, () => { const name = n++ === 0 ? "id" : `id${n}`; params.push(idParam(name)); return `{${name}}`; });
    const method = r.method.toLowerCase();
    const o = op(method, r.doc, method === "get" ? {} : { requestBody: { required: false, content: { "application/json": { schema: { type: "object" } } } } }) as Record<string, unknown>;
    o.tags = [r.pattern.split("/")[1] || "business"];
    if (params.length) o.parameters = [...params, ...((o.parameters as unknown[]) ?? [])];
    add(path, method, o);
  }

  // Sending API with full bodies.
  add("/api/v1/messaging/messages", "post", op("post", "Send a message: an approved template (any time) or text to a customer who wrote in the last 24 hours", {
    tags: ["messaging"],
    requestBody: { required: true, content: { "application/json": { schema: {
      type: "object",
      properties: {
        ...address,
        templateVersionId: { type: "integer", description: "Approved template (GET /api/v1/messaging/templates)" },
        variables: { type: "object", additionalProperties: true },
        text: { type: "string", maxLength: 4096, description: "Free text (24-hour rule)" },
        ttlSeconds: { type: "integer", description: "Template time-to-live; undelivered by then = dropped and refunded" },
        buttons: { type: "array", maxItems: 3, items: { type: "object" } },
        list: { type: "object" },
        requestLocation: { type: "boolean" },
      },
      description: "Give templateVersionId or text (not both), and customerId or phone.",
    } } } },
  }));
  add("/api/v1/messaging/messages/{messageId}", "get", op("get", "Delivery status of a message you sent: queued / sent / delivered / read / failed", {
    tags: ["messaging"], parameters: [idParam("messageId")],
  }));
  add("/api/v1/messaging/templates", "get", op("get", "Approved templates you can send", { tags: ["messaging"] }));
  add("/api/v1/messaging/utility-events", "post", op("post", "Order / account update from an approved utility template; the same eventReference is never sent twice", {
    tags: ["messaging"],
    requestBody: { required: true, content: { "application/json": { schema: {
      type: "object", required: ["eventType", "eventReference", "templateVersionId"],
      properties: { ...address, eventType: { type: "string" }, eventReference: { type: "string", maxLength: 200 }, templateVersionId: { type: "integer" }, variables: { type: "object", additionalProperties: true } },
    } } } },
  }));
  add("/api/v1/messaging/otp", "post", op("post", "Send a one-time code (NeuraTalk makes and checks the code)", {
    tags: ["otp"],
    requestBody: { required: true, content: { "application/json": { schema: {
      type: "object", required: ["purpose"],
      properties: { ...address, purpose: { type: "string", example: "login" }, templateVersionId: { type: "integer" }, ttlSeconds: { type: "integer", minimum: 30, maximum: 900 } },
    } } } },
  }));
  add("/api/v1/messaging/otp/{challengeId}/verify", "post", op("post", "Check the code the customer typed", {
    tags: ["otp"], parameters: [idParam("challengeId"), { $ref: "#/components/parameters/IdempotencyKey" }],
    requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["code"], properties: { code: { type: "string", minLength: 4, maxLength: 10 } } } } } },
  }));

  return {
    openapi: "3.1.0",
    info: {
      title: "NeuraTalk Business API",
      version: "1.2.0",
      description: [
        "Send messages, codes and updates to your customers on NeuraTalk from your own systems, with each business using its own API key.",
        "Auth: header `X-API-Key`. A key reaches only its own business.",
        "Safe retries: send an `Idempotency-Key` on writes. The first answer is kept for 24 h, so a retry never sends twice.",
        "Limits: `X-RateLimit-*` headers on every answer. A key can be limited to your servers' IPs.",
        "Webhooks are signed with `X-NeuraTalk-Signature`. Full guide: https://neuratalk.in/api-docs",
      ].join("\n\n"),
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: { ApiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
      parameters: {
        IdempotencyKey: {
          name: "Idempotency-Key", in: "header", required: false,
          description: "Unique per request (e.g. a UUID). A retry with the same key gets the first answer back instead of sending again.",
          schema: { type: "string", maxLength: 255 },
        },
      },
      schemas: {
        Error: { type: "object", properties: { success: { type: "boolean", const: false }, code: { type: "string" }, error: { type: "string" } } },
      },
    },
    paths,
  };
}

export function registerBusinessOpenApi(app: Express): void {
  app.get("/api/v1/openapi.json", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(businessOpenApi(process.env.PUBLIC_BASE_URL || "https://neuratalk.in"));
  });
}
