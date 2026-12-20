import { describe, expect, it } from "vitest";
import { EventBody, parseClientMessage, parseEvent, parseServerMessage, RunStatus } from "../src/index";

describe("events", () => {
  it("accepts an event with type, seq and ts", () => {
    const r = parseEvent({ seq: 1, ts: 1000, type: "user_message", text: "hi" });
    expect(r.ok).toBe(true);
  });

  it("rejects an event without a sequence number or timestamp", () => {
    expect(parseEvent({ type: "user_message", text: "hi" }).ok).toBe(false);
    expect(parseEvent({ seq: 1, type: "user_message", text: "hi" }).ok).toBe(false);
  });

  it("rejects a zero or fractional sequence number", () => {
    expect(parseEvent({ seq: 0, ts: 1, type: "user_message", text: "x" }).ok).toBe(false);
    expect(parseEvent({ seq: 1.5, ts: 1, type: "user_message", text: "x" }).ok).toBe(false);
  });

  it("rejects an unknown event type", () => {
    expect(parseEvent({ seq: 1, ts: 1, type: "nope" }).ok).toBe(false);
  });

  it("rejects an event missing a required field", () => {
    expect(parseEvent({ seq: 1, ts: 1, type: "tool_call_started", runId: "r", name: "x", args: {} }).ok).toBe(false);
  });

  it("only allows the five run endings", () => {
    for (const s of ["done", "needs_input", "budget_exceeded", "interrupted", "error"]) {
      expect(RunStatus.safeParse(s).success).toBe(true);
    }
    expect(RunStatus.safeParse("finished").success).toBe(false);
    expect(EventBody.safeParse({ type: "run_finished", runId: "r", status: "ok", summary: "" }).success).toBe(false);
  });

  it("fills in defaults for optional cache counts and truncation", () => {
    const r = EventBody.parse({
      type: "tool_call_finished", runId: "r", callId: "c", ok: true, output: "", durationMs: 1,
    });
    expect(r.type === "tool_call_finished" && r.truncated).toBe(false);
  });
});

describe("client messages", () => {
  it("accepts each command", () => {
    expect(parseClientMessage('{"type":"hello","lastSeq":0}').ok).toBe(true);
    expect(parseClientMessage('{"type":"send_message","text":"build a todo app"}').ok).toBe(true);
    expect(parseClientMessage('{"type":"stop"}').ok).toBe(true);
    expect(parseClientMessage('{"type":"approve","approvalId":"a1"}').ok).toBe(true);
    expect(parseClientMessage('{"type":"deny","approvalId":"a1"}').ok).toBe(true);
  });

  it("rejects bad JSON, empty text, missing ids and unknown commands", () => {
    expect(parseClientMessage("{").ok).toBe(false);
    expect(parseClientMessage('{"type":"send_message","text":"   "}').ok).toBe(false);
    expect(parseClientMessage('{"type":"approve"}').ok).toBe(false);
    expect(parseClientMessage('{"type":"rm_rf"}').ok).toBe(false);
    expect(parseClientMessage('{"type":"hello","lastSeq":-1}').ok).toBe(false);
  });

  it("gives a readable error", () => {
    const r = parseClientMessage('{"type":"hello","lastSeq":"x"}');
    expect(r.ok === false && r.error).toContain("lastSeq");
  });
});

describe("server messages", () => {
  it("round-trips an event message", () => {
    const msg = { type: "event", event: { seq: 2, ts: 5, type: "text_delta", runId: "r", text: "a" } };
    const r = parseServerMessage(JSON.stringify(msg));
    expect(r.ok).toBe(true);
  });
  it("rejects an event message with a bad event", () => {
    expect(parseServerMessage('{"type":"event","event":{"seq":0}}').ok).toBe(false);
  });
});
