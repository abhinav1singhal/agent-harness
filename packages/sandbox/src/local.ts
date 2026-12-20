import { ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join, relative, sep } from "node:path";
import { CappedOutput } from "./capped";
import { guardLocalPath } from "./paths";
import type { ExecOptions, ExecResult, FileEntry, ProcessInfo, Sandbox } from "./types";
import { SandboxError } from "./types";

const OUTPUT_CAP = 60_000;

/**
 * Runs commands directly on the host inside a workspace folder.
 * NOT ISOLATED. For development and tests only; real use goes through DockerSandbox (ADR 0004).
 * It still strips the environment, so the model key never reaches the commands.
 */
export class LocalSandbox implements Sandbox {
  readonly kind = "local";
  private running = false;
  private procs = new Map<string, { child: ChildProcess; info: ProcessInfo; logs: CappedOutput; stopping: boolean }>();
  private listeners = new Set<(i: ProcessInfo) => void>();

  constructor(readonly root: string, private extraEnv: Record<string, string> = {}) {
    mkdirSync(root, { recursive: true });
  }

  async start() {
    this.running = true;
  }
  async stop() {
    for (const name of [...this.procs.keys()]) await this.stopProcess(name);
    this.running = false;
  }
  async isRunning() {
    return this.running;
  }

  private env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: this.root,
      LANG: "C.UTF-8",
      CI: "1",
      NODE_ENV: "development",
      ...this.extraEnv,
      ...extra,
    };
  }

  async readFile(path: string) {
    const abs = guardLocalPath(this.root, path);
    try {
      return readFileSync(abs, "utf8");
    } catch (e: any) {
      throw new SandboxError(e.code === "ENOENT" ? `File not found: ${path}` : `Cannot read ${path}: ${e.message}`);
    }
  }
  async writeFile(path: string, content: string) {
    const abs = guardLocalPath(this.root, path, { write: true });
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  async deleteFile(path: string) {
    rmSync(guardLocalPath(this.root, path, { write: true }), { force: true });
  }
  async list(dir = ".", opts: { recursive?: boolean } = {}): Promise<FileEntry[]> {
    const base = guardLocalPath(this.root, dir);
    const out: FileEntry[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d).sort()) {
        if (name === ".git" || name === "node_modules") continue;
        const abs = join(d, name);
        const st = statSync(abs);
        const rel = relative(this.root, abs).split(sep).join("/");
        out.push({ path: rel, type: st.isDirectory() ? "dir" : "file", size: st.isDirectory() ? 0 : st.size });
        if (st.isDirectory() && opts.recursive) walk(abs);
      }
    };
    walk(base);
    return out;
  }

  exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    const cwd = guardLocalPath(this.root, opts.cwd ?? ".");
    const out = new CappedOutput(OUTPUT_CAP);
    return new Promise((resolve) => {
      const child = spawn("bash", ["-c", command], { cwd, env: this.env(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let timedOut = false;
      let aborted = false;
      const killGroup = () => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      };
      const timer = opts.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            killGroup();
          }, opts.timeoutMs)
        : undefined;
      const onAbort = () => {
        aborted = true;
        killGroup();
      };
      if (opts.signal?.aborted) onAbort();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      const feed = (stream: "stdout" | "stderr") => (b: Buffer) => {
        const s = b.toString("utf8");
        out.push(s);
        opts.onOutput?.(s, stream);
      };
      child.stdout.on("data", feed("stdout"));
      child.stderr.on("data", feed("stderr"));
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        resolve({ exitCode: code, output: out.toString(), truncated: out.truncated, timedOut, aborted });
      });
      child.on("error", (e) => {
        out.push(String(e));
      });
    });
  }

  private emit(info: ProcessInfo) {
    for (const l of this.listeners) l({ ...info });
  }

  async startProcess(name: string, command: string, opts: { port?: number } = {}): Promise<ProcessInfo> {
    await this.stopProcess(name);
    const port = opts.port ?? (await freePort());
    const logs = new CappedOutput(OUTPUT_CAP * 2);
    const child = spawn("bash", ["-c", command], {
      cwd: this.root,
      env: this.env({ PORT: String(port) }),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const entry = { child, logs, stopping: false, info: { name, state: "running", command, port } as ProcessInfo };
    this.procs.set(name, entry);
    child.stdout.on("data", (b) => logs.push(b.toString()));
    child.stderr.on("data", (b) => logs.push(b.toString()));
    child.on("close", (code) => {
      entry.info = { ...entry.info, state: entry.stopping ? "stopped" : "crashed", exitCode: code };
      this.emit(entry.info);
    });
    this.emit(entry.info);
    return { ...entry.info };
  }

  async stopProcess(name: string) {
    const p = this.procs.get(name);
    if (!p || p.info.state !== "running") return;
    p.stopping = true;
    try {
      if (p.child.pid) process.kill(-p.child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
    await new Promise<void>((r) => (p.child.exitCode !== null || p.child.signalCode ? r() : p.child.once("close", () => r())));
  }

  async processInfo(name: string) {
    const p = this.procs.get(name);
    return p ? { ...p.info } : undefined;
  }
  async processLogs(name: string, tailBytes = 8000) {
    const p = this.procs.get(name);
    if (!p) throw new SandboxError(`No process named ${name}`);
    return p.logs.toString().slice(-tailBytes);
  }
  onProcessChange(fn: (i: ProcessInfo) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  async previewUrl(port: number) {
    return `http://127.0.0.1:${port}`;
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const p = (srv.address() as { port: number }).port;
      srv.close(() => resolve(p));
    });
    srv.on("error", reject);
  });
}

/** Resolve true once something accepts connections on the port, false on timeout. */
export async function waitForPort(port: number, timeoutMs = 15_000, host = "127.0.0.1"): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((res) => {
      const s = createConnection({ port, host }, () => {
        s.destroy();
        res(true);
      });
      s.on("error", () => res(false));
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
