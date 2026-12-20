import type { Budget, EventBody, RunStatus, Usage } from "@harness/protocol";
import type { Sandbox } from "@harness/sandbox";
import { z } from "zod";
import { fingerprint, VerifyGate } from "./gate";
import { commitRun } from "./commit";
import { compactHistory } from "./history";
import { classifyCommand } from "./policy";
import { addUsage, costOf, Price, priceFor, ZERO_USAGE } from "./pricing";
import { CORE_TOOLS, Tool, ToolContext, ToolResult, toolByName } from "./tools";
import { ContentBlock, Message, ModelProvider, ProviderError, TokenUsage, ToolSpec, ToolUseBlock } from "./types";

/** Tools the loop handles itself. */
export const CONTROL_SPECS: ToolSpec[] = [
  {
    name: "finish",
    description: "End the run because the work is complete. Give a plain summary for the user: what you built, how to use it, and anything left undone.",
    inputSchema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
  },
  {
    name: "ask_user",
    description: "Stop and ask the user one precise question you cannot answer yourself. The run pauses until they reply.",
    inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
];

const VERIFY_SPEC: ToolSpec = {
  name: "verify",
  description: "Run the project's checks (types, tests, build, boot). Call this after you change code and before finish. finish is refused until verify passes after your last change.",
  inputSchema: { type: "object", properties: {} },
};

const PLAN_SPEC: ToolSpec = {
  name: "update_plan",
  description:
    "Create or update the task checklist the user sees pinned in the chat. Send the full list every time. Keep items short. Mark exactly one item in_progress while you work on it, and done when finished.",
  inputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: { text: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "done"] } },
          required: ["text", "status"],
        },
      },
    },
    required: ["items"],
  },
};

const PlanArgs = z.object({
  items: z.array(z.object({ text: z.string().trim().min(1).max(200), status: z.enum(["pending", "in_progress", "done"]) })).min(1).max(20),
});

export interface RunOptions {
  runId: string;
  provider: ModelProvider;
  model: string;
  system: string;
  /** The conversation so far, ending with the user's new message. */
  messages: Message[];
  sandbox: Sandbox;
  emit(body: EventBody): void;
  tools?: Tool[];
  maxTokensPerTurn?: number;
  /** The Stack Pack's verify command. When set, the verify gate is on (FR-6). */
  verifyCommand?: string;
  /** Limits for this run; anything left out uses DEFAULT_BUDGET. */
  budget?: Partial<Budget>;
  verifyTimeoutMs?: number;
  /** Commit the project with the run summary as the message when the run ends as done (FR-14). */
  commitOnDone?: boolean;
  /**
   * Resolves when the user answers an approval request. Without it, commands in the "ask" tier are
   * refused (headless runs have nobody to ask).
   */
  /** The user pressed Stop (FR-2). */
  signal?: AbortSignal;
  /** Messages the user sent while the run was going. Called at the start of every turn. */
  drainInbox?: () => string[];
  requestApproval?: (req: { approvalId: string; callId: string; command: string; reason: string }) => Promise<"approved" | "denied">;
  prices?: Record<string, Price>;
  /** Waits between provider retries. Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export interface RunResult {
  status: RunStatus;
  summary: string;
  usage: Usage;
}

const MAX_RETRIES = 2;

/** Defaults keep one run cheap: a Haiku run at these limits costs well under a dollar. */
export const DEFAULT_BUDGET: Budget = { maxTurns: 40, maxTokens: 600_000, maxWallMs: 15 * 60_000, maxCostUsd: 1 };

class TextBuffer {
  private buf = "";
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private flushFn: (text: string) => void) {}
  push(t: string) {
    this.buf += t;
    if (this.buf.length >= 120) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 40);
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.buf) {
      const t = this.buf;
      this.buf = "";
      this.flushFn(t);
    }
  }
}

