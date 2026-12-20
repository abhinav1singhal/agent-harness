import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CappedOutput, createEgressProxy, DockerRunner, DockerSandbox, guardLocalPath, guardPosixPath, isAllowed,
  LocalSandbox, SandboxManager, waitForPort,
} from "../src/index";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sbx-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("path guard", () => {
  it("allows paths inside the workspace", () => {
    expect(guardLocalPath(dir, "src/a.ts")).toContain("src");
    expect(guardLocalPath(dir, ".")).toBeTruthy();
  });
  it("blocks .. and absolute paths that leave the workspace", () => {
    expect(() => guardLocalPath(dir, "../x")).toThrow(/escapes/);
    expect(() => guardLocalPath(dir, "a/../../x")).toThrow(/escapes/);
    // An absolute path is treated as workspace-relative, so /etc/passwd lands inside the workspace.
    expect(guardLocalPath(dir, "/etc/passwd").startsWith(guardLocalPath(dir, "."))).toBe(true);
  });
  it("blocks a symlink that points outside", () => {
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    symlinkSync(outside, join(dir, "link"));
    expect(() => guardLocalPath(dir, "link/secret.txt")).toThrow(/link/);
    rmSync(outside, { recursive: true, force: true });
  });
  it("blocks writes inside .git and null bytes", () => {
    expect(() => guardLocalPath(dir, ".git/hooks/pre-commit", { write: true })).toThrow(/\.git/);
    expect(() => guardLocalPath(dir, "a\0b")).toThrow(/null/);
  });
  it("applies the same rules to container paths", () => {
    expect(guardPosixPath("/workspace", "a/b.ts")).toBe("/workspace/a/b.ts");
    expect(() => guardPosixPath("/workspace", "../etc/passwd")).toThrow(/escapes/);
    expect(() => guardPosixPath("/workspace", ".git/config", { write: true })).toThrow(/\.git/);
  });
});

describe("CappedOutput", () => {
  it("keeps head and tail of big output", () => {
    const c = new CappedOutput(100);
    c.push("A".repeat(500));
    c.push("Z".repeat(500));
    expect(c.truncated).toBe(true);
    const s = c.toString();
    expect(s.startsWith("A")).toBe(true);
    expect(s.endsWith("Z")).toBe(true);
    expect(s).toContain("omitted");
    expect(s.length).toBeLessThan(300);
  });
  it("leaves small output alone", () => {
    const c = new CappedOutput(100);
    c.push("hello");
    expect(c.toString()).toBe("hello");
  });
});

describe("LocalSandbox", () => {
  it("writes, reads, lists and deletes files", async () => {
    const s = new LocalSandbox(dir);
    await s.start();
    await s.writeFile("src/a.txt", "hi");
    expect(await s.readFile("src/a.txt")).toBe("hi");
    expect((await s.list(".", { recursive: true })).map((e) => e.path)).toEqual(["src", "src/a.txt"]);
    await s.deleteFile("src/a.txt");
    await expect(s.readFile("src/a.txt")).rejects.toThrow(/not found/);
    await expect(s.writeFile("../evil", "x")).rejects.toThrow(/escapes/);
  });

  it("runs commands, captures output and exit codes, and streams chunks", async () => {
    const s = new LocalSandbox(dir);
    const chunks: string[] = [];
    const r = await s.exec("echo out; echo err 1>&2; exit 3", { onOutput: (c) => chunks.push(c) });
    expect(r.exitCode).toBe(3);
    expect(r.output).toContain("out");
    expect(r.output).toContain("err");
    expect(chunks.join("")).toContain("out");
  });

  it("kills a command at its timeout", async () => {
    const s = new LocalSandbox(dir);
    const t = Date.now();
    const r = await s.exec("sleep 30", { timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it("stops a command when the signal aborts", async () => {
    const s = new LocalSandbox(dir);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const r = await s.exec("sleep 30", { signal: ac.signal });
    expect(r.aborted).toBe(true);
  });

  it("does not pass the model key or other host secrets to commands", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-secret-should-not-leak";
    process.env.GITHUB_TOKEN = "ghp_secret";
    const s = new LocalSandbox(dir);
    const r = await s.exec("env");
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GITHUB_TOKEN;
    expect(r.output).not.toContain("sk-secret");
    expect(r.output).not.toContain("ghp_secret");
    expect(r.output).toContain("HOME=");
  });

  it("runs a background process on PORT, reports logs, and detects a crash", async () => {
    const s = new LocalSandbox(dir);
    const states: string[] = [];
    s.onProcessChange((i) => states.push(i.state));
    const info = await s.startProcess(
      "web",
      `node -e "require('http').createServer((q,r)=>r.end('hello')).listen(process.env.PORT,()=>console.log('up'))"`,
    );
    expect(await waitForPort(info.port!, 8000)).toBe(true);
    const body = await new Promise<string>((res) => {
      request({ port: info.port, host: "127.0.0.1" }, (r) => {
        let b = "";
        r.on("data", (d) => (b += d));
        r.on("end", () => res(b));
      }).end();
    });
    expect(body).toBe("hello");
    expect(await s.processLogs("web")).toContain("up");
    await s.stopProcess("web");
    expect((await s.processInfo("web"))?.state).toBe("stopped");

    await s.startProcess("bad", "exit 4");
    await new Promise((r) => setTimeout(r, 400));
    expect((await s.processInfo("bad"))?.state).toBe("crashed");
    expect(states).toContain("crashed");
  });
});

describe("SandboxManager (FR-11)", () => {
  it("stops an idle sandbox and restarts it on next use with files intact", async () => {
    const root = join(dir, "p1");
    mkdirSync(root);
    const m = new SandboxManager(() => new LocalSandbox(root), 80);
    const a = await m.get("p1");
    await a.writeFile("keep.txt", "still here");
    await new Promise((r) => setTimeout(r, 250));
    expect(await a.isRunning()).toBe(false); // stopped when idle
    const b = await m.get("p1"); // restarts on open
    expect(await b.isRunning()).toBe(true);
    expect(await b.readFile("keep.txt")).toBe("still here");
    await m.stopAll();
  });
  it("keeps a busy sandbox alive", async () => {
    const m = new SandboxManager(() => new LocalSandbox(join(dir, "p")), 150);
    const a = await m.get("p");
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 70));
      m.touch("p");
    }
    expect(await a.isRunning()).toBe(true);
    await m.stopAll();
  });
});

