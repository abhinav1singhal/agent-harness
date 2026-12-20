import { HarnessEvent, parseEvent, type EventBody, type RunStatus, type Usage } from "@harness/protocol";
import type { Sandbox } from "@harness/sandbox";
import type { Budget } from "@harness/protocol";
import { rebuildMessages } from "./history";
import { runAgent } from "./loop";
import type { Price } from "./pricing";
import { buildSystemPrompt } from "./prompt";
import type { ModelProvider } from "./types";

export interface HeadlessOptions {
  /** What the user asks for. */
  prompt: string;
  provider: ModelProvider;
  model: string;
  sandbox: Sandbox;
  /** Stack Pack details the agent needs. Structural, so agent-core does not depend on the packs package. */
  pack?: { promptFragment: string; verifyCommand: string };
  budget?: Partial<Budget>;
  prices?: Record<string, Price>;
  commitOnDone?: boolean;
  /** What to do with commands that need approval. Default: refuse them, since nobody is there to ask. */
  approvals?: "deny" | "approve";
  /** Earlier events, to continue a conversation. */
  history?: HarnessEvent[];
  /** Called for every event as it happens. */
  onEvent?: (e: HarnessEvent) => void;
  signal?: AbortSignal;
}

export interface HeadlessResult {
  status: RunStatus;
  summary: string;
  usage: Usage;
  /** The full event stream, identical in shape to what the UI receives and the store persists. */
  events: HarnessEvent[];
}

/** Run the agent with no UI and no server (FR-20). Used by evals, scripts and tests. */
export async function runHeadless(o: HeadlessOptions): Promise<HeadlessResult> {
  const events: HarnessEvent[] = [...(o.history ?? [])];
  let seq = events.at(-1)?.seq ?? 0;
  const emit = (body: EventBody) => {
    const parsed = parseEvent({ seq: ++seq, ts: Date.now(), ...body });
    if (!parsed.ok) throw new Error(`Agent produced an invalid event: ${parsed.error}`);
    events.push(parsed.value);
    o.onEvent?.(parsed.value);
  };

  emit({ type: "user_message", text: o.prompt });
  const runId = `run-${Date.now().toString(36)}`;
  const result = await runAgent({
    runId,
    provider: o.provider,
    model: o.model,
    system: buildSystemPrompt(o.pack?.promptFragment ?? ""),
    messages: rebuildMessages(events),
    sandbox: o.sandbox,
    emit,
    verifyCommand: o.pack?.verifyCommand,
    budget: o.budget,
    prices: o.prices,
    commitOnDone: o.commitOnDone,
    signal: o.signal,
    requestApproval: o.approvals === "approve" ? async () => "approved" : undefined,
  });
  return { status: result.status, summary: result.summary, usage: result.usage, events };
}
