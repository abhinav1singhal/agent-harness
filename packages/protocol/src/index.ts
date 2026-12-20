import { z } from "zod";

/** How a run can end (FR-4). Every run ends in exactly one of these. */
export const RunStatus = z.enum(["done", "needs_input", "budget_exceeded", "interrupted", "error"]);
export type RunStatus = z.infer<typeof RunStatus>;

export const PlanItem = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  status: z.enum(["pending", "in_progress", "done"]),
});
export type PlanItem = z.infer<typeof PlanItem>;

export const Usage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().default(0),
  cacheWriteTokens: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative(),
  turns: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
});
export type Usage = z.infer<typeof Usage>;

/** Per-run limits (FR-16). Sent with usage events so the UI can draw the meter. */
export const Budget = z.object({
  maxTurns: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  maxWallMs: z.number().int().positive(),
  maxCostUsd: z.number().positive(),
});
export type Budget = z.infer<typeof Budget>;

/** Event bodies, without the envelope. Add new events here only. */
export const EventBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user_message"), text: z.string().min(1) }),
  z.object({ type: z.literal("run_started"), runId: z.string(), model: z.string() }),
  z.object({ type: z.literal("text_delta"), runId: z.string(), text: z.string() }),
  z.object({
    type: z.literal("tool_call_started"),
    runId: z.string(),
    callId: z.string(),
    name: z.string(),
    args: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal("tool_call_finished"),
    runId: z.string(),
    callId: z.string(),
    ok: z.boolean(),
    output: z.string(),
    durationMs: z.number().int().nonnegative(),
    truncated: z.boolean().default(false),
  }),
  z.object({ type: z.literal("plan_updated"), runId: z.string(), items: z.array(PlanItem) }),
  z.object({
    type: z.literal("file_changed"),
    runId: z.string(),
    path: z.string(),
    kind: z.enum(["write", "edit", "delete"]),
  }),
  z.object({
    type: z.literal("terminal_output"),
    runId: z.string().optional(),
    callId: z.string().optional(),
    stream: z.enum(["stdout", "stderr"]),
    data: z.string(),
  }),
  z.object({
    type: z.literal("process_status"),
    status: z.enum(["starting", "running", "crashed", "stopped"]),
    port: z.number().int().optional(),
    url: z.string().optional(),
    detail: z.string().optional(),
  }),
  z.object({
    type: z.literal("verify_result"),
    runId: z.string(),
    ok: z.boolean(),
    output: z.string(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("approval_requested"),
    runId: z.string(),
    approvalId: z.string(),
    callId: z.string(),
    command: z.string(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal("approval_resolved"),
    runId: z.string(),
    approvalId: z.string(),
    decision: z.enum(["approved", "denied"]),
  }),
  z.object({ type: z.literal("usage"), runId: z.string(), usage: Usage, budget: Budget.optional() }),
  z.object({ type: z.literal("commit_created"), runId: z.string(), sha: z.string(), message: z.string() }),
  z.object({
    type: z.literal("run_finished"),
    runId: z.string(),
    status: RunStatus,
    summary: z.string(),
  }),
  z.object({ type: z.literal("error"), runId: z.string().optional(), message: z.string() }),
]);
export type EventBody = z.infer<typeof EventBody>;
export type EventType = EventBody["type"];

/** Every persisted event: a body plus a per-project sequence number and a timestamp. */
export const Envelope = z.object({
  seq: z.number().int().positive(),
  ts: z.number().int().nonnegative(),
});
export const HarnessEvent = z.intersection(Envelope, EventBody);
export type HarnessEvent = z.infer<typeof HarnessEvent>;

/** Client to server. */
export const ClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), lastSeq: z.number().int().nonnegative() }),
  z.object({ type: z.literal("send_message"), text: z.string().trim().min(1).max(20_000) }),
  z.object({ type: z.literal("stop") }),
  z.object({ type: z.literal("approve"), approvalId: z.string().min(1) }),
  z.object({ type: z.literal("deny"), approvalId: z.string().min(1) }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Server to client. */
export const ServerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("event"), event: HarnessEvent }),
  /** Sent once replay is complete; live events follow. */
  z.object({ type: z.literal("ready"), lastSeq: z.number().int().nonnegative(), running: z.boolean() }),
  z.object({ type: z.literal("rejected"), reason: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function parseWith<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown): ParseResult<T> {
  const r = schema.safeParse(raw);
  return r.success
    ? { ok: true, value: r.data }
    : { ok: false, error: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ") };
}

/** Parse a raw JSON string from the wire. Never throws. */
export function parseClientMessage(raw: string): ParseResult<ClientMessage> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "not valid JSON" };
  }
  return parseWith(ClientMessage, json);
}

export function parseServerMessage(raw: string): ParseResult<ServerMessage> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "not valid JSON" };
  }
  return parseWith(ServerMessage, json);
}

export function parseEvent(raw: unknown): ParseResult<HarnessEvent> {
  return parseWith(HarnessEvent, raw);
}

/** The current plan checklist for a project: the items of the latest plan_updated event. */
export function latestPlan(events: HarnessEvent[]): PlanItem[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "plan_updated") return e.items;
  }
  return [];
}

/** One JSON event per line. The trace format for export and for evals (FR-19). */
export function eventsToJsonl(events: HarnessEvent[]): string {
  return events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : "");
}

/** Read a trace back. Every line is checked against the schema; the first bad line is reported by number. */
export function eventsFromJsonl(text: string): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new Error(`Trace line ${i + 1} is not valid JSON`);
    }
    const r = parseEvent(json);
    if (!r.ok) throw new Error(`Trace line ${i + 1} is not a valid event: ${r.error}`);
    out.push(r.value);
  });
  return out;
}
