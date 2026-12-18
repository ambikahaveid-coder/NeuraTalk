import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";

// Ghost ringing, stream tickets and the stream itself, with Redis and the
// call store faked (no network, no database).

const calls = new Map<string, any>();
const sides = new Map<string, any>();
let redisDown = true;
const fakeKv = new Map<string, string>();

const fakeRedis = {
  async set(key: string, value: string) { fakeKv.set(key, value); return "OK"; },
  async get(key: string) { return fakeKv.get(key) ?? null; },
  async eval(script: string, _n: number, key: string) {
    // Only the ticket "take" script is used against this fake.
    if (!script.includes("GET")) throw new Error("unexpected script");
    const v = fakeKv.get(key) ?? null;
    fakeKv.delete(key);
    return v;
  },
};

vi.mock("../../server/redis", () => ({
  getRedisClient: () => {
    if (redisDown) throw new Error("redis down (test)");
    return fakeRedis;
  },
}));

const published: any[] = [];
vi.mock("../../server/modules/messaging/realtime", () => ({
  publishIncomingCallEvent: (...a: any[]) => { published.push(["ring", ...a]); },
  publishIncomingCallCancel: (...a: any[]) => { published.push(["cancel", ...a]); },
  subscribeToRemoteIncomingCalls: () => () => undefined,
  subscribeToRemoteIncomingCallCancels: () => () => undefined,
}));

vi.mock("../../server/modules/calls/smart-router", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    readSmartCallForRing: async (id: string) => {
      if (id === "call_redis_error") throw new Error("redis down");
      return calls.get(id) ?? null;
    },
    getCallSideInfo: async (id: string) => sides.get(id) ?? {},
  };
});

const entry = (callId: string) => ({
  callId, callerName: "Ravi", callType: "voice", livekitToken: "tok", livekitUrl: "ws://x",
} as any);

describe("ring state (authoritative check before any ring is sent)", () => {
  beforeEach(() => { calls.clear(); sides.clear(); redisDown = true; });

  it("ringing while the call record says ringing", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("call_a", { status: "ringing", joinMethod: "app_to_app" });
    expect(await svc.getRingState("call_a")).toBe("ringing");
  });

  it("over once the call ended, failed, was missed or cancelled, or the record is gone", async () => {
    const svc = await import("../../server/modules/calls/service");
    for (const status of ["ended", "failed", "missed", "busy", "cancelled"]) {
      calls.set("call_b", { status, joinMethod: "app_to_app" });
      expect(await svc.getRingState("call_b")).toBe("over");
    }
    expect(await svc.getRingState("call_missing")).toBe("over");
  });

  it("a 1:1 call answered by the person is over; answered by their assistant still rings (take-over)", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("call_c", { status: "answered", joinMethod: "app_to_app" });
    expect(await svc.getRingState("call_c")).toBe("over");
    sides.set("call_c", { answeredBy: "assistant" });
    expect(await svc.getRingState("call_c")).toBe("ringing");
  });

  it("a conference keeps ringing for others after someone joined", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("conf_d", { status: "active", joinMethod: "conference" });
    expect(await svc.getRingState("conf_d")).toBe("ringing");
  });

  it("unavailable (fail closed) when the call store can't be read; unknown for older non-smart ids", async () => {
    const svc = await import("../../server/modules/calls/service");
    expect(await svc.getRingState("call_redis_error")).toBe("unavailable");
    expect(await svc.getRingState("12345")).toBe("unknown");
  });

  it("while the call store can't be read, no ring is pushed live, polled or offered on the lock screen", async () => {
    const svc = await import("../../server/modules/calls/service");
    const heard: any[] = [];
    const onRing = (e: any) => heard.push(e);
    svc.incomingCallBus.on("incoming:61", onRing);
    await svc.queueIncomingCall("61", entry("call_redis_error"));
    svc.incomingCallBus.off("incoming:61", onRing);
    expect(heard).toHaveLength(0);
    expect(await svc.getIncomingCallForCallee("61", "call_redis_error")).toBeNull();
    expect(await svc.popIncomingCall("61")).toBeNull();
  });
});

