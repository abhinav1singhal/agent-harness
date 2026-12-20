import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventBody } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VerifyGate } from "../src/gate";
import { runAgent } from "../src/loop";
import { call, end, ScriptedProvider } from "../src/scripted";

describe("VerifyGate", () => {
  it("allows finish when nothing changed", () => {
    expect(new VerifyGate().checkFinish()).toBeNull();
  });
  it("rejects finish after a change with no verify, and says why", () => {
    const g = new VerifyGate();
    g.recordChange();
    expect(g.checkFinish()).toMatch(/not run verify/);
  });
  it("rejects finish after a failed verify and includes the output", () => {
    const g = new VerifyGate();
    g.recordChange();
    g.recordVerify(false, "TypeError: x is not a function");
    expect(g.checkFinish()).toContain("TypeError: x is not a function");
  });
  it("rejects a verify that is stale because of a later change", () => {
    const g = new VerifyGate();
    g.recordChange();
    g.recordVerify(true, "ok");
    expect(g.checkFinish()).toBeNull();
    g.recordChange();
    expect(g.checkFinish()).toMatch(/after the last passing verify/);
  });
  it("allows finish after change, then a passing verify", () => {
    const g = new VerifyGate();
    g.recordChange();
    g.recordVerify(true, "ok");
    expect(g.checkFinish()).toBeNull();
  });
});

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gate-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function go(provider: ScriptedProvider, verifyCommand = "test -f ok.txt") {
  const events: EventBody[] = [];
  const result = await runAgent({
    runId: "r", provider, model: "m", system: "s", sandbox, emit: (b) => events.push(b), sleep: async () => {},
    messages: [{ role: "user", content: [{ type: "text", text: "go" }] }], verifyCommand,
  });
  return { result, events };
}
const w = (id: string, path = "a.txt") => call(id, "write_file", { path, content: "x" });
const fin = (id: string) => call(id, "finish", { summary: "done" });
const tuse = end("tool_use");

describe("the verify gate in the loop (FR-6)", () => {
  it("rejects finish without a fresh passing verify, tells the agent why, then accepts after verify", async () => {
    const p = new ScriptedProvider([
      [w("1", "ok.txt"), tuse],
      [fin("2"), tuse], // too early
      [call("3", "verify", {}), tuse],
      [fin("4"), tuse],
    ]);
    const { result, events } = await go(p);
    expect(result.status).toBe("done");
    const rejected = events.find((e) => e.type === "tool_call_finished" && e.callId === "2") as any;
    expect(rejected.ok).toBe(false);
    expect(rejected.output).toMatch(/not run verify/);
    // The agent really saw the reason.
    const seen = JSON.stringify(p.requests[2]!.messages.at(-1));
    expect(seen).toContain("finish was rejected");
    expect(events.filter((e) => e.type === "verify_result")).toHaveLength(1);
  });

  it("a failing verify blocks finish until the problem is fixed and verified again", async () => {
    const p = new ScriptedProvider([
      [w("1"), tuse], // creates a.txt, but verify needs ok.txt
      [call("2", "verify", {}), tuse], // fails
      [fin("3"), tuse], // rejected: failed verify
      [w("4", "ok.txt"), tuse], // the fix
      [fin("5"), tuse], // rejected: the fix has not been verified
      [call("6", "verify", {}), tuse], // passes
      [fin("7"), tuse],
    ]);
    const { result, events } = await go(p);
    expect(result.status).toBe("done");
    const finishResults = events.filter((e) => e.type === "tool_call_finished" && ["3", "5", "7"].includes((e as any).callId)) as any[];
    expect(finishResults.map((e) => e.ok)).toEqual([false, false, true]);
    expect(finishResults[0].output).toMatch(/last verify run failed/);
    expect(finishResults[1].output).toMatch(/last verify run failed/); // the fix alone is not enough: verify must run again
    const v = events.filter((e) => e.type === "verify_result") as any[];
    expect(v.map((e) => e.ok)).toEqual([false, true]);
  });

  it("lets a run that changed nothing finish without verifying", async () => {
    const { result } = await go(new ScriptedProvider([[call("1", "list_files", {}), tuse], [fin("2"), tuse]]));
    expect(result.status).toBe("done");
  });

  it("treats a shell command that changes files as a change, but not one that only reads", async () => {
    // Verify first so we start clean, then run commands and try to finish.
    await sandbox.writeFile("ok.txt", "x");
    const reading = new ScriptedProvider([[call("1", "verify", {}), tuse], [call("2", "run_command", { command: "ls && cat ok.txt" }), tuse], [fin("3"), tuse]]);
    expect((await go(reading)).result.status).toBe("done");

    const changing = new ScriptedProvider([
      [call("1", "verify", {}), tuse],
      [call("2", "run_command", { command: "echo more > generated.txt" }), tuse],
      [fin("3"), tuse], // rejected: the command changed a file
      [call("4", "verify", {}), tuse],
      [fin("5"), tuse],
    ]);
    const { result, events } = await go(changing);
    expect(result.status).toBe("done");
    const f3 = events.find((e) => e.type === "tool_call_finished" && (e as any).callId === "3") as any;
    expect(f3.ok).toBe(false);
  });

  it("is off, and verify is not offered, when no verify command is configured", async () => {
    const p = new ScriptedProvider([[w("1"), tuse], [fin("2"), tuse]]);
    const events: EventBody[] = [];
    const result = await runAgent({
      runId: "r", provider: p, model: "m", system: "s", sandbox, emit: (b) => events.push(b),
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    expect(result.status).toBe("done");
    expect(p.requests[0]!.tools.map((t) => t.name)).not.toContain("verify");
  });
});