export async function runAgent(o: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const tools = o.tools ?? CORE_TOOLS;
  const specs: ToolSpec[] = [...tools.map((t) => t.spec), ...(o.verifyCommand ? [VERIFY_SPEC] : []), PLAN_SPEC, ...CONTROL_SPECS];
  const gate = o.verifyCommand ? new VerifyGate() : undefined;
  const price = priceFor(o.model, o.prices);
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const budget: Budget = { ...DEFAULT_BUDGET, ...o.budget };
  const messages = [...o.messages];
  let total: TokenUsage = ZERO_USAGE;
  let turns = 0;
  let nudged = false;

  const usageNow = (): Usage => ({ ...total, costUsd: costOf(total, price), turns, elapsedMs: Date.now() - started });
  /** The first limit that has been reached, as a sentence for the user, or undefined. */
  const overBudget = (): string | undefined => {
    const u = usageNow();
    const tokens = u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
    const hit = (name: string, used: string, limit: string) =>
      `Run budget exceeded: ${name} ${used} of ${limit}. Raise the limit in Settings, or split the task into smaller steps.`;
    if (u.turns >= budget.maxTurns) return hit("turns", String(u.turns), String(budget.maxTurns));
    if (tokens >= budget.maxTokens) return hit("tokens", String(tokens), String(budget.maxTokens));
    if (u.costUsd >= budget.maxCostUsd) return hit("cost", `$${u.costUsd.toFixed(2)}`, `$${budget.maxCostUsd.toFixed(2)}`);
    if (wallHit || u.elapsedMs >= budget.maxWallMs) return hit("time", `${Math.round(u.elapsedMs / 1000)}s`, `${Math.round(budget.maxWallMs / 1000)}s`);
    return undefined;
  };
  const finish = (status: RunStatus, summary: string): RunResult => {
    o.emit({ type: "run_finished", runId: o.runId, status, summary });
    return { status, summary, usage: usageNow() };
  };

  o.emit({ type: "run_started", runId: o.runId, model: o.model });
  const abort = new AbortController();
  let stopped = false;
  const onStop = () => {
    stopped = true;
    abort.abort();
  };
  if (o.signal?.aborted) onStop();
  o.signal?.addEventListener("abort", onStop, { once: true });
  const stoppedResult = () => finish("interrupted", "Stopped by the user.");
  let wallHit = false;
  const wallTimer = setTimeout(() => {
    wallHit = true;
    abort.abort();
  }, budget.maxWallMs);

  try {
    for (;;) {
      if (stopped) return stoppedResult();
      const before = overBudget();
      if (before) return finish("budget_exceeded", before);

      // Messages sent mid-run join the conversation at the next turn (FR-2).
      const queued = o.drainInbox?.() ?? [];
      if (queued.length) {
        const blocks: ContentBlock[] = queued.map((text) => ({ type: "text", text }));
        const last = messages.at(-1);
        if (last?.role === "user") last.content = [...last.content, ...blocks];
        else messages.push({ role: "user", content: blocks });
      }

      // ---- one model turn, with retries for temporary provider errors ----
      let attempt = 0;
      let turn: { text: string; uses: ToolUseBlock[]; usage: TokenUsage } | undefined;
      while (!turn) {
        const buffer = new TextBuffer((text) => o.emit({ type: "text_delta", runId: o.runId, text }));
        try {
          turn = await collectTurn(o, specs, compactHistory(messages), buffer, abort.signal);
        } catch (e) {
          buffer.flush();
          if (e instanceof ProviderError && e.retryable && attempt < MAX_RETRIES) {
            attempt++;
            await sleep(500 * 2 ** attempt);
            continue;
          }
          throw e;
        }
      }
      if (stopped) return stoppedResult();
      turns++;
      total = addUsage(total, turn.usage);
      o.emit({ type: "usage", runId: o.runId, usage: usageNow(), budget });
      const afterModel = overBudget();
      if (afterModel) return finish("budget_exceeded", afterModel);

      const content: ContentBlock[] = [];
      if (turn.text) content.push({ type: "text", text: turn.text });
      content.push(...turn.uses);
      messages.push({ role: "assistant", content });

      if (turn.uses.length === 0) {
        if (!nudged) {
          nudged = true;
          messages.push({
            role: "user",
            content: [{ type: "text", text: "Continue the work with tools, or end the run: call finish with a summary, or ask_user with a question." }],
          });
          continue;
        }
        return finish("needs_input", turn.text || "The agent stopped without a final message.");
      }

      // ---- run the tools ----
      const results: ContentBlock[] = [];
      let ended: { status: RunStatus; summary: string } | undefined;
      for (const use of turn.uses) {
        if (ended || stopped) {
          results.push({ type: "tool_result", toolUseId: use.id, content: stopped ? "Skipped: the user stopped the run." : "Skipped: the run already ended.", isError: true });
          continue;
        }
        o.emit({ type: "tool_call_started", runId: o.runId, callId: use.id, name: use.name, args: use.input });
        const t0 = Date.now();
        let res: ToolResult;
        if (use.name === "finish") {
          const summary = String((use.input as { summary?: unknown }).summary ?? "").trim() || "Done.";
          const rejection = gate?.checkFinish();
          if (rejection) {
            res = { ok: false, output: rejection };
          } else {
            res = { ok: true, output: "Run finished." };
            ended = { status: "done", summary };
          }
        } else if (use.name === "update_plan") {
          const parsed = PlanArgs.safeParse(use.input);
          if (!parsed.success) {
            res = { ok: false, output: "Invalid plan: send items as a list of { text, status } with status pending, in_progress or done." };
          } else {
            const items = parsed.data.items.map((it, i) => ({ id: String(i + 1), ...it }));
            o.emit({ type: "plan_updated", runId: o.runId, items });
            const done = items.filter((i) => i.status === "done").length;
            res = { ok: true, output: `Plan updated (${done} of ${items.length} done).` };
          }
        } else if (use.name === "verify" && o.verifyCommand) {
          res = await untilStopped(runVerify(o, gate!, abort.signal), abort.signal, { ok: false, output: "The run was stopped before verify finished." });
        } else if (use.name === "ask_user") {
          const q = String((use.input as { question?: unknown }).question ?? "").trim() || "The agent needs more information.";
          res = { ok: true, output: "Question sent to the user." };
          ended = { status: "needs_input", summary: q };
        } else {
          res = await untilStopped(
            runTool(o, tools, use, abort.signal, gate, Math.max(1, budget.maxWallMs - (Date.now() - started))),
            abort.signal,
            { ok: false, output: "The run was stopped before this finished." },
          );
        }
        o.emit({
          type: "tool_call_finished", runId: o.runId, callId: use.id, ok: res.ok, output: res.output,
          durationMs: Date.now() - t0, truncated: res.truncated ?? false,
        });
        results.push({ type: "tool_result", toolUseId: use.id, content: res.output, isError: !res.ok });
      }
      messages.push({ role: "user", content: results });
      if (ended) {
        if (ended.status === "done" && o.commitOnDone) {
          try {
            const c = await commitRun(o.sandbox, ended.summary);
            if (c) o.emit({ type: "commit_created", runId: o.runId, sha: c.sha, message: c.message });
          } catch (e) {
            o.emit({ type: "error", runId: o.runId, message: `The work is done but could not be committed. ${e instanceof Error ? e.message : e}` });
          }
        }
        return finish(ended.status, ended.summary);
      }
      if (stopped) return stoppedResult();
      const afterTools = overBudget();
      if (afterTools) return finish("budget_exceeded", afterTools);
    }
  } catch (e) {
    if (stopped) return stoppedResult();
    if (wallHit) return finish("budget_exceeded", overBudget() ?? "Run budget exceeded: time.");
    const message = e instanceof Error ? e.message : String(e);
    o.emit({ type: "error", runId: o.runId, message });
    return finish("error", message);
  } finally {
    clearTimeout(wallTimer);
    o.signal?.removeEventListener("abort", onStop);
  }
}

