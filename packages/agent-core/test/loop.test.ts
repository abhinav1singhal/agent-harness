import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Budget, EventBody, HarnessEvent } from "@harness/protocol";
import { RunStatus } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compactHistory, rebuildMessages } from "../src/history";
import { runAgent } from "../src/loop";
import { call, end, ScriptedProvider, say } from "../src/scripted";
import { ModelProvider, ProviderError, type Message, type ModelChunk } from "../src/types";

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "loop-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});

const userMsg = (text: string): Message[] => [{ role: "user", content: [{ type: "text", text }] }];

async function go(provider: ModelProvider, text = "build it", budget: Partial<Budget> = {}) {
  const events: EventBody[] = [];
  const result = await runAgent({
    runId: "r1", provider, model: "claude-haiku-5-5", system: "sys", messages: userMsg(text), sandbox,
    emit: (b) => events.push(b), sleep: async () => {}, budget,
  });
  return { result, events };
}

const finished = (events: EventBody[]) => events.filter((e) => e.type === "run_finished");

describe("every run ends in exactly one allowed state (FR-4)", () => {
  const failing = (retryable: boolean): ModelProvider => ({
    id: "fail",
    // eslint-disable-next-line require-yield
    async *stream(): AsyncGenerator<ModelChunk> {
      throw new ProviderError("boom", retryable);
    },
  });

  const scenarios: [string, () => ModelProvider, string][] = [
    ["finish", () => new ScriptedProvider([[call("1", "finish", { summary: "all done" }), end("tool_use")]]), "done"],
    ["ask_user", () => new ScriptedProvider([[call("1", "ask_user", { question: "Which database?" }), end("tool_use")]]), "needs_input"],
    ["text only, twice", () => new ScriptedProvider([[say("hmm"), end()]]), "needs_input"],
    ["provider error", () => failing(false), "error"],
    ["provider error after retries", () => failing(true), "error"],
    ["runaway loop", () => new ScriptedProvider([[call("x", "list_files", {}), end("tool_use")]]), "budget_exceeded"],
  ];

  for (const [name, make, expected] of scenarios) {
    it(`${name} -> ${expected}`, async () => {
      const { result, events } = await go(make());
      expect(result.status).toBe(expected);
      expect(RunStatus.safeParse(result.status).success).toBe(true);
      expect(finished(events)).toHaveLength(1);
      expect(events.at(-1)?.type).toBe("run_finished");
      expect(events[0]?.type).toBe("run_started");
    });
  }

  it("reports the summary and question text", async () => {
    expect((await go(new ScriptedProvider([[call("1", "finish", { summary: "Built a todo app." }), end("tool_use")]]))).result.summary).toBe("Built a todo app.");
    expect((await go(new ScriptedProvider([[call("1", "ask_user", { question: "Which DB?" }), end("tool_use")]]))).result.summary).toBe("Which DB?");
  });
});

describe("the loop", () => {
  it("runs a tool, feeds the result back, and emits ordered events", async () => {
    const p = new ScriptedProvider([
      [say("Creating a file."), call("t1", "write_file", { path: "a.txt", content: "hello" }), end("tool_use")],
      [call("t2", "finish", { summary: "ok" }), end("tool_use")],
    ]);
    const { result, events } = await go(p);
    expect(result.status).toBe("done");
    expect(await sandbox.readFile("a.txt")).toBe("hello");
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("run_started");
    expect(types.at(-1)).toBe("run_finished");
    expect(types.filter((t) => t === "tool_call_started")).toHaveLength(2);
    expect(types.filter((t) => t === "usage")).toHaveLength(2);
    const idx = (t: string) => types.indexOf(t as never);
    expect(idx("tool_call_started")).toBeLessThan(idx("file_changed"));
    expect(idx("file_changed")).toBeLessThan(idx("tool_call_finished"));
    // The second model request contains the tool result from the first.
    const second = p.requests[1]!;
    const last = second.messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content[0]).toMatchObject({ type: "tool_result", toolUseId: "t1", isError: false });
  });

  it("sends the system prompt and all tool specs, including finish and ask_user", async () => {
    const p = new ScriptedProvider([[call("1", "finish", { summary: "x" }), end("tool_use")]]);
    await go(p);
    expect(p.requests[0]!.system).toBe("sys");
    const names = p.requests[0]!.tools.map((t) => t.name);
    expect(names).toContain("finish");
    expect(names).toContain("ask_user");
    expect(names).toContain("run_command");
  });

  it("tells the model when a tool fails or does not exist, and keeps going", async () => {
    const p = new ScriptedProvider([
      [call("1", "nope", {}), call("2", "read_file", { path: "missing.txt" }), end("tool_use")],
      [call("3", "finish", { summary: "gave up" }), end("tool_use")],
    ]);
    const { result } = await go(p);
    expect(result.status).toBe("done");
    const results = p.requests[1]!.messages.at(-1)!.content as any[];
    expect(results[0]).toMatchObject({ toolUseId: "1", isError: true });
    expect(results[0].content).toContain("Unknown tool");
    expect(results[1]).toMatchObject({ toolUseId: "2", isError: true });
  });

  it("answers every tool call, even those after finish", async () => {
    const p = new ScriptedProvider([[call("1", "finish", { summary: "x" }), call("2", "list_files", {}), end("tool_use")]]);
    const { events } = await go(p);
    const finishedCalls = events.filter((e) => e.type === "tool_call_finished").map((e: any) => e.callId);
    expect(finishedCalls).toEqual(["1"]); // second is skipped, not run
  });

  it("nudges once when the model stops without finishing, then accepts finish", async () => {
    const p = new ScriptedProvider([[say("I think I'm done."), end()], [call("1", "finish", { summary: "done" }), end("tool_use")]]);
    const { result } = await go(p);
    expect(result.status).toBe("done");
    expect(JSON.stringify(p.requests[1]!.messages.at(-1))).toContain("call finish");
  });

  it("retries temporary provider errors and then succeeds", async () => {
    let tries = 0;
    const flaky: ModelProvider = {
      id: "flaky",
      async *stream() {
        if (tries++ < 2) throw new ProviderError("overloaded", true);
        yield call("1", "finish", { summary: "ok" });
        yield end("tool_use");
      },
    };
    const { result } = await go(flaky);
    expect(tries).toBe(3);
    expect(result.status).toBe("done");
  });

  it("emits cumulative usage with cost", async () => {
    const big = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const p = new ScriptedProvider([[call("1", "list_files", {}), end("tool_use", big)], [call("2", "finish", { summary: "x" }), end("tool_use", big)]]);
    const { events, result } = await go(p, "build it", { maxTokens: 100_000_000 });
    const usages = events.filter((e) => e.type === "usage") as any[];
    expect(usages).toHaveLength(2);
    expect(usages[0].usage.costUsd).toBeCloseTo(0.1); // 1M input tokens at Haiku 5.5 price
    expect(usages[1].usage.costUsd).toBeCloseTo(0.2);
    expect(usages[1].usage.turns).toBe(2);
    expect(result.usage.costUsd).toBeCloseTo(0.2);
  });

  it("coalesces streamed text into fewer events but loses nothing", async () => {
    const words = Array.from({ length: 200 }, (_, i) => say(`w${i} `));
    const p = new ScriptedProvider([[...words, call("1", "finish", { summary: "x" }), end("tool_use")]]);
    const { events } = await go(p);
    const deltas = events.filter((e) => e.type === "text_delta") as any[];
    expect(deltas.length).toBeLessThan(100);
    expect(deltas.map((d) => d.text).join("")).toBe(Array.from({ length: 200 }, (_, i) => `w${i} `).join(""));
  });
});

