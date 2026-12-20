/** Provider-neutral message types. agent-core only ever sees these (FR-17). */

export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };
export type ToolResultBlock = { type: "tool_result"; toolUseId: string; content: string; isError?: boolean };
export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  role: "user" | "assistant";
  content: ContentBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  inputSchema: Record<string, unknown>;
}

export interface ModelRequest {
  model: string;
  /** Stable text first: base prompt, then the Stack Pack fragment. Kept identical across turns so it can be cached. */
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "other";

export type ModelChunk =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "done"; stopReason: StopReason; usage: TokenUsage };

export interface ModelProvider {
  readonly id: string;
  /** Stream one model turn. Must stop promptly when the signal aborts. */
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelChunk>;
}

export class ProviderError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
    this.name = "ProviderError";
  }
}