/** How long a tool may take to wind down after Stop before the loop gives up on it. */
const STOP_GRACE_MS = 1500;

/** Wait for a promise, but once the signal aborts give it only a short grace period, then use the fallback. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal, fallback: T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      timer = setTimeout(() => resolve(fallback), STOP_GRACE_MS);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        if (timer) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        if (timer) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

async function collectTurn(
  o: RunOptions, specs: ToolSpec[], messages: Message[], buffer: TextBuffer, signal: AbortSignal,
): Promise<{ text: string; uses: ToolUseBlock[]; usage: TokenUsage }> {
  let text = "";
  const uses: ToolUseBlock[] = [];
  let usage: TokenUsage = ZERO_USAGE;
  const stream = o.provider.stream(
    { model: o.model, system: o.system, messages, tools: specs, maxTokens: o.maxTokensPerTurn ?? 4096 },
    signal,
  );
  for await (const chunk of stream) {
    if (chunk.type === "text") {
      text += chunk.text;
      buffer.push(chunk.text);
    } else if (chunk.type === "tool_use") {
      buffer.flush();
      uses.push({ type: "tool_use", id: chunk.id, name: chunk.name, input: chunk.input });
    } else {
      usage = chunk.usage;
    }
  }
  buffer.flush();
  return { text, uses, usage };
}

/** Returns a refusal result when the command may not run, or undefined when it may. */
async function checkCommandPolicy(o: RunOptions, use: ToolUseBlock, signal: AbortSignal): Promise<ToolResult | undefined> {
  const command = String((use.input as { command?: unknown }).command ?? "");
  const decision = classifyCommand(command);
  if (decision.tier === "allow") return undefined;
  if (decision.tier === "deny") return { ok: false, output: `Blocked by policy: ${decision.reason}. Choose another way to do this.` };
  if (!o.requestApproval) return { ok: false, output: `This command needs the user's approval (${decision.reason}) and none is available in this run. Choose another way.` };
  const approvalId = `ap-${use.id}`;
  o.emit({ type: "approval_requested", runId: o.runId, approvalId, callId: use.id, command, reason: decision.reason });
  // Waiting for a person is not work to wind down: Stop ends the wait at once.
  const answer = await new Promise<"approved" | "denied">((resolve) => {
    if (signal.aborted) return resolve("denied");
    signal.addEventListener("abort", () => resolve("denied"), { once: true });
    o.requestApproval!({ approvalId, callId: use.id, command, reason: decision.reason }).then(resolve, () => resolve("denied"));
  });
  o.emit({ type: "approval_resolved", runId: o.runId, approvalId, decision: answer });
  return answer === "approved" ? undefined : { ok: false, output: "The user denied this command. Do not retry it; choose another approach or ask the user." };
}

