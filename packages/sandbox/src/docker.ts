import { spawn } from "node:child_process";
import { CappedOutput } from "./capped";
import { guardPosixPath } from "./paths";
import type { ExecOptions, ExecResult, FileEntry, ProcessInfo, Sandbox } from "./types";
import { SandboxError } from "./types";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  aborted?: boolean;
}
export interface RunOptions {
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
}
/** Runs the docker CLI. Injected so the sandbox logic can be tested without a daemon. */
export type DockerRunner = (args: string[], opts?: RunOptions) => Promise<RunResult>;

export const cliRunner: DockerRunner = (args, opts = {}) =>
  new Promise((resolve) => {
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let aborted = false;
    const kill = () => child.kill("SIGKILL");
    const onAbort = () => {
      aborted = true;
      kill();
    };
    if (opts.signal?.aborted) onAbort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = opts.timeoutMs ? setTimeout(kill, opts.timeoutMs) : undefined;
    child.stdout.on("data", (b) => {
      const s = b.toString();
      stdout += s;
      opts.onOutput?.(s, "stdout");
    });
    child.stderr.on("data", (b) => {
      const s = b.toString();
      stderr += s;
      opts.onOutput?.(s, "stderr");
    });
    child.on("error", (e) => resolve({ code: 127, stdout, stderr: stderr + String(e) }));
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr, aborted });
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });

export interface DockerOptions {
  projectId: string;
  image?: string;
  runner?: DockerRunner;
  /** Egress allowlist proxy, e.g. http://host.docker.internal:3128 */
  proxyUrl?: string;
  memory?: string;
  cpus?: string;
  /** Port the generated app listens on inside the container. */
  appPort?: number;
}

export const WORKSPACE = "/workspace";
const OUTPUT_CAP = 60_000;

/**
 * One container per project with a named volume for the workspace (ADR 0004, FR-11).
 * The container gets no secrets: its environment is built here and contains only the proxy and PORT.
 */
export class DockerSandbox implements Sandbox {
  readonly kind = "docker";
  readonly name: string;
  readonly volume: string;
  private run: DockerRunner;
  private appPort: number;
  private listeners = new Set<(i: ProcessInfo) => void>();
  private procs = new Map<string, ProcessInfo & { stopping?: boolean }>();
  private poller?: ReturnType<typeof setInterval>;
  private execCounter = 0;

  constructor(private opts: DockerOptions) {
    if (!/^[a-zA-Z0-9_-]+$/.test(opts.projectId)) throw new SandboxError("Invalid project id");
    this.name = `harness-${opts.projectId}`;
    this.volume = `harness-ws-${opts.projectId}`;
    this.run = opts.runner ?? cliRunner;
    this.appPort = opts.appPort ?? 3000;
  }

