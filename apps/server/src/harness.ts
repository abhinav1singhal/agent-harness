import {
  buildSystemPrompt, rebuildMessages, runAgent, type ModelProvider, type Price,
} from "@harness/agent-core";
import type { Budget } from "@harness/protocol";
import type { SandboxManager } from "@harness/sandbox";
import { WEB_SQLITE, type StackPack } from "@harness/stack-packs";
import type { Store } from "@harness/store";
import { randomUUID } from "node:crypto";
import type { CommandHandler, CommandResult } from "./handler.js";

/** Everything the orchestrator needs to know to start a run right now. Read fresh for every run. */
export interface RunConfig {
  /** Undefined when no API key is set. */
  provider?: ModelProvider;
  model: string;
  budget?: Partial<Budget>;
  prices?: Record<string, Price>;
  /** Monthly spend state (FR-18). */
  spend: { blocked: boolean; reason?: string; remainingUsd: number };
}

export interface HarnessDeps {
  store: Store;
  sandboxes: SandboxManager;
  getRunConfig: () => RunConfig;
  pack?: StackPack;
  /** A reason to refuse messages for this project right now (for example while it is being set up). */
  blocked?: (projectId: string) => string | undefined;
}

interface ActiveRun {
  runId: string;
  abort: AbortController;
  inbox: string[];
  approvals: Map<string, (d: "approved" | "denied") => void>;
  done: Promise<void>;
}

/** Turns messages into agent runs and routes Stop and approvals to the run that is going (FR-2, FR-15). */
export class Harness implements CommandHandler {
  protected active = new Map<string, ActiveRun>();
  protected pack: StackPack;

  constructor(protected deps: HarnessDeps) {
    this.pack = deps.pack ?? WEB_SQLITE;
  }

  isRunning(projectId: string): boolean {
    return this.active.has(projectId);
  }

  /** Resolves when the project has no run going. For tests and shutdown. */
  async idle(projectId: string): Promise<void> {
    await this.active.get(projectId)?.done;
  }

  async sendMessage(projectId: string, text: string): Promise<CommandResult> {
    const { store } = this.deps;
    if (!store.getProject(projectId)) return { ok: false, reason: "Unknown project." };
    const gate = this.beforeMessage(projectId);
    if (gate) return gate;

    store.append(projectId, { type: "user_message", text });
    const running = this.active.get(projectId);
    if (running) {
      running.inbox.push(text); // joins the conversation at the next turn
      return { ok: true };
    }

    const config = this.deps.getRunConfig();
    if (config.spend.blocked) {
      store.append(projectId, { type: "error", message: config.spend.reason ?? "The monthly spend ceiling has been reached. Raise it in Settings to continue." });
      return { ok: true };
    }
    if (!config.provider) {
      store.append(projectId, { type: "error", message: "No API key is set. Add your Anthropic API key in Settings to start a run." });
      return { ok: true };
    }
    this.start(projectId, config);
    return { ok: true };
  }

  /** Refuses a message before it is recorded. */
  protected beforeMessage(projectId: string): CommandResult | undefined {
    const reason = this.deps.blocked?.(projectId);
    return reason ? { ok: false, reason } : undefined;
  }

  async stop(projectId: string): Promise<CommandResult> {
    const run = this.active.get(projectId);
    if (!run) return { ok: false, reason: "Nothing is running." };
    run.abort.abort();
    return { ok: true };
  }

  async resolveApproval(projectId: string, approvalId: string, decision: "approved" | "denied"): Promise<CommandResult> {
    const resolve = this.active.get(projectId)?.approvals.get(approvalId);
    if (!resolve) return { ok: false, reason: "That approval request is no longer open." };
    resolve(decision);
    return { ok: true };
  }

  /** Stop every run and wait for them to end. Called on shutdown. */
  async stopAll(): Promise<void> {
    for (const run of this.active.values()) run.abort.abort();
    await Promise.all([...this.active.values()].map((r) => r.done));
  }

  private start(projectId: string, config: RunConfig): void {
    const { store } = this.deps;
    const run: ActiveRun = { runId: randomUUID(), abort: new AbortController(), inbox: [], approvals: new Map(), done: Promise.resolve() };
    this.active.set(projectId, run);
    run.done = (async () => {
      try {
        const sandbox = await this.deps.sandboxes.get(projectId);
        const budget: Partial<Budget> = { ...config.budget };
        // A run may never spend more than what is left of the month.
        budget.maxCostUsd = Math.max(0.0001, Math.min(budget.maxCostUsd ?? 1, config.spend.remainingUsd));
        await runAgent({
          runId: run.runId,
          provider: config.provider!,
          model: config.model,
          system: buildSystemPrompt(this.pack.promptFragment),
          messages: rebuildMessages(store.eventsAfter(projectId)),
          sandbox,
          emit: (body) => void store.append(projectId, body),
          verifyCommand: this.pack.verifyCommand,
          commitOnDone: true,
          budget,
          prices: config.prices,
          signal: run.abort.signal,
          drainInbox: () => run.inbox.splice(0),
          requestApproval: ({ approvalId }) => new Promise((resolve) => run.approvals.set(approvalId, resolve)),
        });
      } catch (e) {
        // Failures before the loop could start (for example the sandbox would not start).
        store.append(projectId, { type: "error", message: `The run could not start: ${e instanceof Error ? e.message : e}` });
      } finally {
        for (const resolve of run.approvals.values()) resolve("denied");
        this.active.delete(projectId);
      }
    })();
  }
}
