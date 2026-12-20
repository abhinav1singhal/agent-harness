import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEvent } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runHeadless } from "../src/headless";
import { call, end, ScriptedProvider } from "../src/scripted";

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "headless-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});
const tuse = end("tool_use");

describe("headless run (FR-20)", () => {
  it("runs the same loop with no UI, verify gate and commit included", async () => {
    const provider = new ScriptedProvider([
      [call("1", "write_file", { path: "ok.txt", content: "hi" }), tuse],
      [call("2", "verify", {}), tuse],
      [call("3", "finish", { summary: "Wrote ok.txt." }), tuse],
    ]);
    const seen: string[] = [];
    const r = await runHeadless({
      prompt: "make ok.txt", provider, model: "claude-haiku-5-5", sandbox, commitOnDone: true,
      pack: { promptFragment: "Stack: test", verifyCommand: "test -f ok.txt" }, onEvent: (e) => seen.push(e.type),
    });
    expect(r.status).toBe("done");
    expect(r.summary).toBe("Wrote ok.txt.");
    expect(seen).toEqual(r.events.map((e) => e.type));
    expect(r.events.map((e) => e.type)).toContain("verify_result");
    expect(r.events.map((e) => e.type)).toContain("commit_created");
    expect(provider.requests[0]!.system).toContain("Stack: test");
    expect((await sandbox.exec("git log --format=%s")).output.trim()).toBe("Wrote ok.txt.");
  });

  it("produces events that all pass the protocol schema, with consecutive sequence numbers", async () => {
    const provider = new ScriptedProvider([[call("1", "list_files", {}), tuse], [call("2", "finish", { summary: "x" }), tuse]]);
    const r = await runHeadless({ prompt: "look", provider, model: "claude-haiku-5-5", sandbox });
    r.events.forEach((e, i) => {
      expect(e.seq).toBe(i + 1);
      expect(parseEvent(e).ok).toBe(true);
    });
    expect(r.events[0]).toMatchObject({ type: "user_message", text: "look" });
    expect(r.usage.turns).toBe(2);
  });

  it("refuses commands that need approval by default, and approves them on request", async () => {
    const script = () => new ScriptedProvider([
      [call("1", "run_command", { command: "rm -rf old && echo ran > ran.txt" }), tuse],
      [call("2", "finish", { summary: "x" }), tuse],
    ]);
    await runHeadless({ prompt: "p", provider: script(), model: "m", sandbox });
    expect((await sandbox.list()).map((e) => e.path)).not.toContain("ran.txt");
    await runHeadless({ prompt: "p", provider: script(), model: "m", sandbox, approvals: "approve" });
    expect(await sandbox.readFile("ran.txt")).toContain("ran");
  });

  it("continues a conversation from earlier events", async () => {
    const first = await runHeadless({ prompt: "one", provider: new ScriptedProvider([[call("1", "finish", { summary: "first" }), tuse]]), model: "m", sandbox });
    const provider = new ScriptedProvider([[call("2", "finish", { summary: "second" }), tuse]]);
    const second = await runHeadless({ prompt: "two", provider, model: "m", sandbox, history: first.events });
    expect(second.events[first.events.length]!.seq).toBe(first.events.length + 1); // numbering continues
    const sent = JSON.stringify(provider.requests[0]!.messages);
    expect(sent).toContain("one");
    expect(sent).toContain("two");
  });
});