  /** The arguments used to create the container. Exposed for tests and review. */
  createArgs(): string[] {
    const env: Record<string, string> = { PORT: String(this.appPort), CI: "1", HOME: WORKSPACE };
    if (this.opts.proxyUrl) {
      for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) env[k] = this.opts.proxyUrl;
    }
    return [
      "create", "--name", this.name,
      "--label", "harness=1",
      "-v", `${this.volume}:${WORKSPACE}`, "-w", WORKSPACE,
      "--user", "1000:1000",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--pids-limit", "512",
      "--memory", this.opts.memory ?? "1g", "--cpus", this.opts.cpus ?? "1",
      "--add-host", "host.docker.internal:host-gateway",
      "-p", `127.0.0.1::${this.appPort}`,
      ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      this.opts.image ?? "harness-sandbox:latest",
      "sleep", "infinity",
    ];
  }

  private async must(args: string[], opts?: RunOptions): Promise<RunResult> {
    const r = await this.run(args, opts);
    if (r.code !== 0) throw new SandboxError(`docker ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
    return r;
  }

  async isRunning() {
    const r = await this.run(["inspect", "-f", "{{.State.Running}}", this.name]);
    return r.code === 0 && r.stdout.trim() === "true";
  }

  async start() {
    const r = await this.run(["inspect", "-f", "{{.State.Running}}", this.name]);
    if (r.code !== 0) await this.must(this.createArgs());
    if (r.code !== 0 || r.stdout.trim() !== "true") await this.must(["start", this.name]);
  }

  async stop() {
    if (this.poller) clearInterval(this.poller);
    this.poller = undefined;
    // Volume is kept, so files survive the stop.
    await this.run(["stop", "-t", "5", this.name]);
    for (const p of this.procs.values()) if (p.state === "running") p.state = "stopped";
  }

  private abs(path: string, write = false) {
    return guardPosixPath(WORKSPACE, path, { write });
  }

  async readFile(path: string) {
    const r = await this.run(["exec", this.name, "cat", "--", this.abs(path)]);
    if (r.code !== 0) throw new SandboxError(`File not found or unreadable: ${path}`);
    return r.stdout;
  }
  async writeFile(path: string, content: string) {
    await this.must(
      ["exec", "-i", this.name, "sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", this.abs(path, true)],
      { stdin: content },
    );
  }
  async deleteFile(path: string) {
    await this.must(["exec", this.name, "rm", "-rf", "--", this.abs(path, true)]);
  }
  async list(dir = ".", opts: { recursive?: boolean } = {}): Promise<FileEntry[]> {
    const base = this.abs(dir);
    const depth = opts.recursive ? [] : ["-maxdepth", "1"];
    const r = await this.must([
      "exec", this.name, "find", base, ...depth, "-mindepth", "1",
      "(", "-name", ".git", "-o", "-name", "node_modules", ")", "-prune", "-o",
      "-printf", "%y\t%s\t%p\n",
    ]);
    return r.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [y, size, p] = line.split("\t") as [string, string, string];
        return { path: p.slice(WORKSPACE.length + 1), type: y === "d" ? ("dir" as const) : ("file" as const), size: Number(size) };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    const cwd = this.abs(opts.cwd ?? ".");
    const id = `harness-exec-${++this.execCounter}-${Date.now()}`;
    const secs = Math.max(1, Math.ceil((opts.timeoutMs ?? 120_000) / 1000));
    const out = new CappedOutput(OUTPUT_CAP);
    const args = ["exec", "-w", cwd, this.name, "timeout", "-s", "KILL", `${secs}s`, "bash", "-c", `: ${id}; ${command}`];
    const r = await this.run(args, {
      signal: opts.signal,
      timeoutMs: secs * 1000 + 3000,
      onOutput: (chunk, stream) => {
        out.push(chunk);
        opts.onOutput?.(chunk, stream);
      },
    });
    if (r.aborted) await this.run(["exec", this.name, "pkill", "-KILL", "-f", id]);
    const timedOut = r.code === 137 && !r.aborted;
    return { exitCode: r.code, output: out.toString(), truncated: out.truncated, timedOut, aborted: !!r.aborted };
  }

  private emit(info: ProcessInfo) {
    for (const l of this.listeners) l({ ...info });
  }

  async startProcess(name: string, command: string, opts: { port?: number } = {}): Promise<ProcessInfo> {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new SandboxError("Invalid process name");
    await this.stopProcess(name);
    const log = `/tmp/harness-${name}.log`;
    const pidFile = `/tmp/harness-${name}.pid`;
    await this.must([
      "exec", "-w", WORKSPACE, this.name, "bash", "-c",
      `nohup setsid bash -c ${shellQuote(command)} > ${log} 2>&1 & echo $! > ${pidFile}`,
    ]);
    const info: ProcessInfo & { stopping?: boolean } = { name, state: "running", command, port: opts.port ?? this.appPort };
    this.procs.set(name, info);
    this.emit(info);
    this.poller ??= setInterval(() => void this.poll(), 1000);
    this.poller.unref?.();
    return { ...info };
  }

  /** Check each running process; report crashes. */
  async poll() {
    for (const [name, p] of this.procs) {
      if (p.state !== "running") continue;
      const r = await this.run(["exec", this.name, "sh", "-c", `kill -0 $(cat /tmp/harness-${name}.pid) 2>/dev/null`]);
      if (r.code !== 0) {
        p.state = p.stopping ? "stopped" : "crashed";
        this.emit(p);
      }
    }
  }

  async stopProcess(name: string) {
    const p = this.procs.get(name);
    if (!p || p.state !== "running") return;
    p.stopping = true;
    await this.run(["exec", this.name, "sh", "-c", `kill -KILL -$(cat /tmp/harness-${name}.pid) 2>/dev/null; kill -KILL $(cat /tmp/harness-${name}.pid) 2>/dev/null`]);
    p.state = "stopped";
    this.emit(p);
  }

  async processInfo(name: string) {
    const p = this.procs.get(name);
    return p ? { ...p } : undefined;
  }
  async processLogs(name: string, tailBytes = 8000) {
    const r = await this.run(["exec", this.name, "tail", "-c", String(tailBytes), `/tmp/harness-${name}.log`]);
    if (r.code !== 0) throw new SandboxError(`No logs for process ${name}`);
    return r.stdout;
  }
  onProcessChange(fn: (i: ProcessInfo) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async previewUrl(port: number) {
    const r = await this.must(["port", this.name, `${port}/tcp`]);
    const m = r.stdout.match(/(\d+\.\d+\.\d+\.\d+|\[::\]):(\d+)/);
    if (!m) throw new SandboxError(`No published port for ${port}`);
    return `http://127.0.0.1:${m[2]}`;
  }
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}