async function runVerify(o: RunOptions, gate: VerifyGate, signal: AbortSignal): Promise<ToolResult> {
  const t0 = Date.now();
  const r = await o.sandbox.exec(o.verifyCommand!, {
    timeoutMs: o.verifyTimeoutMs ?? 300_000,
    signal,
    onOutput: (data, stream) => o.emit({ type: "terminal_output", runId: o.runId, stream, data }),
  });
  const ok = r.exitCode === 0 && !r.timedOut && !r.aborted;
  const output = `${ok ? "Verify passed." : r.timedOut ? "Verify timed out." : `Verify failed (exit ${r.exitCode}).`}\n${r.output}`;
  gate.recordVerify(ok, r.output);
  o.emit({ type: "verify_result", runId: o.runId, ok, output: r.output.slice(-4000), durationMs: Date.now() - t0 });
  return { ok, output, truncated: r.truncated };
}

async function runTool(
  o: RunOptions, tools: Tool[], use: ToolUseBlock, signal: AbortSignal, gate: VerifyGate | undefined, msLeft: number,
): Promise<ToolResult> {
  const tool = toolByName(tools, use.name);
  if (tool && use.name === "run_command") {
    const blocked = await checkCommandPolicy(o, use, signal);
    if (blocked) return blocked;
  }
  if (!tool) return { ok: false, output: `Unknown tool: ${use.name}. Available: ${tools.map((t) => t.spec.name).join(", ")}, finish, ask_user.` };
  const ctx: ToolContext = {
    sandbox: o.sandbox,
    signal,
    terminal: (data, stream) => o.emit({ type: "terminal_output", runId: o.runId, callId: use.id, stream, data }),
    fileChanged: (path, kind) => {
      gate?.recordChange();
      o.emit({ type: "file_changed", runId: o.runId, path, kind });
    },
    processChanged: ({ state, ...rest }) => o.emit({ type: "process_status", status: state, ...rest }),
    maxToolMs: msLeft,
  };
  // A shell command may change files too (npm install, sed -i, generators). Compare before and after.
  const before = gate && use.name === "run_command" ? await fingerprint(o.sandbox) : undefined;
  const res = await tool.run(use.input, ctx);
  if (gate && before !== undefined && (await fingerprint(o.sandbox)) !== before) gate.recordChange();
  return res;
}
