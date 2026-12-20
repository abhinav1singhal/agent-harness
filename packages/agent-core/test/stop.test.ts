import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventBody, HarnessEvent } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rebuildMessages } from "../src/history";
import { runAgent, type RunOptions } from "../src/loop";
import { call, end, ScriptedProvider } from "../src/scripted";
import type { Tool } from "../src/tools";

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stop-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});

const tuse = end("tool_use");
function start(provider: ScriptedProvider, extra: Partial<RunOptions> = {}) {
  const events: EventBody[] = [];
  const ac = new AbortController();
  const t0 = Date.now();
  const promise = runAgent({
    runId: "r", provider, model: "m", system: "s", sandbox, emit: (b) => events.push(b), sleep: async () => {},
    messages: [{ role: "user", content: [{ type: "text", text: "go" }] }], signal: ac.signal, ...extra,
  });
  return { events, stop: () => ac.abort(), promise, took: () => Date.now() - t0 };
}

describe("Stop (FR-2)", () => {
  it("ends the run as interrupted within 2 seconds while a command runs, and starts no new tool call", async () => {
    const p = new ScriptedProvider([[call("1", "run_command", { command: "sleep 30" }), call("2", "write_file", { path: "late.txt", content: "x" }), tuse]]);
    const r = start(p);
    await new Promise((res) => setTimeout(res, 300));
    const stopAt = Date.now();
    r.stop();
    const result = await r.promise;
    expect(result.status).toBe("interrupted");
    expect(Date.now() - stopAt).toBeLessThan(2000);
    const started = r.events.filter((e) => e.type === "tool_call_started").map((e: any) => e.callId);
    expect(started).toEqual(["1"]); // the second call never starts
    expect((await sandbox.list()).map((e) => e.path)).not.toContain("late.txt");
    expect(r.events.filter((e) => e.type === "run_finished")).toHaveLength(1);
    // Every started call has a finished event, so the log stays consistent.
    expect(r.events.filter((e) => e.type === "tool_call_finished").map((e: any) => e.callId)).toEqual(["1"]);
  });

  it("interrupts during a slow model response", async () => {
    const p = new ScriptedProvider([[call("1", "list_files", {}), tuse]], 500);
    const r = start(p);
    await new Promise((res) => setTimeout(res, 150));
    const stopAt = Date.now();
    r.stop();
    expect((await r.promise).status).toBe("interrupted");
    expect(Date.now() - stopAt).toBeLessThan(2000);
    expect(r.events.some((e) => e.type === "tool_call_started")).toBe(false);
  });

  it("gives up on a tool that ignores the stop signal", async () => {
    const stubborn: Tool = {
      spec: { name: "stubborn", description: "never returns quickly", inputSchema: { type: "object" } },
      timeoutMs: 60_000,
      run: () => new Promise((res) => setTimeout(() => res({ ok: true, output: "late" }), 10_000)),
    };
    const p = new ScriptedProvider([[call("1", "stubborn", {}), tuse]]);
    const r = start(p, { tools: [stubborn] });
    await new Promise((res) => setTimeout(res, 200));
    const stopAt = Date.now();
    r.stop();
    expect((await r.promise).status).toBe("interrupted");
    expect(Date.now() - stopAt).toBeLessThan(2500);
  });

  it("interrupts while waiting for an approval", async () => {
    const p = new ScriptedProvider([[call("1", "run_command", { command: "rm -rf old && echo done" }), tuse]]);
    const r = start(p, { requestApproval: () => new Promise(() => {}) });
    await new Promise((res) => setTimeout(res, 200));
    r.stop();
    expect((await r.promise).status).toBe("interrupted");
    expect(r.events.some((e) => e.type === "approval_resolved")).toBe(true);
    expect(r.events.filter((e) => e.type === "tool_call_started").length).toBe(1);
  });

  it("a signal already aborted before the run starts ends it at once", async () => {
    const ac = new AbortController();
    ac.abort();
    const p = new ScriptedProvider([[call("1", "list_files", {}), tuse]]);
    const events: EventBody[] = [];
    const result = await runAgent({
      runId: "r", provider: p, model: "m", system: "s", sandbox, emit: (b) => events.push(b), signal: ac.signal,
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    expect(result.status).toBe("interrupted");
    expect(p.requests).toHaveLength(0);
  });
});

describe("messages sent during a run (FR-2)", () => {
  it("are queued and join the conversation at the next turn", async () => {
    const queue: string[] = [];
    const p = new ScriptedProvider([
      [call("1", "list_files", {}), tuse],
      [call("2", "finish", { summary: "x" }), tuse],
    ]);
    let calls = 0;
    const drain = () => {
      calls++;
      if (calls === 2) queue.push("also add dark mode");
      return queue.splice(0);
    };
    const events: EventBody[] = [];
    await runAgent({
      runId: "r", provider: p, model: "m", system: "s", sandbox, emit: (b) => events.push(b), drainInbox: drain,
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    // The first model call did not see it; the second did, in the same user message as the tool result.
    expect(JSON.stringify(p.requests[0]!.messages)).not.toContain("dark mode");
    const last = p.requests[1]!.messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content.map((b) => b.type)).toEqual(["tool_result", "text"]);
    expect(JSON.stringify(last)).toContain("also add dark mode");
    // Roles still alternate.
    expect(p.requests[1]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("rebuild puts a message sent during a tool call next to that call's result", () => {
    const ev = (seq: number, b: EventBody): HarnessEvent => ({ seq, ts: seq, ...b }) as HarnessEvent;
    const log = [
      ev(1, { type: "user_message", text: "go" }),
      ev(2, { type: "run_started", runId: "r", model: "m" }),
      ev(3, { type: "tool_call_started", runId: "r", callId: "c1", name: "run_command", args: { command: "npm test" } }),
      ev(4, { type: "user_message", text: "also add dark mode" }), // sent while the command was running
      ev(5, { type: "tool_call_finished", runId: "r", callId: "c1", ok: true, output: "passed", durationMs: 5, truncated: false }),
      ev(6, { type: "text_delta", runId: "r", text: "Adding dark mode." }),
    ];
    const msgs = rebuildMessages(log);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(msgs[2]!.content.map((b) => b.type)).toEqual(["tool_result", "text"]);
    expect((msgs[2]!.content[0] as any).content).toBe("passed"); // the real result, not "interrupted"
    expect((msgs[2]!.content[1] as any).text).toBe("also add dark mode");
  });
});