describe("queued rings and call end", () => {
  beforeEach(() => { calls.clear(); sides.clear(); redisDown = true; published.length = 0; });

  it("a call that ended while its ring was being queued is not sent anywhere", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("call_e", { status: "ended", joinMethod: "app_to_app" });
    const heard: any[] = [];
    const onRing = (e: any) => heard.push(e);
    svc.incomingCallBus.on("incoming:21", onRing);
    await svc.queueIncomingCall("21", entry("call_e"));
    svc.incomingCallBus.off("incoming:21", onRing);
    expect(heard).toHaveLength(0);
    expect(published.filter((p) => p[0] === "ring")).toHaveLength(0);
    expect(await svc.popIncomingCall("21")).toBeNull();
    expect(await svc.getIncomingCallForCallee("21", "call_e")).toBeNull();
  });

  it("ending a call removes its ring from the queue and the lock-screen record, and tells open streams", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("call_f", { status: "ringing", joinMethod: "app_to_app" });
    await svc.queueIncomingCall("22", entry("call_f"));
    expect((await svc.getIncomingCallForCallee("22", "call_f"))?.callId).toBe("call_f");
    const cancels: any[] = [];
    const onCancel = (id: any) => cancels.push(id);
    svc.incomingCallBus.on("cancel:22", onCancel);
    calls.set("call_f", { status: "ended", joinMethod: "app_to_app" });
    const users = await svc.cancelIncomingRingsForCall("call_f");
    svc.incomingCallBus.off("cancel:22", onCancel);
    expect(users).toContain("22");
    expect(cancels).toEqual(["call_f"]);
    expect(published.some((p) => p[0] === "cancel" && p[1] === "22" && p[2] === "call_f")).toBe(true);
    expect(await svc.popIncomingCall("22")).toBeNull();
    expect(await svc.getIncomingCallForCallee("22", "call_f")).toBeNull();
  });

  it("the call-terminal event from the call store triggers the clean-up", async () => {
    const svc = await import("../../server/modules/calls/service");
    const router = await import("../../server/modules/calls/smart-router");
    calls.set("call_g", { status: "ringing", joinMethod: "app_to_app" });
    await svc.queueIncomingCall("23", entry("call_g"));
    const cancels: any[] = [];
    svc.incomingCallBus.on("cancel:23", (id: any) => cancels.push(id));
    router.smartCallEvents.emit("call_terminal", { callId: "call_g", status: "ended" });
    await new Promise((r) => setTimeout(r, 20));
    expect(cancels).toEqual(["call_g"]);
    expect(await svc.getIncomingCallForCallee("23", "call_g")).toBeNull();
  });

  it("polling skips stale rings and returns the next live one", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("call_h1", { status: "ringing", joinMethod: "app_to_app" });
    calls.set("call_h2", { status: "ringing", joinMethod: "app_to_app" });
    await svc.queueIncomingCall("24", entry("call_h1"));
    await svc.queueIncomingCall("24", entry("call_h2"));
    calls.set("call_h1", { status: "ended", joinMethod: "app_to_app" }); // ended, but no clean-up ran (e.g. other instance missed)
    expect((await svc.popIncomingCall("24"))?.callId).toBe("call_h2");
  });

  it("a group call keeps a lock-screen record for each person rung", async () => {
    const svc = await import("../../server/modules/calls/service");
    calls.set("conf_i", { status: "ringing", joinMethod: "conference" });
    await svc.queueIncomingCall("31", entry("conf_i"));
    await svc.queueIncomingCall("32", entry("conf_i"));
    expect((await svc.getIncomingCallForCallee("31", "conf_i"))?.callId).toBe("conf_i");
    expect((await svc.getIncomingCallForCallee("32", "conf_i"))?.callId).toBe("conf_i");
    expect(await svc.getIncomingCallForCallee("33", "conf_i")).toBeNull();
  });
});

