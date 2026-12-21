import { describe, expect, it } from "vitest";
import { AnthropicProvider, toWire } from "../src/anthropic";
import { costOf, priceFor } from "../src/pricing";
import { call, end, ScriptedProvider, say } from "../src/scripted";
import type { ModelChunk, ModelProvider, ModelRequest } from "../src/types";

const req: ModelRequest = {
  model: "claude-haiku-5-5",
  system: "You build small apps.",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [
    { name: "read_file", description: "Read", inputSchema: { type: "object" } },
    { name: "write_file", description: "Write", inputSchema: { type: "object" } },
  ],
  maxTokens: 1000,
};

function sseResponse(events: object[], status = 200): Response {
  const text = events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join("");
  // Split the bytes in awkward places to test buffering.
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 17) c.enqueue(bytes.slice(i, i + 17));
      c.close();
    },
  });
  return new Response(stream, { status });
}

async function collect(p: ModelProvider, r: ModelRequest): Promise<ModelChunk[]> {
  const out: ModelChunk[] = [];
  for await (const c of p.stream(r)) out.push(c);
  return out;
}

describe("Anthropic wire format", () => {
  it("never sends more than 4 cache breakpoints however long the conversation gets, and leaves the history untouched", () => {
    const history: any[] = [{ role: "user", content: [{ type: "text", text: "start" }] }];
    const count = (x: unknown) => JSON.stringify(x).split("cache_control").length - 1;
    for (let turn = 0; turn < 8; turn++) {
      const w = toWire({ model: "m", system: "s", maxTokens: 10, tools: [{ name: "a", description: "", inputSchema: {} }, { name: "b", description: "", inputSchema: {} }], messages: history } as any);
      expect(count(w)).toBeLessThanOrEqual(4);
      expect(count(history)).toBe(0);
      history.push({ role: "assistant", content: [{ type: "text", text: `a${turn}` }, { type: "tool_use", id: `t${turn}`, name: "a", input: {} }] });
      history.push({ role: "user", content: [{ type: "tool_result", toolUseId: `t${turn}`, content: "ok" }] });
    }
  });

  it("puts cache breakpoints on system, last tool and last message block", () => {
    const w = toWire(req) as any;
    expect(w.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(w.tools[0].cache_control).toBeUndefined();
    expect(w.tools[1].cache_control).toEqual({ type: "ephemeral" });
    expect(w.messages[0].content[0].cache_control).toEqual({ type: "ephemeral" });
    expect(w.stream).toBe(true);
  });

  it("converts tool results to snake_case", () => {
    const w = toWire({
      ...req,
      messages: [{ role: "user", content: [{ type: "tool_result", toolUseId: "t1", content: "ok", isError: true }] }],
    }) as any;
    expect(w.messages[0].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", is_error: true });
  });
});

describe("AnthropicProvider streaming", () => {
  it("streams text, assembles tool arguments, and reports usage", async () => {
    let sent: any;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      sent = { headers: init.headers, body: JSON.parse(init.body as string) };
      return sseResponse([
        { type: "message_start", message: { usage: { input_tokens: 50, cache_read_input_tokens: 400, cache_creation_input_tokens: 10, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu1", name: "read_file", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"pa' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'th":"a.ts"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 33 } },
        { type: "message_stop" },
      ]);
    }) as unknown as typeof fetch;

    const p = new AnthropicProvider({ apiKey: "sk-test", fetch: fakeFetch });
    const chunks = await collect(p, req);
    expect(chunks.filter((c) => c.type === "text").map((c: any) => c.text).join("")).toBe("Hello");
    expect(chunks).toContainEqual({ type: "tool_use", id: "tu1", name: "read_file", input: { path: "a.ts" } });
    expect(chunks.at(-1)).toEqual({
      type: "done",
      stopReason: "tool_use",
      usage: { inputTokens: 50, outputTokens: 33, cacheReadTokens: 400, cacheWriteTokens: 10 },
    });
    expect((sent.headers as any)["x-api-key"]).toBe("sk-test");
    expect(sent.body.model).toBe("claude-haiku-5-5");
  });

  it("marks 429 and 5xx errors retryable and 400 not", async () => {
    const mk = (status: number) =>
      new AnthropicProvider({ apiKey: "k", fetch: (async () => new Response("nope", { status })) as unknown as typeof fetch });
    await expect(collect(mk(429), req)).rejects.toMatchObject({ retryable: true });
    await expect(collect(mk(503), req)).rejects.toMatchObject({ retryable: true });
    await expect(collect(mk(400), req)).rejects.toMatchObject({ retryable: false });
  });

  it("fails clearly on invalid tool JSON", async () => {
    const f = (async () =>
      sseResponse([
        { type: "message_start", message: { usage: {} } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "x", name: "t", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{bad" } },
        { type: "content_block_stop", index: 0 },
      ])) as unknown as typeof fetch;
    await expect(collect(new AnthropicProvider({ apiKey: "k", fetch: f }), req)).rejects.toThrow(/invalid JSON/);
  });
});

describe("swapping the model (FR-17)", () => {
  // This function only knows the interface. Swapping the provider needs no change here.
  async function firstText(p: ModelProvider): Promise<string> {
    const chunks = await collect(p, req);
    return chunks.filter((c) => c.type === "text").map((c: any) => c.text).join("");
  }

  it("runs the same code against a different provider", async () => {
    const scripted = new ScriptedProvider([[say("from script"), end()]]);
    const fakeFetch = (async () =>
      sseResponse([
        { type: "message_start", message: { usage: {} } },
        { type: "content_block_start", index: 0, content_block: { type: "text" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "from api" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
      ])) as unknown as typeof fetch;
    expect(await firstText(scripted)).toBe("from script");
    expect(await firstText(new AnthropicProvider({ apiKey: "k", fetch: fakeFetch }))).toBe("from api");
  });

  it("scripted provider can emit tool calls", async () => {
    const p = new ScriptedProvider([[call("1", "x", { a: 1 }), end("tool_use")]]);
    expect((await collect(p, req))[0]).toEqual({ type: "tool_use", id: "1", name: "x", input: { a: 1 } });
  });
});

describe("pricing", () => {
  it("computes cost from usage with cache rates", () => {
    const cost = costOf(
      { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 },
      priceFor("claude-haiku-5-5"),
    );
    expect(cost).toBeCloseTo(0.1 + 0.5 + 0.01);
  });
  it("uses a deliberately high price for unknown models and honors overrides", () => {
    expect(priceFor("mystery").input).toBeGreaterThan(priceFor("claude-opus-5-5").input);
    expect(priceFor("claude-haiku-5-5", { "claude-haiku-5-5": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }).input).toBe(1);
  });
});
