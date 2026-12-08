import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/db", () => ({ db: {} }));
vi.mock("../../server/observability", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../server/modules/messaging/service", () => ({ sendBusinessAgentMessage: vi.fn(), sendUserInitiatedMessage: vi.fn() }));
vi.mock("../../server/modules/messaging/attachments", () => ({ shareAttachment: vi.fn() }));

const { checkAnswer } = await import("../../server/modules/messaging/forms");

const field = (type: string, extra: Record<string, unknown> = {}) => ({ id: "f", label: "Q", type, ...extra }) as Parameters<typeof checkAnswer>[0];

describe("form answers (WhatsApp Flows field types)", () => {
  it("checkboxes: a list of known options, joined for display", () => {
    const f = field("checkboxes", { options: ["A", "B", "C"], required: true });
    expect(checkAnswer(f, ["A", "C", "A"])).toEqual({ value: "A, C", values: ["A", "C"] });
    expect(checkAnswer(f, ["Z"])).toHaveProperty("error");
    expect(checkAnswer(f, [])).toHaveProperty("error");
    expect(checkAnswer(field("checkboxes", { options: ["A", "B"] }), [])).toEqual({ value: null });
  });

  it("opt-in: only a real tick counts; required means it must be ticked", () => {
    expect(checkAnswer(field("opt_in", { required: true }), true)).toEqual({ value: "Yes" });
    expect(checkAnswer(field("opt_in", { required: true }), false)).toHaveProperty("error");
    expect(checkAnswer(field("opt_in", { required: true }), "1")).toHaveProperty("error");
    expect(checkAnswer(field("opt_in"), false)).toEqual({ value: null });
  });

  it("dropdown: one of the options", () => {
    const f = field("dropdown", { options: ["Hyderabad", "Vizag"] });
    expect(checkAnswer(f, "Vizag")).toEqual({ value: "Vizag" });
    expect(checkAnswer(f, "Delhi")).toHaveProperty("error");
  });

  it("photo / document: only an uploaded /objects/ path, no tricks", () => {
    expect(checkAnswer(field("photo"), "/objects/uploads/abc-123")).toEqual({ value: "/objects/uploads/abc-123" });
    expect(checkAnswer(field("document"), "https://evil.example/x.pdf")).toHaveProperty("error");
    expect(checkAnswer(field("photo"), "/objects/../secret")).toHaveProperty("error");
  });
});