describe("stream tickets", () => {
  beforeEach(() => { redisDown = false; fakeKv.clear(); });
  afterEach(() => { vi.useRealTimers(); });

  it("a ticket works once, for its user and session", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    const { ticket, expiresInSeconds } = await t.issueSseTicket(7, 99);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresInSeconds).toBe(30);
    expect(await t.consumeSseTicket(ticket)).toEqual({ userId: 7, sessionId: 99 });
    expect(await t.consumeSseTicket(ticket)).toBeNull(); // replay
  });

  it("only a hash of the ticket is stored", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    const { ticket } = await t.issueSseTicket(7, 99);
    const keys = Array.from(fakeKv.keys());
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^sse:ticket:[0-9a-f]{64}$/);
    expect(keys[0]).not.toContain(ticket);
    expect(fakeKv.get(keys[0])).not.toContain(ticket);
  });

  it("an expired ticket is refused even if the store still holds it", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    vi.useFakeTimers({ toFake: ["Date"] });
    const { ticket } = await t.issueSseTicket(7, 99);
    vi.setSystemTime(Date.now() + 31_000);
    expect(await t.consumeSseTicket(ticket)).toBeNull();
  });

  it("malformed, unknown and non-string tickets are refused", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    expect(await t.consumeSseTicket("abc")).toBeNull();
    expect(await t.consumeSseTicket("x".repeat(43))).toBeNull();
    expect(await t.consumeSseTicket(undefined)).toBeNull();
    expect(await t.consumeSseTicket(["a"])).toBeNull();
  });

  it("two requests racing with one ticket: only one wins", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    const { ticket } = await t.issueSseTicket(7, 99);
    const results = await Promise.all([t.consumeSseTicket(ticket), t.consumeSseTicket(ticket)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("lifetime comes from SSE_TICKET_TTL_SECONDS, kept within 5..120", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    process.env.SSE_TICKET_TTL_SECONDS = "10"; expect(t.ticketTtlSeconds()).toBe(10);
    process.env.SSE_TICKET_TTL_SECONDS = "1"; expect(t.ticketTtlSeconds()).toBe(30);
    process.env.SSE_TICKET_TTL_SECONDS = "999"; expect(t.ticketTtlSeconds()).toBe(30);
    delete process.env.SSE_TICKET_TTL_SECONDS;
  });

  it("a ticket works only on the stream it was issued for", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    const chat = await t.issueSseTicket(7, 99, "/api/personal-chats/stream");
    expect(await t.consumeSseTicket(chat.ticket)).toBeNull(); // default = incoming-call stream: refused (and used up)
    const chat2 = await t.issueSseTicket(7, 99, "/api/personal-chats/stream");
    expect(await t.consumeSseTicket(chat2.ticket, "/api/personal-chats/stream")).toEqual({ userId: 7, sessionId: 99 });
    const biz = await t.issueSseTicket(7, 99, "/api/business/5/conversations/stream");
    expect(await t.consumeSseTicket(biz.ticket, "/api/business/6/conversations/stream")).toBeNull(); // other business
  });

  it("tickets are only issued for the known live-update streams", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    for (const ok of ["/api/calls/incoming/stream", "/api/personal-chats/stream", "/api/messaging/business/12/stream", "/api/business/3/conversations/stream"]) {
      expect(t.ticketStreamPath(ok)).toBe(ok);
    }
    for (const bad of ["/api/admin/users", "/api/business/0/conversations/stream", "/api/business/x/conversations/stream", "/api/personal-chats/stream?x=1", "", null, 5]) {
      expect(t.ticketStreamPath(bad)).toBeNull();
    }
    await expect(t.issueSseTicket(7, 99, "/api/admin/users")).rejects.toThrow();
  });

  it("with Redis down, a ticket still works once on the same instance", async () => {
    const t = await import("../../server/modules/calls/sse-ticket");
    redisDown = true;
    const { ticket } = await t.issueSseTicket(8, 100);
    expect(await t.consumeSseTicket(ticket)).toEqual({ userId: 8, sessionId: 100 });
    expect(await t.consumeSseTicket(ticket)).toBeNull();
  });
});

