import { ModelChunk, ModelProvider, ModelRequest, ProviderError, StopReason, TokenUsage } from "./types";

export interface AnthropicOptions {
  apiKey: string;
  baseUrl?: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

const CACHE = { type: "ephemeral" } as const;

/** Convert provider-neutral messages to the Messages API wire format, with cache breakpoints. */
export function toWire(req: ModelRequest) {
  const messages = req.messages.map((m) => ({
    role: m.role,
    content: m.content.map((b) =>
      b.type === "tool_result"
        ? { type: "tool_result", tool_use_id: b.toolUseId, content: b.content, is_error: b.isError ?? false }
        : { ...b }, // a copy: the breakpoint below must not leak into the caller's history
    ),
  }));
  // Cache the conversation so far: breakpoint on the last block of the last message.
  const last = messages.at(-1);
  const lastBlock = last?.content.at(-1) as Record<string, unknown> | undefined;
  if (lastBlock) lastBlock.cache_control = CACHE;

  const tools = req.tools.map((t, i) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    ...(i === req.tools.length - 1 ? { cache_control: CACHE } : {}),
  }));

  return {
    model: req.model,
    max_tokens: req.maxTokens,
    stream: true,
    system: [{ type: "text", text: req.system, cache_control: CACHE }],
    tools,
    messages,
  };
}

/** Parse a server-sent-events byte stream into JSON event objects. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, any>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
        const data = raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data && data !== "[DONE]") yield JSON.parse(data);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function stopReason(r: string | null | undefined): StopReason {
  if (r === "end_turn" || r === "tool_use" || r === "max_tokens") return r;
  return "other";
}

export class AnthropicProvider implements ModelProvider {
  readonly id = "anthropic";
  private fetchFn: typeof fetch;
  constructor(private opts: AnthropicOptions) {
    this.fetchFn = opts.fetch ?? fetch;
  }

  async *stream(req: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelChunk> {
    const res = await this.fetchFn(`${this.opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.opts.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(toWire(req)),
      signal,
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      const retryable = res.status === 429 || res.status >= 500 || res.status === 529;
      throw new ProviderError(`Model API error ${res.status}: ${text.slice(0, 500)}`, retryable);
    }

    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    let stop: StopReason = "other";
    // Open content blocks by index.
    const blocks = new Map<number, { kind: "text" } | { kind: "tool"; id: string; name: string; json: string }>();

    for await (const ev of sseEvents(res.body)) {
      switch (ev.type) {
        case "message_start": {
          const u = ev.message?.usage ?? {};
          usage.inputTokens = u.input_tokens ?? 0;
          usage.cacheReadTokens = u.cache_read_input_tokens ?? 0;
          usage.cacheWriteTokens = u.cache_creation_input_tokens ?? 0;
          usage.outputTokens = u.output_tokens ?? 0;
          break;
        }
        case "content_block_start": {
          const cb = ev.content_block;
          if (cb.type === "tool_use") blocks.set(ev.index, { kind: "tool", id: cb.id, name: cb.name, json: "" });
          else blocks.set(ev.index, { kind: "text" });
          break;
        }
        case "content_block_delta": {
          const b = blocks.get(ev.index);
          if (ev.delta.type === "text_delta") yield { type: "text", text: ev.delta.text };
          else if (ev.delta.type === "input_json_delta" && b?.kind === "tool") b.json += ev.delta.partial_json;
          break;
        }
        case "content_block_stop": {
          const b = blocks.get(ev.index);
          if (b?.kind === "tool") {
            let input: Record<string, unknown> = {};
            try {
              input = b.json ? JSON.parse(b.json) : {};
            } catch {
              throw new ProviderError(`Model sent invalid JSON arguments for tool ${b.name}`);
            }
            yield { type: "tool_use", id: b.id, name: b.name, input };
          }
          blocks.delete(ev.index);
          break;
        }
        case "message_delta": {
          stop = stopReason(ev.delta?.stop_reason);
          if (ev.usage?.output_tokens != null) usage.outputTokens = ev.usage.output_tokens;
          break;
        }
        case "error":
          throw new ProviderError(`Model stream error: ${ev.error?.message ?? "unknown"}`, ev.error?.type === "overloaded_error");
        default:
          break;
      }
    }
    yield { type: "done", stopReason: stop, usage };
  }
}
