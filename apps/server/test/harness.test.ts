import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, end, ScriptedProvider, say } from "@harness/agent-core";
import { LocalSandbox, SandboxManager } from "@harness/sandbox";
import { Store } from "@harness/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Harness, type RunConfig } from "../src/harness";

let dir: string;
let store: Store;
let sandboxes: SandboxManager;
let config: RunConfig;
const tuse = end("tool_use");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-"));
  store = new Store(":memory:");
  store.createProject("p1", "One");
  sandboxes = new SandboxManager((id) => new LocalSandbox(join(dir, id)), 60_000);
  config = { model: "claude-haiku-5-5", spend: { blocked: false, remainingUsd: 10 } };
});
afterEach(async () => {
  await sandboxes.stopAll();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const make = () => new Harness({ store, sandboxes, getRunConfig: () => config });
const types = () => store.eventsAfter("p1").map((e) => e.type);
const finishes = () => store.eventsAfter("p1").filter((e) => e.type === "run_finished") as any[];

describe("run orchestration", () => {
  it("a message starts a run that builds, verifies and commits, and records every event", async () => {
    config.provider = new ScriptedProvider([
      [say("Writing."), call("1", "write_file", { path: "hello.txt", content: "hi" }), tuse],
      [call("2", "verify", {}), tuse],
      [call("3", "finish", { summary: "Wrote hello.txt." }), tuse],
    ]);
    // Use a fast stand-in verify command so this test does not install packages.
    const h = new Harness({ store, sandboxes, getRunConfig: () => config, pack: { ...(await import("@harness/stack-packs")).WEB_SQLITE, verifyCommand: "test -f hello.txt" } });
    expect(await h.sendMessage("p1", "make hello.txt")).toEqual({ ok: true });
    expect(h.isRunning("p1")).toBe(true);
    await h.idle("p1");
    expect(h.isRunning("p1")).toBe(false);
    expect(types()[0]).toBe("user_message");
    expect(types()).toContain("run_started");
    expect(types()).toContain("commit_created");
    expect(finishes()).toHaveLength(1);
    expect(finishes()[0]).toMatchObject({ status: "done", summary: "Wrote hello.txt." });
    expect(config.provider!.id).toBe("scripted");
    // The system prompt carries the Stack Pack conventions.
    expect((config.provider as ScriptedProvider).requests[0]!.system).toContain("web-sqlite");
  });

  it("queues a message sent during the run and never starts a second run", async () => {
    const provider = new ScriptedProvider([
      [call("1", "run_command", { command: "sleep 0.4" }), tuse],
      [call("2", "finish", { summary: "ok" }), tuse],
    ]);
    config.provider = provider;
    const h = make();
    await h.sendMessage("p1", "first");
    await new Promise((r) => setTimeout(r, 150));
    expect(await h.sendMessage("p1", "also this")).toEqual({ ok: true });
    await h.sendMessage("p1", "and that");
    await h.idle("p1");
    expect(types().filter((t) => t === "run_started")).toHaveLength(1);
    expect(store.eventsAfter("p1").filter((e) => e.type === "user_message").map((e: any) => e.text)).toEqual(["first", "also this", "and that"]);
    const second = JSON.stringify(provider.requests[1]!.messages.at(-1));
    expect(second).toContain("also this");
    expect(second).toContain("and that");
  });

  it("only one run per project, even when messages arrive at the same moment", async () => {
    config.provider = new ScriptedProvider([[call("1", "finish", { summary: "ok" }), tuse]], 30);
    const h = make();
    await Promise.all([h.sendMessage("p1", "a"), h.sendMessage("p1", "b"), h.sendMessage("p1", "c")]);
    await h.idle("p1");
    expect(types().filter((t) => t === "run_started")).toHaveLength(1);
  });

  it("Stop reaches the running loop and ends the run as interrupted", async () => {
    config.provider = new ScriptedProvider([[call("1", "run_command", { command: "sleep 30" }), tuse]]);
    const h = make();
    await h.sendMessage("p1", "go");
    await new Promise((r) => setTimeout(r, 300));
    expect((await h.stop("p1")).ok).toBe(true);
    await h.idle("p1");
    expect(finishes()[0].status).toBe("interrupted");
    expect(await h.stop("p1")).toEqual({ ok: false, reason: "Nothing is running." });
  });

  it("approve and deny reach the loop", async () => {
    const run = async (decision: "approved" | "denied") => {
      const s = new Store(":memory:");
      s.createProject("p1", "One");
      const sb = new SandboxManager((id) => new LocalSandbox(join(dir, decision, id)), 60_000);
      const h = new Harness({ store: s, sandboxes: sb, getRunConfig: () => ({
        model: "m", spend: { blocked: false, remainingUsd: 10 },
        provider: new ScriptedProvider([[call("1", "run_command", { command: "rm -rf old && echo ran > ran.txt" }), tuse], [call("2", "finish", { summary: "x" }), tuse]]),
      }) });
      await h.sendMessage("p1", "go");
      await new Promise((r) => setTimeout(r, 400));
      const req = s.eventsAfter("p1").find((e) => e.type === "approval_requested") as any;
      expect(req).toBeTruthy();
      expect(await h.resolveApproval("p1", "wrong-id", decision)).toMatchObject({ ok: false });
      expect((await h.resolveApproval("p1", req.approvalId, decision)).ok).toBe(true);
      await h.idle("p1");
      const ran = (await (await sb.get("p1")).list()).some((e) => e.path === "ran.txt");
      s.close();
      await sb.stopAll();
      return ran;
    };
    expect(await run("approved")).toBe(true);
    expect(await run("denied")).toBe(false);
  });

  it("does not start a run when the monthly ceiling is reached, and tells the user why", async () => {
    const provider = new ScriptedProvider([[call("1", "finish", { summary: "x" }), tuse]]);
    config = { model: "m", provider, spend: { blocked: true, reason: "Monthly spend ceiling reached ($10.00 of $10.00). Raise it in Settings.", remainingUsd: 0 } };
    const h = make();
    await h.sendMessage("p1", "go");
    expect(provider.requests).toHaveLength(0);
    expect(h.isRunning("p1")).toBe(false);
    expect(types()).toEqual(["user_message", "error"]);
    expect((store.eventsAfter("p1")[1] as any).message).toContain("Monthly spend ceiling reached");
  });

  it("caps a run at what is left of the month", async () => {
    // Each call costs $0.10 at Haiku prices; only $0.05 is left, so the run stops after one call.
    const big = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    config.provider = new ScriptedProvider([[call("x", "list_files", {}), end("tool_use", big)]]);
    config.spend = { blocked: false, remainingUsd: 0.05 };
    config.budget = { maxTokens: 100_000_000 };
    const h = make();
    await h.sendMessage("p1", "go");
    await h.idle("p1");
    expect(finishes()[0].status).toBe("budget_exceeded");
    expect(store.eventsAfter("p1").filter((e) => e.type === "usage")).toHaveLength(1);
  });

  it("asks for an API key when none is set", async () => {
    const h = make();
    await h.sendMessage("p1", "go");
    expect(types()).toEqual(["user_message", "error"]);
    expect((store.eventsAfter("p1")[1] as any).message).toMatch(/API key/);
  });

  it("reports a sandbox that cannot start instead of hanging", async () => {
    config.provider = new ScriptedProvider([[call("1", "finish", { summary: "x" }), tuse]]);
    const broken = new SandboxManager(() => { throw new Error("Docker is not running"); }, 1000);
    const h = new Harness({ store, sandboxes: broken, getRunConfig: () => config });
    await h.sendMessage("p1", "go");
    await h.idle("p1");
    expect(h.isRunning("p1")).toBe(false);
    expect((store.eventsAfter("p1").at(-1) as any).message).toMatch(/Docker is not running/);
  });

  it("continues the conversation in a second run, and recovers after a restart", async () => {
    const p1 = new ScriptedProvider([[call("1", "finish", { summary: "first done" }), tuse]]);
    config.provider = p1;
    const h = make();
    await h.sendMessage("p1", "first request");
    await h.idle("p1");

    // Simulate a crash in the middle of another run, then a restart.
    store.append("p1", { type: "user_message", text: "second request" });
    store.append("p1", { type: "run_started", runId: "dead", model: "m" });
    expect(store.recoverInterrupted()).toEqual([{ projectId: "p1", runId: "dead" }]);

    const p2 = new ScriptedProvider([[call("2", "finish", { summary: "third done" }), tuse]]);
    config.provider = p2;
    const h2 = make();
    await h2.sendMessage("p1", "third request");
    await h2.idle("p1");
    const seen = JSON.stringify(p2.requests[0]!.messages);
    expect(seen).toContain("first request");
    expect(seen).toContain("second request");
    expect(seen).toContain("third request");
    expect(finishes().map((f) => f.status)).toEqual(["done", "interrupted", "done"]);
  });

  it("refuses messages for an unknown project", async () => {
    expect(await make().sendMessage("nope", "hi")).toEqual({ ok: false, reason: "Unknown project." });
  });
});
