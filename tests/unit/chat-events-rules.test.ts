import { describe, expect, it } from "vitest";
import { eventMessageText, eventTimeProblem, eventWhenLabel, rsvpCounts } from "../../server/modules/chat/events-rules";

const NOW = Date.parse("2026-12-12T10:00:00Z");

describe("chat event rules", () => {
  it("accepts a normal future event", () => {
    expect(eventTimeProblem(new Date("2026-12-20T14:00:00Z"), new Date("2026-12-20T16:00:00Z"), NOW)).toBeNull();
    expect(eventTimeProblem(new Date("2026-12-20T14:00:00Z"), null, NOW)).toBeNull();
  });

  it("allows 'starting now' but not long past", () => {
    expect(eventTimeProblem(new Date(NOW - 30 * 60_000), null, NOW)).toBeNull();
    expect(eventTimeProblem(new Date(NOW - 2 * 3600_000), null, NOW)).toMatch(/passed/);
  });

  it("rejects bad end times and far-off or overlong events", () => {
    const s = new Date("2026-12-20T14:00:00Z");
    expect(eventTimeProblem(s, s, NOW)).toMatch(/after the start/);
    expect(eventTimeProblem(s, new Date("2027-01-20T14:00:00Z"), NOW)).toMatch(/14 days/);
    expect(eventTimeProblem(new Date("2028-12-20T14:00:00Z"), null, NOW)).toMatch(/year/);
  });

  it("writes the chat text in India time", () => {
    const when = new Date("2026-12-20T14:00:00Z"); // 7:30 pm IST
    expect(eventWhenLabel(when)).toMatch(/20 Dec/);
    expect(eventWhenLabel(when)).toMatch(/7:30/);
    expect(eventMessageText({ title: "Party", startsAt: when, location: "Home" })).toBe(`Event: Party\n${eventWhenLabel(when)}\nHome`);
    expect(eventMessageText({ title: "Party", startsAt: when, canceled: true })).toMatch(/^Canceled event: Party/);
  });

  it("counts answers", () => {
    expect(rsvpCounts([{ response: "going" }, { response: "going" }, { response: "maybe" }, { response: "x" }]))
      .toEqual({ going: 2, maybe: 1, not_going: 0 });
  });
});
