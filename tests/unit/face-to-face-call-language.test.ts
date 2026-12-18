import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";

// Face-to-Face speaks the translation aloud: a text-only language (Odia,
// Italian, Dutch) must be refused at the socket, and the voice-ready ones
// accepted. Auth, billing and the database are faked; no network is used.
vi.mock("../../server/db", () => ({
  db: { query: { users: { findFirst: async () => ({ id: 7, isActive: true, organizationId: null }) } } },
}));
vi.mock("../../server/signaling-server", () => ({ verifyWsToken: async () => ({ userId: 7 }) }));
vi.mock("../../server/usage-enforcement", () => ({
  checkUserBillingStatus: async () => ({ allowed: true }),
  checkOrgBillingStatus: async () => ({ allowed: true }),
}));
vi.mock("../../server/ultra-pipeline", () => ({ preWarmCacheForCall: async () => undefined }));

class FakeSocket extends EventEmitter {
  sent: any[] = [];
  readyState = 1;
  OPEN = 1;
  send(data: string) { try { this.sent.push(JSON.parse(data)); } catch { /* binary */ } }
  close() { this.readyState = 3; }
}

async function connect() {
  const { setupFaceToFaceRealtimeWebSocket } = await import("../../server/face-to-face-stream-ws");
  const wss = new EventEmitter();
  setupFaceToFaceRealtimeWebSocket(wss as any);
  const ws = new FakeSocket();
  wss.emit("connection", ws, { url: "/ws/face-to-face?token=t&sessionId=s1", headers: { host: "localhost" } });
  for (let i = 0; i < 100 && !ws.sent.some((m) => m.type === "state"); i++) await new Promise((r) => setTimeout(r, 20));
  return ws;
}

const sendConfig = async (ws: FakeSocket, sourceLanguage: string, targetLanguage: string) => {
  ws.emit("message", Buffer.from(JSON.stringify({ type: "config", speaker: "person1", sourceLanguage, targetLanguage })), false);
  await new Promise((r) => setTimeout(r, 150));
};

describe("face-to-face socket call language", () => {
  it("refuses Odia / Italian / Dutch, accepts voice-ready and auto", async () => {
    const ws = await connect();
    expect(ws.sent.some((m) => m.type === "state")).toBe(true);

    for (const [src, tgt, bad] of [["or", "en", "or"], ["te", "it", "it"], ["nl", "auto", "nl"]]) {
      ws.sent = [];
      await sendConfig(ws, src, tgt);
      const err = ws.sent.find((m) => m.type === "error");
      expect(err?.code).toBe("CALL_LANGUAGE_REQUIRED");
      expect(err?.voiceLanguages?.some((l: any) => l.code === bad)).toBe(false);
    }

    for (const [src, tgt] of [["te", "en"], ["auto", "hi"]]) {
      ws.sent = [];
      await sendConfig(ws, src, tgt);
      expect(ws.sent.filter((m) => m.code === "CALL_LANGUAGE_REQUIRED")).toHaveLength(0);
    }
  }, 30_000);
});
