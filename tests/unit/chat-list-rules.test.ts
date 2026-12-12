import { describe, expect, it } from "vitest";
import { lastMessageTick } from "../../server/chat-list-rules";

const me = 7;
describe("chat list ticks", () => {
  it("no tick for the other person's message or an empty chat", () => {
    expect(lastMessageTick(undefined, me, true)).toBeNull();
    expect(lastMessageTick({ senderUserId: 9, seenAt: new Date() }, me, true)).toBeNull();
  });
  it("sent, delivered, read", () => {
    expect(lastMessageTick({ senderUserId: me }, me, true)).toBe("sent");
    expect(lastMessageTick({ senderUserId: me, deliveredAt: new Date() }, me, true)).toBe("delivered");
    expect(lastMessageTick({ senderUserId: me, deliveredAt: new Date(), seenAt: new Date() }, me, true)).toBe("read");
  });
  it("read receipts off on either side: stays at delivered", () => {
    expect(lastMessageTick({ senderUserId: me, seenAt: new Date() }, me, false)).toBe("delivered");
  });
  it("deleted message: no tick", () => {
    expect(lastMessageTick({ senderUserId: me, seenAt: new Date(), isDeleted: true }, me, true)).toBeNull();
  });
});
