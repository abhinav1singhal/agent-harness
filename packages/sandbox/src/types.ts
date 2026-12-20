/** The only way the agent reaches code and files. Implementations: local (dev, tests) and Docker (ADR 0004). */

export interface ExecOptions {
  timeoutMs?: number;
  /** Raw output chunks as they arrive, for the Terminal tab. */
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  signal?: AbortSignal;
  /** Directory relative to the workspace root. */
  cwd?: string;
}

export interface ExecResult {
  exitCode: number | null;
  /** Combined stdout and stderr, capped (head and tail kept). */
  output: string;
  truncated: boolean;
  timedOut: boolean;
  aborted: boolean;
}

export interface FileEntry {
  path: string;
  type: "file" | "dir";
  size: number;
}

export type ProcessState = "starting" | "running" | "crashed" | "stopped";

export interface ProcessInfo {
  name: string;
  state: ProcessState;
  command: string;
  port?: number;
  exitCode?: number | null;
}

export interface Sandbox {
  readonly kind: string;
  /** Make the sandbox ready. Safe to call repeatedly. */
  start(): Promise<void>;
  /** Stop it but keep the workspace files. */
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;

  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  list(dir?: string, opts?: { recursive?: boolean }): Promise<FileEntry[]>;

  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;

  startProcess(name: string, command: string, opts?: { port?: number }): Promise<ProcessInfo>;
  stopProcess(name: string): Promise<void>;
  processInfo(name: string): Promise<ProcessInfo | undefined>;
  processLogs(name: string, tailBytes?: number): Promise<string>;
  /** Called when a process changes state (started, crashed, stopped). */
  onProcessChange(fn: (info: ProcessInfo) => void): () => void;
  /** A URL on the user's machine where the app on this port can be opened. */
  previewUrl(port: number): Promise<string>;
}

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxError";
  }
}
