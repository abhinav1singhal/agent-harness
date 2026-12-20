import type { EventBody, HarnessEvent } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { initialState, reduce, reduceAll, TERMINAL_LIMIT } from "../src/lib/state";

let n = 0;
const ev = (body: EventBody): HarnessEvent => ({ seq: ++n, ts: 0, ...body }) as HarnessEvent;
const U = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01, turns: 1, elapsedMs: 5 };

const session = (): HarnessEvent[] => {
  n = 0;
  return [
    ev({ type: "user_message", text: "build" }),
    ev({ type: "run_started", runId: "r", model: "m" }),
    ev({ type: "text_delta", runId: "r", text: "Hel" }),
    ev({ type: "text_delta", runId: "r", text: "lo" }),
    ev({ type: "tool_call_started", runId: "r", callId: "c1", name: "write_file", args: { path: "a.ts" } }),
    ev({ type: "file_changed", runId: "r", path: "a.ts", kind: "write" }),
    ev({ type: "tool_call_finished", runId: "r", callId: "c1", ok: true, output: "wrote", durationMs: 3, truncated: false }),
    ev({ type: "plan_updated", runId: "r", items: [{ id: "1", text: "x", status: "done" }] }),
    ev({ type: "terminal_output", runId: "r", stream: "stdout", data: "hi\n" }),
    ev({ type: "process_status", status: "running", port: 3000, url: "http://127.0.0.1:3000" }),
    ev({ type: "usage", runId: "r", usage: U }),
    ev({ type: "commit_created", runId: "r", sha: "abc", message: "done" }),
    ev({ type: "run_finished", runId: "r", status: "done", summary: "Built it." }),
  ];
};

describe("view state", () => {
  it("builds the screen from events", () => {
    const s = reduceAll(session());
    expect(s.running).toBe(false);
    expect(s.items.map((i) => i.kind)).toEqual(["user", "assistant", "tool", "commit", "run_end"]);
    expect(s.items[1]).toMatchObject({ text: "Hello" });
    expect(s.items[2]).toMatchObject({ status: "ok", output: "wrote" });
    expect(s.plan).toHaveLength(1);
    expect(s.process).toMatchObject({ status: "running", url: "http://127.0.0.1:3000" });
    expect(s.usage?.usage.costUsd).toBe(0.01);
    expect(s.changed).toEqual({}); // cleared by the commit
    expect(s.lastSeq).toBe(13);
    expect(s.gap).toBe(false);
  });

  it("shows a running tool and a running run before they finish", () => {
    const s = reduceAll(session().slice(0, 5));
    expect(s.running).toBe(true);
    expect(s.items.at(-1)).toMatchObject({ kind: "tool", status: "running" });
    expect(s.changed).toEqual({});
  });

  it("marks changed files until the next commit", () => {
    expect(reduceAll(session().slice(0, 8)).changed).toEqual({ "a.ts": "write" });
  });

  it("ignores events it already has, so replay and live overlap cannot double anything", () => {
    const events = session();
    const once = reduceAll(events);
    expect(reduceAll([...events, ...events.slice(3, 9)], once)).toEqual(once);
    expect(reduceAll([...events.slice(0, 6), ...events])).toEqual(once);
  });

  it("flags a gap so the connection can resync", () => {
    const events = session();
    expect(reduceAll([events[0]!, events[2]!]).gap).toBe(true);
  });

  it("starts a new assistant message after a tool call, and a new run", () => {
    n = 0;
    const s = reduceAll([
      ev({ type: "text_delta", runId: "r", text: "a" }),
      ev({ type: "tool_call_started", runId: "r", callId: "c", name: "x", args: {} }),
      ev({ type: "text_delta", runId: "r", text: "b" }),
    ]);
    expect(s.items.map((i) => (i.kind === "assistant" ? i.text : i.kind))).toEqual(["a", "tool", "b"]);
  });

  it("records approvals and their outcome", () => {
    n = 0;
    const s = reduceAll([
      ev({ type: "approval_requested", runId: "r", approvalId: "a1", callId: "c", command: "rm -rf x", reason: "deletes" }),
      ev({ type: "approval_resolved", runId: "r", approvalId: "a1", decision: "denied" }),
    ]);
    expect(s.items[0]).toMatchObject({ kind: "approval", decision: "denied" });
  });

  it("keeps the terminal bounded and in order", () => {
    n = 0;
    let s = initialState();
    for (let i = 0; i < TERMINAL_LIMIT + 50; i++) s = reduce(s, ev({ type: "terminal_output", stream: "stdout", data: `${i}\n` }));
    expect(s.terminal).toHaveLength(TERMINAL_LIMIT);
    expect(s.terminal[0]!.data).toBe("50\n");
    expect(s.terminal.at(-1)!.data).toBe(`${TERMINAL_LIMIT + 49}\n`);
  });
});
