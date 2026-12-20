import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventBody } from "@harness/protocol";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitRun } from "../src/commit";
import { runAgent } from "../src/loop";
import { call, end, ScriptedProvider } from "../src/scripted";

let dir: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "commit-"));
  sandbox = new LocalSandbox(dir);
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});

const log = async () => (await sandbox.exec("git log --format=%B%x00", { timeoutMs: 10_000 })).output.split("\0").map((s) => s.trim()).filter(Boolean);
const tuse = end("tool_use");

describe("commitRun (FR-14)", () => {
  it("creates the repository on first use and commits with the summary as the message", async () => {
    await sandbox.writeFile("a.txt", "hello");
    const c = await commitRun(sandbox, "Added a.txt with a greeting.\n\nUse it like this: cat a.txt");
    expect(c?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await log()).toEqual(["Added a.txt with a greeting.\n\nUse it like this: cat a.txt"]);
  });

  it("does nothing when nothing changed", async () => {
    await sandbox.writeFile("a.txt", "hello");
    await commitRun(sandbox, "first");
    expect(await commitRun(sandbox, "second")).toBeUndefined();
    expect(await log()).toHaveLength(1);
  });

  it("makes one commit per run and respects .gitignore", async () => {
    await sandbox.writeFile(".gitignore", "node_modules\n");
    await sandbox.writeFile("node_modules/x/index.js", "junk");
    await sandbox.writeFile("a.txt", "1");
    await commitRun(sandbox, "run one");
    await sandbox.writeFile("a.txt", "2");
    await commitRun(sandbox, "run two");
    expect(await log()).toEqual(["run two", "run one"]);
    expect((await sandbox.exec("git ls-files")).output).not.toContain("node_modules");
  });

  it("handles awkward summaries: quotes, dollar signs and a fake heredoc end", async () => {
    await sandbox.writeFile("a.txt", "1");
    const nasty = `It's "done" $HOME \`whoami\`\nEOF\nHARNESS_END`;
    await commitRun(sandbox, nasty);
    expect(await log()).toEqual([nasty]);
  });
});

describe("commit at the end of a run", () => {
  const go = async (script: ScriptedProvider, commitOnDone = true) => {
    const events: EventBody[] = [];
    const result = await runAgent({
      runId: "r", provider: script, model: "m", system: "s", sandbox, emit: (b) => events.push(b), commitOnDone,
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    return { result, events };
  };

  it("commits when the run is done and emits commit_created before run_finished", async () => {
    const { result, events } = await go(new ScriptedProvider([
      [call("1", "write_file", { path: "app.txt", content: "x" }), tuse],
      [call("2", "finish", { summary: "Built the app." }), tuse],
    ]));
    expect(result.status).toBe("done");
    const types = events.map((e) => e.type);
    expect(types.indexOf("commit_created")).toBeGreaterThan(-1);
    expect(types.indexOf("commit_created")).toBeLessThan(types.indexOf("run_finished"));
    expect(types.at(-1)).toBe("run_finished");
    expect(await log()).toEqual(["Built the app."]);
    expect((events.find((e) => e.type === "commit_created") as any).message).toBe("Built the app.");
  });

  it("does not commit when the run does not end as done", async () => {
    const { result } = await go(new ScriptedProvider([
      [call("1", "write_file", { path: "app.txt", content: "x" }), tuse],
      [call("2", "ask_user", { question: "which colour?" }), tuse],
    ]));
    expect(result.status).toBe("needs_input");
    expect((await sandbox.exec("git rev-parse --git-dir")).exitCode).not.toBe(0);
  });

  it("does not commit unless asked to", async () => {
    await go(new ScriptedProvider([[call("1", "write_file", { path: "a.txt", content: "x" }), tuse], [call("2", "finish", { summary: "s" }), tuse]]), false);
    expect((await sandbox.exec("git rev-parse --git-dir")).exitCode).not.toBe(0);
  });
});
