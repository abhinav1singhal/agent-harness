import type { ToolItem } from "./state";

/** One line that says what a tool call did, for the collapsed card. */
export function toolSummary(t: Pick<ToolItem, "name" | "args">): string {
  const a = t.args as Record<string, unknown>;
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined);
  const one = (x: string) => x.split("\n")[0]!.slice(0, 120);
  switch (t.name) {
    case "write_file":
    case "edit_file":
    case "read_file":
    case "delete_file":
      return s("path") ?? "";
    case "list_files":
      return s("path") ?? ".";
    case "search_files":
      return s("pattern") ?? s("query") ?? "";
    case "run_command":
      return one(s("command") ?? "");
    case "start_process":
      return `${s("name") ?? ""} ${one(s("command") ?? "")}`.trim();
    case "stop_process":
    case "read_logs":
      return s("name") ?? "";
    case "finish":
      return one(s("summary") ?? "");
    case "ask_user":
      return one(s("question") ?? "");
    default:
      return "";
  }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function formatUsd(n: number): string {
  return n < 0.01 && n > 0 ? "<$0.01" : `$${n.toFixed(2)}`;
}

export const RUN_END_TEXT: Record<string, string> = {
  done: "Done",
  needs_input: "Waiting for your answer",
  budget_exceeded: "Stopped: budget used up",
  interrupted: "Stopped",
  error: "Stopped: something went wrong",
};

export type Block = { kind: "text"; text: string } | { kind: "code"; text: string; lang?: string };

/** Split model text into prose and fenced code blocks. An unfinished fence (still streaming) counts as code. */
export function splitBlocks(text: string): Block[] {
  const out: Block[] = [];
  const re = /```([\w+-]*)\n?([\s\S]*?)(```|$)/g;
  let last = 0;
  for (let m = re.exec(text); m && m[0] !== ""; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    out.push({ kind: "code", text: m[2]!.replace(/\n$/, ""), lang: m[1] || undefined });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}
