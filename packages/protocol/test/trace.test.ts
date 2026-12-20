import { describe, expect, it } from "vitest";
import { eventsFromJsonl, eventsToJsonl, type HarnessEvent } from "../src/index";

const events: HarnessEvent[] = [
  { seq: 1, ts: 10, type: "user_message", text: "hello\nworld" },
  { seq: 2, ts: 11, type: "run_started", runId: "r", model: "m" },
  { seq: 3, ts: 12, type: "terminal_output", stream: "stdout", data: "line one\n\u001b[32mgreen\u001b[0m\n" },
  { seq: 4, ts: 13, type: "run_finished", runId: "r", status: "done", summary: "ok \"quoted\"" },
];

describe("trace JSONL (FR-19)", () => {
  it("round-trips events exactly, including newlines, escapes and ANSI codes", () => {
    const text = eventsToJsonl(events);
    expect(text.split("\n").filter(Boolean)).toHaveLength(4); // one line per event
    expect(eventsFromJsonl(text)).toEqual(events);
  });
  it("handles an empty trace", () => {
    expect(eventsToJsonl([])).toBe("");
    expect(eventsFromJsonl("")).toEqual([]);
  });
  it("names the bad line when a trace is corrupt", () => {
    expect(() => eventsFromJsonl(`${JSON.stringify(events[0])}\nnot json\n`)).toThrow(/line 2 is not valid JSON/);
    expect(() => eventsFromJsonl(`${JSON.stringify({ seq: 1, ts: 1, type: "nope" })}\n`)).toThrow(/line 1 is not a valid event/);
  });
});
