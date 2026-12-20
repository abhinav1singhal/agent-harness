import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { latestPlan, type EventBody, type HarnessEvent } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop";
import { call, end, ScriptedProvider } from "../src/scripted";

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plan-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});
const tuse = end("tool_use");

describe("task checklist (FR-3)", () => {
  it("offers update_plan and emits plan_updated events whose items change state as work proceeds", async () => {
    const p = new ScriptedProvider([
      [call("1", "update_plan", { items: [{ text: "Create schema", status: "in_progress" }, { text: "Add API", status: "pending" }] }), tuse],
      [call("2", "write_file", { path: "schema.sql", content: "create table t(id integer);" }), tuse],
      [call("3", "update_plan", { items: [{ text: "Create schema", status: "done" }, { text: "Add API", status: "in_progress" }] }), tuse],
      [call("4", "finish", { summary: "x" }), tuse],
    ]);
    const events: EventBody[] = [];
    await runAgent({ runId: "r", provider: p, model: "m", system: "s", sandbox, emit: (b) => events.push(b), messages: [{ role: "user", content: [{ type: "text", text: "go" }] }] });
    expect(p.requests[0]!.tools.map((t) => t.name)).toContain("update_plan");
    const plans = events.filter((e) => e.type === "plan_updated") as any[];
    expect(plans).toHaveLength(2);
    expect(plans[0].items.map((i: any) => i.status)).toEqual(["in_progress", "pending"]);
    expect(plans[1].items.map((i: any) => i.status)).toEqual(["done", "in_progress"]);
    expect(plans[1].items.map((i: any) => i.id)).toEqual(["1", "2"]);
    const ok = events.filter((e) => e.type === "tool_call_finished" && (e as any).callId === "3") as any[];
    expect(ok[0].output).toBe("Plan updated (1 of 2 done).");
  });

  it("rejects a malformed plan and tells the agent how to fix it", async () => {
    const p = new ScriptedProvider([
      [call("1", "update_plan", { items: [{ text: "x", status: "finished" }] }), call("2", "update_plan", { items: [] }), tuse],
      [call("3", "finish", { summary: "x" }), tuse],
    ]);
    const events: EventBody[] = [];
    await runAgent({ runId: "r", provider: p, model: "m", system: "s", sandbox, emit: (b) => events.push(b), messages: [{ role: "user", content: [{ type: "text", text: "go" }] }] });
    expect(events.filter((e) => e.type === "plan_updated")).toHaveLength(0);
    const r = events.filter((e) => e.type === "tool_call_finished") as any[];
    expect(r[0].ok).toBe(false);
    expect(r[0].output).toMatch(/Invalid plan/);
  });

  it("latestPlan returns the newest checklist from the event log, so the card is pinned and survives reopen", () => {
    const ev = (seq: number, b: EventBody): HarnessEvent => ({ seq, ts: seq, ...b }) as HarnessEvent;
    const log = [
      ev(1, { type: "plan_updated", runId: "r", items: [{ id: "1", text: "a", status: "pending" }] }),
      ev(2, { type: "user_message", text: "hi" }),
      ev(3, { type: "plan_updated", runId: "r", items: [{ id: "1", text: "a", status: "done" }] }),
      ev(4, { type: "user_message", text: "more" }),
    ];
    expect(latestPlan(log)).toEqual([{ id: "1", text: "a", status: "done" }]);
    expect(latestPlan([])).toEqual([]);
  });
});
