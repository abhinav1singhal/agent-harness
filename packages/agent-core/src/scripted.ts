import type { ModelChunk, ModelProvider, ModelRequest, TokenUsage } from "./types";

export type ScriptedTurn = ModelChunk[] | ((req: ModelRequest, turn: number) => ModelChunk[]);

const SMALL: TokenUsage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** A model that replays a fixed script. Used by tests, evals and headless runs without an API key. */
export class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  readonly requests: ModelRequest[] = [];
  private turn = 0;
  constructor(private turns: ScriptedTurn[], private delayMs = 0) {}

  async *stream(req: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelChunk> {
    this.requests.push(req);
    const script = this.turns[Math.min(this.turn, this.turns.length - 1)];
    const chunks = typeof script === "function" ? script(req, this.turn) : script ?? [];
    this.turn++;
    for (const c of chunks) {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      yield c;
    }
  }
}

/** Helpers to build scripts. */
export const say = (text: string): ModelChunk => ({ type: "text", text });
export const call = (id: string, name: string, input: Record<string, unknown>): ModelChunk => ({
  type: "tool_use", id, name, input,
});
export const end = (stopReason: "end_turn" | "tool_use" = "end_turn", usage: TokenUsage = SMALL): ModelChunk => ({
  type: "done", stopReason, usage,
});