describe("rebuilding the conversation from events", () => {
  const ev = (seq: number, b: EventBody): HarnessEvent => ({ seq, ts: seq, ...b }) as HarnessEvent;

  it("rebuilds alternating messages across two runs", async () => {
    const log: HarnessEvent[] = [];
    let seq = 0;
    const add = (b: EventBody) => log.push(ev(++seq, b));
    add({ type: "user_message", text: "make a file" });
    const p1 = new ScriptedProvider([
      [say("On it."), call("a", "write_file", { path: "x.txt", content: "1" }), end("tool_use")],
      [call("b", "ask_user", { question: "Anything else?" }), end("tool_use")],
    ]);
    await runAgent({ runId: "r1", provider: p1, model: "m", system: "s", messages: rebuildMessages(log), sandbox, emit: add });
    add({ type: "user_message", text: "no thanks" });
    const msgs = rebuildMessages(log);

    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(msgs[1]!.content.map((b) => b.type)).toEqual(["text", "tool_use"]);
    expect(msgs[2]!.content[0]).toMatchObject({ type: "tool_result", toolUseId: "a" });
    // The last user message carries the answer to ask_user plus the new text.
    expect(msgs[4]!.content.map((b) => b.type)).toEqual(["tool_result", "text"]);
    // The rebuilt history is exactly what the loop itself had sent on its second call.
    expect(JSON.stringify(p1.requests[1]!.messages)).toBe(JSON.stringify(msgs.slice(0, 3)));
  });

  it("gives an interrupted tool call a result so the history stays valid", () => {
    const log = [
      ev(1, { type: "user_message", text: "go" }),
      ev(2, { type: "run_started", runId: "r", model: "m" }),
      ev(3, { type: "tool_call_started", runId: "r", callId: "c1", name: "run_command", args: { command: "sleep 99" } }),
      ev(4, { type: "run_finished", runId: "r", status: "interrupted", summary: "restart" }),
      ev(5, { type: "user_message", text: "try again" }),
    ];
    const msgs = rebuildMessages(log);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const last = msgs[2]!.content;
    expect(last[0]).toMatchObject({ type: "tool_result", toolUseId: "c1", isError: true });
    expect(last[1]).toMatchObject({ type: "text", text: "try again" });
  });
});

describe("compaction", () => {
  it("shortens old tool output and large old arguments, keeps recent ones", () => {
    const big = "x".repeat(5000);
    const msgs: Message[] = [];
    for (let i = 0; i < 12; i++) {
      msgs.push({ role: "assistant", content: [{ type: "tool_use", id: `u${i}`, name: "write_file", input: { path: "a", content: big } }] });
      msgs.push({ role: "user", content: [{ type: "tool_result", toolUseId: `u${i}`, content: big }] });
    }
    const out = compactHistory(msgs);
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(msgs).length / 2);
    expect((out[0]!.content[0] as any).input.content).toContain("[shortened]");
    expect((out.at(-1)!.content[0] as any).content).toBe(big); // recent kept whole
    expect(msgs).toEqual(msgs.map((m) => m)); // input is not mutated
    expect((msgs[0]!.content[0] as any).input.content).toBe(big);
  });
});
