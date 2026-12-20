import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Budget, EventBody } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BUDGET, runAgent } from "../src/loop";
import { call, end, ScriptedProvider } from "../src/scripted";

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bud-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});

const tuse = end("tool_use");
const usage = (input: number, output = 0) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 });
const forever = (u = usage(10)) => new ScriptedProvider([[call("x", "list_files", {}), end("tool_use", u)]]);

async function go(provider: ScriptedProvider, budget: Partial<Budget>) {
  const events: EventBody[] = [];
  const t0 = Date.now();
  const result = await runAgent({
    runId: "r", provider, model: "claude-haiku-5-5", system: "s", sandbox, emit: (b) => events.push(b), sleep: async () => {},
    messages: [{ role: "user", content: [{ type: "text", text: "go" }] }], budget,
  });
  return { result, events, ms: Date.now() - t0 };
}

describe("run budgets (FR-16)", () => {
  it("has sensible defaults that keep one run cheap", () => {
    expect(DEFAULT_BUDGET).toEqual({ maxTurns: 40, maxTokens: 600_000, maxWallMs: 900_000, maxCostUsd: 1 });
  });

  it("stops at the turn limit with budget_exceeded and a clear message", async () => {
    const { result, events } = await go(forever(), { maxTurns: 3 });
    expect(result.status).toBe("budget_exceeded");
    expect(result.summary).toMatch(/turns 3 of 3/);
    expect(result.summary).toMatch(/Raise the limit in Settings/);
    expect(events.filter((e) => e.type === "usage")).toHaveLength(3);
    expect(events.filter((e) => e.type === "run_finished")).toHaveLength(1);
  });

  it("stops at the token limit", async () => {
    const { result } = await go(forever(usage(400, 100)), { maxTokens: 1000 });
    expect(result.status).toBe("budget_exceeded");
    expect(result.summary).toMatch(/tokens 1000 of 1000/);
  });

  it("stops at the cost limit", async () => {
    // 1M input tokens on Haiku 5.5 costs $0.10 per call; the limit is $0.25, so it stops on the third call.
    const { result } = await go(forever(usage(1_000_000)), { maxCostUsd: 0.25, maxTokens: 100_000_000 });
    expect(result.status).toBe("budget_exceeded");
    expect(result.summary).toMatch(/cost \$0\.30 of \$0\.25/);
  });

  it("stops at the wall-clock limit even in the middle of a model call", async () => {
    const slow = new ScriptedProvider([[call("x", "list_files", {}), end("tool_use")]], 400);
    const { result, ms } = await go(slow, { maxWallMs: 300 });
    expect(result.status).toBe("budget_exceeded");
    expect(result.summary).toMatch(/time/);
    expect(ms).toBeLessThan(3000);
  });

  it("cuts a long command short when the time budget runs out", async () => {
    const p = new ScriptedProvider([[call("1", "run_command", { command: "sleep 30" }), tuse]]);
    const { result, ms } = await go(p, { maxWallMs: 800 });
    expect(result.status).toBe("budget_exceeded");
    expect(ms).toBeLessThan(5000);
  });

  it("limits are configurable per run and sent with usage events for the meter", async () => {
    const { events } = await go(new ScriptedProvider([[call("1", "finish", { summary: "x" }), tuse]]), { maxTurns: 7, maxCostUsd: 0.5 });
    const u = events.find((e) => e.type === "usage") as any;
    expect(u.budget).toEqual({ ...DEFAULT_BUDGET, maxTurns: 7, maxCostUsd: 0.5 });
    expect(u.usage.turns).toBe(1);
  });

  it("does not interfere with a run that finishes within budget", async () => {
    const { result } = await go(new ScriptedProvider([[call("1", "finish", { summary: "ok" }), tuse]]), {});
    expect(result.status).toBe("done");
  });
});