describe("DockerSandbox (against a fake docker CLI)", () => {
  function fake(state: { exists: boolean; running: boolean }) {
    const calls: string[][] = [];
    const runner: DockerRunner = async (args, opts) => {
      calls.push(args);
      if (args[0] === "inspect") return state.exists ? { code: 0, stdout: String(state.running), stderr: "" } : { code: 1, stdout: "", stderr: "no such" };
      if (args[0] === "create") state.exists = true;
      if (args[0] === "start") state.running = true;
      if (args[0] === "stop") state.running = false;
      if (args[0] === "port") return { code: 0, stdout: "127.0.0.1:49153\n", stderr: "" };
      if (args.includes("find")) return { code: 0, stdout: "d\t0\t/workspace/src\nf\t12\t/workspace/src/a.ts\n", stderr: "" };
      if (args.includes("cat") && args.includes("--")) return { code: 0, stdout: "file body", stderr: "" };
      return { code: 0, stdout: opts?.stdin ?? "", stderr: "" };
    };
    return { calls, runner };
  }

  it("creates a hardened container with a volume and no secrets, then starts it", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-secret";
    const { calls, runner } = fake({ exists: false, running: false });
    const s = new DockerSandbox({ projectId: "p1", runner, proxyUrl: "http://host.docker.internal:3128" });
    await s.start();
    delete process.env.ANTHROPIC_API_KEY;
    const create = calls.find((c) => c[0] === "create")!;
    const text = create.join(" ");
    expect(text).toContain("-v harness-ws-p1:/workspace");
    expect(text).toContain("--cap-drop ALL");
    expect(text).toContain("no-new-privileges");
    expect(text).toContain("--memory 1g");
    expect(text).toContain("--user 1000:1000");
    expect(text).toContain("127.0.0.1::3000"); // published on localhost only
    expect(text).toContain("HTTPS_PROXY=http://host.docker.internal:3128");
    expect(text).not.toMatch(/sk-secret|API_KEY|TOKEN/);
    expect(calls.some((c) => c[0] === "start")).toBe(true);
  });

  it("restarts a stopped container without recreating it, and stop keeps the volume", async () => {
    const state = { exists: true, running: false };
    const { calls, runner } = fake(state);
    const s = new DockerSandbox({ projectId: "p1", runner });
    await s.start();
    expect(calls.some((c) => c[0] === "create")).toBe(false);
    expect(state.running).toBe(true);
    await s.stop();
    expect(calls.some((c) => c[0] === "rm" || c.includes("-v"))).toBe(false); // never removes the container or volume
    expect(state.running).toBe(false);
  });

  it("guards paths before calling docker", async () => {
    const { calls, runner } = fake({ exists: true, running: true });
    const s = new DockerSandbox({ projectId: "p1", runner });
    await expect(s.readFile("../../etc/passwd")).rejects.toThrow(/escapes/);
    await expect(s.writeFile(".git/config", "x")).rejects.toThrow(/\.git/);
    expect(calls).toHaveLength(0);
  });

  it("wraps commands in a kill timeout and lists files relative to the workspace", async () => {
    const { calls, runner } = fake({ exists: true, running: true });
    const s = new DockerSandbox({ projectId: "p1", runner });
    await s.exec("npm test", { timeoutMs: 20_000 });
    const exec = calls.find((c) => c[0] === "exec" && c.includes("timeout"))!;
    expect(exec).toContain("20s");
    expect(exec).toContain("-w");
    expect(await s.list(".", { recursive: true })).toEqual([
      { path: "src", type: "dir", size: 0 },
      { path: "src/a.ts", type: "file", size: 12 },
    ]);
    expect(await s.previewUrl(3000)).toBe("http://127.0.0.1:49153");
  });

  it("rejects bad project ids", () => {
    expect(() => new DockerSandbox({ projectId: "a b; rm -rf /" })).toThrow(/Invalid/);
  });
});

describe("egress allowlist proxy", () => {
  it("matches hosts and subdomains only", () => {
    expect(isAllowed("registry.npmjs.org", ["registry.npmjs.org"])).toBe(true);
    expect(isAllowed("a.registry.npmjs.org", ["registry.npmjs.org"])).toBe(true);
    expect(isAllowed("evilregistry.npmjs.org.attacker.com", ["registry.npmjs.org"])).toBe(false);
    expect(isAllowed("example.com", ["registry.npmjs.org"])).toBe(false);
  });

  it("refuses CONNECT to a blocked host", async () => {
    const proxy = createEgressProxy(["registry.npmjs.org"]);
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    const port = (proxy.address() as { port: number }).port;
    const reply = await new Promise<string>((res) => {
      const s = connect(port, "127.0.0.1", () => s.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n"));
      let b = "";
      s.on("data", (d) => (b += d));
      s.on("close", () => res(b));
    });
    proxy.close();
    expect(reply).toContain("403");
    expect(reply).toContain("example.com");
  });
});