class FakeRes extends EventEmitter {
  chunks: string[] = [];
  statusCode = 200;
  headers: Record<string, string> = {};
  body: any = null;
  writableEnded = false;
  setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }
  flushHeaders() {}
  status(c: number) { this.statusCode = c; return this; }
  json(b: any) { this.body = b; this.writableEnded = true; return this; }
  write(c: string) { this.chunks.push(c); return true; }
  end() { this.writableEnded = true; }
}
const openFake = async (userId: number) => {
  const { openIncomingStream } = await import("../../server/modules/calls/incoming-stream");
  const req = new EventEmitter() as any;
  req.user = { id: userId };
  const res = new FakeRes();
  await openIncomingStream(req, res as any);
  return { req, res };
};
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("incoming-call stream", () => {
  beforeEach(() => { calls.clear(); sides.clear(); redisDown = true; delete process.env.SSE_MAX_CONNECTIONS_PER_USER; });

  it("writes a live ring once, skips rings for calls that are over, and sends call-ended", async () => {
    const svc = await import("../../server/modules/calls/service");
    const { req, res } = await openFake(41);
    calls.set("call_j", { status: "ringing", joinMethod: "app_to_app" });
    svc.incomingCallBus.emit("incoming:41", entry("call_j"));
    svc.incomingCallBus.emit("incoming:41", entry("call_j"));
    calls.set("call_k", { status: "ended", joinMethod: "app_to_app" });
    svc.incomingCallBus.emit("incoming:41", entry("call_k"));
    await tick();
    svc.incomingCallBus.emit("cancel:41", "call_j");
    svc.incomingCallBus.emit("incoming:41", entry("call_j")); // late duplicate after the end
    await tick();
    const all = res.chunks.join("");
    expect(all.match(/"callId":"call_j"/g)?.length).toBe(2); // one ring + one call-ended
    expect(all).toContain('event: call-ended\ndata: {"callId":"call_j"}');
    expect(all).not.toContain("call_k");
    req.emit("close");
  });

  it("a call that ends while its ring is being checked is not written", async () => {
    const svc = await import("../../server/modules/calls/service");
    const { req, res } = await openFake(42);
    calls.set("call_l", { status: "ringing", joinMethod: "app_to_app" });
    svc.incomingCallBus.emit("incoming:42", entry("call_l"));
    svc.incomingCallBus.emit("cancel:42", "call_l"); // arrives before the check finishes
    await tick();
    const all = res.chunks.join("");
    expect(all).not.toContain('"incoming"');
    expect(all).toContain("event: call-ended");
    req.emit("close");
  });

  it("limits open streams per user and frees the slot on disconnect", async () => {
    process.env.SSE_MAX_CONNECTIONS_PER_USER = "2";
    const a = await openFake(43);
    const b = await openFake(43);
    const c = await openFake(43);
    expect(c.res.statusCode).toBe(429);
    expect(c.res.body?.code).toBe("SSE_CONNECTION_LIMIT");
    expect(c.res.headers["retry-after"]).toBe("30");
    expect((await openFake(44)).res.statusCode).toBe(200); // other users unaffected
    a.req.emit("close");
    a.req.emit("close"); // clean-up runs once
    await tick();
    const d = await openFake(43);
    expect(d.res.statusCode).toBe(200);
    b.req.emit("close"); d.req.emit("close");
  });

  it("disconnect stops delivery (no listeners left behind)", async () => {
    const svc = await import("../../server/modules/calls/service");
    const before = svc.incomingCallBus.listenerCount("incoming:45");
    const { req, res } = await openFake(45);
    expect(svc.incomingCallBus.listenerCount("incoming:45")).toBe(before + 1);
    req.emit("close");
    expect(svc.incomingCallBus.listenerCount("incoming:45")).toBe(before);
    expect(svc.incomingCallBus.listenerCount("cancel:45")).toBe(0);
    calls.set("call_m", { status: "ringing", joinMethod: "app_to_app" });
    const n = res.chunks.length;
    svc.incomingCallBus.emit("incoming:45", entry("call_m"));
    await tick();
    expect(res.chunks.length).toBe(n);
  });

  it("shutdown tells every open stream to reconnect and closes it", async () => {
    const mod = await import("../../server/modules/calls/incoming-stream");
    await mod.closeAllIncomingStreams();
    const { res } = await openFake(46);
    expect(mod.openIncomingStreamCount()).toBe(1);
    expect(await mod.closeAllIncomingStreams()).toBe(1);
    expect(res.chunks.join("")).toContain("event: reconnect");
    expect(res.writableEnded).toBe(true);
    expect(mod.openIncomingStreamCount()).toBe(0);
  });
});
