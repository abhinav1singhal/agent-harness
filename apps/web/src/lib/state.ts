import type { Budget, HarnessEvent, PlanItem, Usage } from "@harness/protocol";

/** What the screen shows, built only from events. The same events always give the same screen (FR-13). */

export type ToolItem = {
  kind: "tool";
  seq: number;
  callId: string;
  name: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "failed";
  output?: string;
  truncated?: boolean;
  durationMs?: number;
};
export type ChatItem =
  | { kind: "user"; seq: number; text: string }
  | { kind: "assistant"; seq: number; runId: string; text: string }
  | ToolItem
  | { kind: "verify"; seq: number; ok: boolean; output: string }
  | { kind: "approval"; seq: number; approvalId: string; command: string; reason: string; decision?: "approved" | "denied" }
  | { kind: "commit"; seq: number; sha: string; message: string }
  | { kind: "run_end"; seq: number; status: string; summary: string }
  | { kind: "error"; seq: number; message: string };

export interface TerminalChunk {
  seq: number;
  stream: "stdout" | "stderr";
  data: string;
  callId?: string;
}

export interface ProcessView {
  status: "starting" | "running" | "crashed" | "stopped";
  port?: number;
  url?: string;
  detail?: string;
}

export interface ViewState {
  lastSeq: number;
  /** True when an event arrived out of order; the connection should resync. */
  gap: boolean;
  running: boolean;
  items: ChatItem[];
  plan: PlanItem[];
  terminal: TerminalChunk[];
  /** Files changed since the last commit. */
  changed: Record<string, "write" | "edit" | "delete">;
  /** Goes up on every file change, so the Code tab and Preview know to refresh. */
  filesVersion: number;
  process?: ProcessView;
  /** Goes up whenever the app process changes, so the Preview knows to reload. */
  processVersion: number;
  usage?: { usage: Usage; budget?: Budget };
  model?: string;
}

export const TERMINAL_LIMIT = 4000;

export function initialState(): ViewState {
  return { lastSeq: 0, gap: false, running: false, items: [], plan: [], terminal: [], changed: {}, filesVersion: 0, processVersion: 0 };
}

export function reduce(state: ViewState, e: HarnessEvent): ViewState {
  if (e.seq <= state.lastSeq) return state; // already seen: replay and live can overlap
  const s: ViewState = { ...state, lastSeq: e.seq, gap: state.gap || e.seq !== state.lastSeq + 1 };
  switch (e.type) {
    case "user_message":
      return { ...s, items: [...s.items, { kind: "user", seq: e.seq, text: e.text }] };
    case "run_started":
      return { ...s, running: true, model: e.model };
    case "text_delta": {
      const last = s.items.at(-1);
      if (last?.kind === "assistant" && last.runId === e.runId) {
        return { ...s, items: [...s.items.slice(0, -1), { ...last, text: last.text + e.text }] };
      }
      return { ...s, items: [...s.items, { kind: "assistant", seq: e.seq, runId: e.runId, text: e.text }] };
    }
    case "tool_call_started":
      return { ...s, items: [...s.items, { kind: "tool", seq: e.seq, callId: e.callId, name: e.name, args: e.args, status: "running" }] };
    case "tool_call_finished":
      return {
        ...s,
        items: s.items.map((it) =>
          it.kind === "tool" && it.callId === e.callId
            ? { ...it, status: e.ok ? "ok" : "failed", output: e.output, truncated: e.truncated, durationMs: e.durationMs }
            : it,
        ),
      };
    case "plan_updated":
      return { ...s, plan: e.items };
    case "file_changed":
      return { ...s, changed: { ...s.changed, [e.path]: e.kind }, filesVersion: s.filesVersion + 1 };
    case "terminal_output": {
      const terminal = [...s.terminal, { seq: e.seq, stream: e.stream, data: e.data, callId: e.callId }];
      return { ...s, terminal: terminal.length > TERMINAL_LIMIT ? terminal.slice(-TERMINAL_LIMIT) : terminal };
    }
    case "process_status":
      return { ...s, process: { status: e.status, port: e.port, url: e.url, detail: e.detail }, processVersion: s.processVersion + 1 };
    case "verify_result":
      return { ...s, items: [...s.items, { kind: "verify", seq: e.seq, ok: e.ok, output: e.output }] };
    case "approval_requested":
      return { ...s, items: [...s.items, { kind: "approval", seq: e.seq, approvalId: e.approvalId, command: e.command, reason: e.reason }] };
    case "approval_resolved":
      return { ...s, items: s.items.map((it) => (it.kind === "approval" && it.approvalId === e.approvalId ? { ...it, decision: e.decision } : it)) };
    case "usage":
      return { ...s, usage: { usage: e.usage, budget: e.budget ?? s.usage?.budget } };
    case "commit_created":
      return { ...s, changed: {}, filesVersion: s.filesVersion + 1, items: [...s.items, { kind: "commit", seq: e.seq, sha: e.sha, message: e.message }] };
    case "run_finished":
      return { ...s, running: false, items: [...s.items, { kind: "run_end", seq: e.seq, status: e.status, summary: e.summary }] };
    case "error":
      return { ...s, items: [...s.items, { kind: "error", seq: e.seq, message: e.message }] };
  }
}

export function reduceAll(events: HarnessEvent[], from: ViewState = initialState()): ViewState {
  return events.reduce(reduce, from);
}
