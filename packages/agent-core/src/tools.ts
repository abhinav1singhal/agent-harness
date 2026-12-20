import type { Sandbox } from "@harness/sandbox";
import { z } from "zod";
import type { ToolSpec } from "./types";

/** Everything a tool may touch. Tools never see the model key or the host filesystem. */
export interface ToolContext {
  sandbox: Sandbox;
  signal: AbortSignal;
  /** Terminal output for the Terminal tab. */
  terminal(chunk: string, stream: "stdout" | "stderr"): void;
  /** Called after a successful write, edit or delete. */
  fileChanged(path: string, kind: "write" | "edit" | "delete"): void;
  /** Called with the current state of a background process. */
  processChanged(info: { state: "starting" | "running" | "crashed" | "stopped"; port?: number; url?: string; detail?: string }): void;
  /** Optional lower time limit for this call, for example the time left in the run's wall-clock budget. */
  maxToolMs?: number;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  truncated?: boolean;
}

export interface Tool {
  spec: ToolSpec;
  /** Per-call time limit in ms (run_command lets the model lower or raise it up to its own max). */
  timeoutMs: number;
  run(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

/** The most text any tool result can send back to the model (token cost control). */
export const MAX_RESULT_CHARS = 12_000;

export function capResult(text: string, max = MAX_RESULT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const half = Math.floor(max / 2);
  return {
    text: `${text.slice(0, half)}\n... [${text.length - max} characters omitted; narrow the request] ...\n${text.slice(-half)}`,
    truncated: true,
  };
}

const fail = (output: string): ToolResult => ({ ok: false, output });
const ok = (output: string): ToolResult => ({ ok: true, output });

function describeError(e: unknown): string {
  if (e instanceof z.ZodError) return "Invalid arguments: " + e.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ");
  return e instanceof Error ? e.message : String(e);
}

function defineTool<S extends z.ZodTypeAny>(
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
  schema: S,
  timeoutMs: number,
  fn: (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>,
): Tool {
  return {
    spec: { name, description, inputSchema },
    timeoutMs,
    async run(args, ctx) {
      try {
        const parsed = schema.parse(args);
        const limit = Math.max(1, Math.min(ctx.maxToolMs ?? Infinity, timeoutMs));
        const res = await withTimeout(fn(parsed, ctx), limit, name);
        const capped = capResult(res.output);
        return { ...res, output: capped.text, truncated: capped.truncated || res.truncated };
      } catch (e) {
        return fail(describeError(e));
      }
    },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`${name} timed out after ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const pathArg = z.string().min(1).max(500);
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export const readFile = defineTool(
  "read_file",
  "Read a text file in the project. Use offset and limit (in lines) to read part of a large file.",
  {
    type: "object",
    properties: { path: { type: "string" }, offset: { type: "integer", description: "First line, 1-based" }, limit: { type: "integer", description: "Max lines" } },
    required: ["path"],
  },
  z.object({ path: pathArg, offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(2000).optional() }),
  10_000,
  async ({ path, offset, limit }, { sandbox }) => {
    const text = await sandbox.readFile(path);
    const lines = text.split("\n");
    if (offset === undefined && limit === undefined) {
      const numbered = lines.map((l, i) => `${i + 1}\t${l}`).join("\n");
      return ok(numbered);
    }
    const start = (offset ?? 1) - 1;
    const slice = lines.slice(start, start + (limit ?? 200));
    return ok(slice.map((l, i) => `${start + i + 1}\t${l}`).join("\n") + (start + slice.length < lines.length ? `\n[more lines follow; ${lines.length} total]` : ""));
  },
);

export const writeFile = defineTool(
  "write_file",
  "Create or overwrite a file with the full content. Prefer edit_file for small changes to existing files.",
  { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  z.object({ path: pathArg, content: z.string().max(200_000) }),
  15_000,
  async ({ path, content }, ctx) => {
    await ctx.sandbox.writeFile(path, content);
    ctx.fileChanged(path, "write");
    return ok(`Wrote ${path} (${content.length} characters).`);
  },
);

export const editFile = defineTool(
  "edit_file",
  "Replace text in an existing file. old_string must match exactly once, unless replace_all is true. Include enough surrounding text to be unique.",
  {
    type: "object",
    properties: { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } },
    required: ["path", "old_string", "new_string"],
  },
  z.object({ path: pathArg, old_string: z.string().min(1), new_string: z.string(), replace_all: z.boolean().optional() }),
  15_000,
  async ({ path, old_string, new_string, replace_all }, ctx) => {
    const text = await ctx.sandbox.readFile(path);
    const count = text.split(old_string).length - 1;
    if (count === 0) return fail(`old_string was not found in ${path}. Read the file again and copy the text exactly.`);
    if (count > 1 && !replace_all) return fail(`old_string matches ${count} places in ${path}. Add more surrounding text, or set replace_all.`);
    const next = replace_all ? text.split(old_string).join(new_string) : text.replace(old_string, () => new_string);
    await ctx.sandbox.writeFile(path, next);
    ctx.fileChanged(path, "edit");
    return ok(`Edited ${path} (${replace_all ? count : 1} replacement${count > 1 && replace_all ? "s" : ""}).`);
  },
);

export const deleteFile = defineTool(
  "delete_file",
  "Delete a file or folder in the project.",
  { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  z.object({ path: pathArg }),
  10_000,
  async ({ path }, ctx) => {
    await ctx.sandbox.deleteFile(path);
    ctx.fileChanged(path, "delete");
    return ok(`Deleted ${path}.`);
  },
);

export const listFiles = defineTool(
  "list_files",
  "List files and folders. Skips node_modules and .git.",
  { type: "object", properties: { path: { type: "string" }, recursive: { type: "boolean" } } },
  z.object({ path: pathArg.optional(), recursive: z.boolean().optional() }),
  10_000,
  async ({ path, recursive }, { sandbox }) => {
    const entries = await sandbox.list(path ?? ".", { recursive });
    if (!entries.length) return ok("(empty)");
    return ok(entries.map((e) => (e.type === "dir" ? `${e.path}/` : `${e.path} (${e.size} bytes)`)).join("\n"));
  },
);

export const searchFiles = defineTool(
  "search_files",
  "Search file contents for a text pattern (grep, regex allowed). Returns up to 50 matching lines with file and line number.",
  { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" } }, required: ["pattern"] },
  z.object({ pattern: z.string().min(1).max(300), path: pathArg.optional() }),
  20_000,
  async ({ pattern, path }, { sandbox, signal }) => {
    const r = await sandbox.exec(
      `grep -rIn --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist -m 50 -E -e ${quote(pattern)} -- ${quote(path ?? ".")} | head -n 50`,
      { timeoutMs: 15_000, signal },
    );
    return ok(r.output.trim() || "No matches.");
  },
);

export const runCommand = defineTool(
  "run_command",
  "Run a shell command in the project folder and wait for it to finish. Do not use it for servers that keep running: use start_process. Output is shown to the user in the Terminal tab.",
  {
    type: "object",
    properties: {
      command: { type: "string" },
      cwd: { type: "string", description: "Folder relative to the project root" },
      timeout_seconds: { type: "integer", description: "Default 120, max 600" },
    },
    required: ["command"],
  },
  z.object({ command: z.string().min(1).max(4000), cwd: pathArg.optional(), timeout_seconds: z.number().int().min(1).max(600).optional() }),
  610_000,
  async ({ command, cwd, timeout_seconds }, ctx) => {
    const r = await ctx.sandbox.exec(command, {
      cwd,
      timeoutMs: (timeout_seconds ?? 120) * 1000,
      signal: ctx.signal,
      onOutput: ctx.terminal,
    });
    const head = r.aborted ? "Command was stopped." : r.timedOut ? "Command timed out and was killed." : `Exit code ${r.exitCode}.`;
    return { ok: r.exitCode === 0 && !r.timedOut && !r.aborted, output: `${head}\n${r.output}`, truncated: r.truncated };
  },
);

/** Poll the app's port from inside the sandbox until it answers HTTP. */
export async function waitHttp(
  sandbox: Sandbox, port: number, timeoutMs: number, signal?: AbortSignal, processName?: string,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const probe = `node -e "fetch('http://127.0.0.1:${port}/').then(()=>process.exit(0),()=>process.exit(1))"`;
  while (Date.now() < deadline && !signal?.aborted) {
    if (processName && (await sandbox.processInfo(processName))?.state !== "running") return false;
    const r = await sandbox.exec(probe, { timeoutMs: 4000 });
    if (r.exitCode === 0) return true;
    await new Promise((res) => setTimeout(res, 500));
  }
  return false;
}

export const startProcess = defineTool(
  "start_process",
  "Start a long-running process such as the app's dev server. The server must listen on the PORT environment variable. Starting a process with the same name restarts it.",
  { type: "object", properties: { name: { type: "string" }, command: { type: "string" } }, required: ["name", "command"] },
  z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/), command: z.string().min(1).max(2000) }),
  60_000,
  async ({ name, command }, ctx) => {
    ctx.processChanged({ state: "starting" });
    const info = await ctx.sandbox.startProcess(name, command);
    const port = info.port!;
    const up = await waitHttp(ctx.sandbox, port, 30_000, ctx.signal, name);
    const now = await ctx.sandbox.processInfo(name);
    if (!up || now?.state !== "running") {
      const logs = await ctx.sandbox.processLogs(name, 3000).catch(() => "");
      ctx.processChanged({ state: "crashed", port, detail: logs.slice(-500) });
      return fail(`The process did not start serving on port ${port}.\nRecent logs:\n${logs}`);
    }
    const url = await ctx.sandbox.previewUrl(port);
    ctx.processChanged({ state: "running", port, url });
    return ok(`Started ${name}; it answers on port ${port}. The user can see it in the Preview tab.`);
  },
);

export const stopProcess = defineTool(
  "stop_process",
  "Stop a background process started with start_process.",
  { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  z.object({ name: z.string().min(1).max(40) }),
  10_000,
  async ({ name }, ctx) => {
    await ctx.sandbox.stopProcess(name);
    ctx.processChanged({ state: "stopped" });
    return ok(`Stopped ${name}.`);
  },
);

export const readLogs = defineTool(
  "read_logs",
  "Read the most recent output of a background process.",
  { type: "object", properties: { name: { type: "string" }, tail_chars: { type: "integer" } }, required: ["name"] },
  z.object({ name: z.string().min(1).max(40), tail_chars: z.number().int().min(100).max(8000).optional() }),
  10_000,
  async ({ name, tail_chars }, { sandbox }) => {
    const info = await sandbox.processInfo(name);
    const logs = await sandbox.processLogs(name, tail_chars ?? 3000);
    return ok(`State: ${info?.state ?? "unknown"}\n${logs || "(no output yet)"}`);
  },
);

/** Tools that act on the project. Control tools (finish, ask_user, update_plan, verify) are added by the loop. */
export const CORE_TOOLS: Tool[] = [
  readFile, writeFile, editFile, deleteFile, listFiles, searchFiles, runCommand, startProcess, stopProcess, readLogs,
];

export function toolByName(tools: Tool[], name: string): Tool | undefined {
  return tools.find((t) => t.spec.name === name);
}
