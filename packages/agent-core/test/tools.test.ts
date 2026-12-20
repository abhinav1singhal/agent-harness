import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSandbox } from "@harness/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capResult, CORE_TOOLS, MAX_RESULT_CHARS, toolByName, type ToolContext } from "../src/tools";

let dir: string;
let sandbox: LocalSandbox;
let changed: string[];
let terminal: string[];
let ctx: ToolContext;
const run = (name: string, args: unknown) => toolByName(CORE_TOOLS, name)!.run(args, ctx);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tools-"));
  sandbox = new LocalSandbox(dir);
  changed = [];
  terminal = [];
  ctx = {
    sandbox,
    signal: new AbortController().signal,
    terminal: (c) => terminal.push(c),
    fileChanged: (p, k) => changed.push(`${k}:${p}`),
    processChanged: () => {},
  };
});
afterEach(async () => {
  await sandbox.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("every tool has a schema, a timeout, an output cap and a path guard (FR-5)", () => {
  it("has a JSON schema and a timeout on each tool", () => {
    expect(CORE_TOOLS.map((t) => t.spec.name)).toEqual([
      "read_file", "write_file", "edit_file", "delete_file", "list_files", "search_files", "run_command", "start_process", "stop_process", "read_logs",
    ]);
    for (const t of CORE_TOOLS) {
      expect(t.spec.inputSchema.type).toBe("object");
      expect(t.spec.description.length).toBeGreaterThan(10);
      expect(t.timeoutMs).toBeGreaterThan(0);
    }
  });

  it("path guard: file tools refuse paths outside the workspace", async () => {
    for (const [tool, args] of [
      ["read_file", { path: "../../etc/passwd" }],
      ["write_file", { path: "../x", content: "x" }],
      ["edit_file", { path: "../x", old_string: "a", new_string: "b" }],
      ["delete_file", { path: "../x" }],
      ["list_files", { path: "../.." }],
    ] as const) {
      const r = await run(tool, args);
      expect(r.ok, tool).toBe(false);
      expect(r.output, tool).toMatch(/escapes/);
    }
    expect(changed).toEqual([]);
  });

  it("output cap: big results are trimmed with a note", async () => {
    await sandbox.writeFile("big.txt", "x".repeat(50_000));
    const r = await run("read_file", { path: "big.txt" });
    expect(r.output.length).toBeLessThan(MAX_RESULT_CHARS + 200);
    expect(r.truncated).toBe(true);
    expect(r.output).toContain("omitted");
    expect(capResult("short").truncated).toBe(false);
  });

  it("timeout: a slow tool is cut off", async () => {
    const slow = toolByName(CORE_TOOLS, "list_files")!;
    ctx = { ...ctx, maxToolMs: 50 };
    const orig = sandbox.list.bind(sandbox);
    sandbox.list = async (...a) => (await new Promise((r) => setTimeout(r, 300)), orig(...a));
    const r = await slow.run({}, ctx);
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/timed out/);
  });

  it("schema: bad arguments give a readable error and nothing runs", async () => {
    const r = await run("write_file", { path: "", content: 5 });
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/Invalid arguments/);
    expect(await sandbox.list()).toEqual([]);
  });
});

describe("file tools", () => {
  it("writes, reads with line numbers, and lists", async () => {
    expect((await run("write_file", { path: "src/a.ts", content: "one\ntwo\nthree" })).ok).toBe(true);
    expect(changed).toEqual(["write:src/a.ts"]);
    const read = await run("read_file", { path: "src/a.ts" });
    expect(read.output).toBe("1\tone\n2\ttwo\n3\tthree");
    expect((await run("read_file", { path: "src/a.ts", offset: 2, limit: 1 })).output).toContain("2\ttwo");
    expect((await run("list_files", { recursive: true })).output).toContain("src/a.ts");
    expect((await run("list_files", { path: "src" })).output).toContain("src/a.ts (13 bytes)");
  });

  it("edit_file needs exactly one match unless replace_all", async () => {
    await sandbox.writeFile("f.txt", "a b a");
    expect((await run("edit_file", { path: "f.txt", old_string: "zzz", new_string: "y" })).output).toMatch(/not found/);
    expect((await run("edit_file", { path: "f.txt", old_string: "a", new_string: "y" })).output).toMatch(/2 places/);
    expect((await run("edit_file", { path: "f.txt", old_string: "b", new_string: "$&" })).ok).toBe(true);
    expect(await sandbox.readFile("f.txt")).toBe("a $& a");
    expect((await run("edit_file", { path: "f.txt", old_string: "a", new_string: "y", replace_all: true })).ok).toBe(true);
    expect(await sandbox.readFile("f.txt")).toBe("y $& y");
    expect(changed).toEqual(["edit:f.txt", "edit:f.txt"]);
  });

  it("delete_file removes and reports", async () => {
    await sandbox.writeFile("gone.txt", "x");
    expect((await run("delete_file", { path: "gone.txt" })).ok).toBe(true);
    expect(changed).toContain("delete:gone.txt");
  });

  it("search_files finds lines with file and number, and says when nothing matches", async () => {
    await sandbox.writeFile("a.ts", "const x = 1;\nfunction hello() {}\n");
    await sandbox.writeFile("node_modules/m.js", "function hello() {}");
    const r = await run("search_files", { pattern: "func.*hello" });
    expect(r.output).toContain("a.ts:2:function hello");
    expect(r.output).not.toContain("node_modules");
    expect((await run("search_files", { pattern: "nothing-here" })).output).toBe("No matches.");
    // A pattern with a quote cannot break out of the command.
    expect((await run("search_files", { pattern: "'; touch pwned; '" })).ok).toBe(true);
    expect((await sandbox.list()).map((e) => e.path)).not.toContain("pwned");
  });
});

describe("run_command", () => {
  it("reports exit code, output and streams to the terminal", async () => {
    const r = await run("run_command", { command: "echo hi && exit 2" });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("Exit code 2.");
    expect(r.output).toContain("hi");
    expect(terminal.join("")).toContain("hi");
    expect((await run("run_command", { command: "echo fine" })).ok).toBe(true);
  });

  it("kills a command at its time limit", async () => {
    const r = await run("run_command", { command: "sleep 20", timeout_seconds: 1 });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("timed out");
  });

  it("stops a running command when the run is aborted", async () => {
    const ac = new AbortController();
    const c2 = { ...ctx, signal: ac.signal };
    setTimeout(() => ac.abort(), 200);
    const r = await toolByName(CORE_TOOLS, "run_command")!.run({ command: "sleep 20" }, c2);
    expect(r.output).toContain("stopped");
  });
});

describe("background processes", () => {
  it("starts a server, reads its logs and stops it", async () => {
    const states: string[] = [];
    const c2 = { ...ctx, processChanged: (i: { state: string }) => states.push(i.state) };
    const start = await toolByName(CORE_TOOLS, "start_process")!.run(
      { name: "web", command: `node -e "require('http').createServer((q,r)=>r.end('ok')).listen(process.env.PORT,()=>console.log('listening'))"` },
      c2 as ToolContext,
    );
    expect(start.ok, start.output).toBe(true);
    expect(states).toEqual(["starting", "running"]);
    expect((await run("read_logs", { name: "web" })).output).toContain("listening");
    await run("stop_process", { name: "web" });
    expect((await sandbox.processInfo("web"))?.state).toBe("stopped");
  });

  it("reports a process that crashes on start, with its logs", async () => {
    const r = await run("start_process", { name: "bad", command: "echo boom 1>&2; exit 1" });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("boom");
  });
});
