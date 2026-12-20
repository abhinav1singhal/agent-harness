import { type ServerMessage, parseServerMessage } from "@harness/protocol";
import { Store } from "@harness/store";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { buildServer, listen } from "../src/app";
import { hostAllowed, originAllowed } from "../src/guard";
import type { CommandHandler } from "../src/handler";

let store: Store;
let app: FastifyInstance;
let port: number;
let handler: CommandHandler & { calls: unknown[][] };

beforeEach(async () => {
  store = new Store(":memory:");
  store.createProject("p1", "One");
  handler = {
    calls: [],
    sendMessage: vi.fn(async (...a) => (handler.calls.push(["send", ...a]), { ok: true as const })),
    stop: vi.fn(async (...a) => (handler.calls.push(["stop", ...a]), { ok: true as const })),
    resolveApproval: vi.fn(async (...a) => (handler.calls.push(["approval", ...a]), { ok: true as const })),
    isRunning: () => false,
  };
  app = await buildServer({ store, handler });
  port = await listen(app, 0);
});
afterEach(async () => {
  await app.close();
  store.close();
});

const add = (n: number, from = 1) => {
  for (let i = 0; i < n; i++) store.append("p1", { type: "user_message", text: `m${from + i}` });
};

/** A tiny client: connect, say hello, collect messages. */
async function connect(lastSeq: number | null, opts: { origin?: string; project?: string } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/projects/${opts.project ?? "p1"}`, { headers: opts.origin ? { origin: opts.origin } : {} });
  const messages: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (d) => {
    const r = parseServerMessage(d.toString());
    if (!r.ok) throw new Error(r.error);
    messages.push(r.value);
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("error", rej);
    ws.once("unexpected-response", (_q, r) => rej(new Error(`HTTP ${r.statusCode}`)));
  });
  if (lastSeq !== null) ws.send(JSON.stringify({ type: "hello", lastSeq }));
  const until = async (pred: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error("timeout waiting; got " + JSON.stringify(messages.map((m) => m.type)));
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  const seqs = () => messages.flatMap((m) => (m.type === "event" ? [m.event.seq] : []));
  return { ws, messages, until, seqs, ready: () => messages.some((m) => m.type === "ready") };
}

describe("WebSocket with replay (ADR 0005)", () => {
  it("replays everything for a new client, then says ready, then streams live events", async () => {
    add(3);
    const c = await connect(0);
    await c.until(c.ready);
    expect(c.seqs()).toEqual([1, 2, 3]);
    expect(c.messages.at(-1)).toMatchObject({ type: "ready", lastSeq: 3, running: false });
    add(1, 4);
    await c.until(() => c.seqs().length === 4);
    expect(c.seqs()).toEqual([1, 2, 3, 4]);
    c.ws.close();
  });

  it("a reconnecting client gets exactly the events it missed, in order", async () => {
    add(5);
    const first = await connect(0);
    await first.until(() => first.seqs().length === 5);
    first.ws.close(); // connection drops
    add(4, 6); // events 6..9 happen while it is away
    const second = await connect(5);
    await second.until(second.ready);
    expect(second.seqs()).toEqual([6, 7, 8, 9]);
    second.ws.close();
  });

  it("asking from the latest sequence number returns nothing but ready", async () => {
    add(2);
    const c = await connect(2);
    await c.until(c.ready);
    expect(c.seqs()).toEqual([]);
    c.ws.close();
  });

  it("loses nothing and repeats nothing when events arrive during replay", async () => {
    add(1200); // more than one replay batch
    let appended = 1200;
    const timer = setInterval(() => { store.append("p1", { type: "user_message", text: `live${++appended}` }); }, 1);
    const c = await connect(0);
    await c.until(c.ready, 8000);
    await new Promise((r) => setTimeout(r, 100));
    clearInterval(timer);
    await c.until(() => c.seqs().length === store.lastSeq("p1"), 8000);
    const seqs = c.seqs();
    expect(seqs).toEqual(Array.from({ length: store.lastSeq("p1") }, (_, i) => i + 1)); // 1..N, no gaps, no duplicates
    c.ws.close();
  });

  it("routes commands to the handler", async () => {
    const c = await connect(0);
    await c.until(c.ready);
    c.ws.send(JSON.stringify({ type: "send_message", text: "build a todo app" }));
    c.ws.send(JSON.stringify({ type: "stop" }));
    c.ws.send(JSON.stringify({ type: "approve", approvalId: "ap-1" }));
    c.ws.send(JSON.stringify({ type: "deny", approvalId: "ap-2" }));
    await vi.waitFor(() => expect(handler.calls).toHaveLength(4));
    expect(handler.calls).toEqual([
      ["send", "p1", "build a todo app"],
      ["stop", "p1"],
      ["approval", "p1", "ap-1", "approved"],
      ["approval", "p1", "ap-2", "denied"],
    ]);
    c.ws.close();
  });

  it("rejects invalid commands without closing the connection, and keeps working", async () => {
    const c = await connect(0);
    await c.until(c.ready);
    c.ws.send("not json");
    c.ws.send(JSON.stringify({ type: "send_message", text: "   " }));
    c.ws.send(JSON.stringify({ type: "format_disk" }));
    await c.until(() => c.messages.filter((m) => m.type === "rejected").length === 3);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    expect(handler.calls).toEqual([]);
    c.ws.send(JSON.stringify({ type: "stop" }));
    await vi.waitFor(() => expect(handler.calls).toHaveLength(1));
    c.ws.close();
  });

  it("shows the handler's refusal to the client", async () => {
    handler.sendMessage = async () => ({ ok: false, reason: "Monthly spend ceiling reached." });
    const c = await connect(0);
    await c.until(c.ready);
    c.ws.send(JSON.stringify({ type: "send_message", text: "go" }));
    await c.until(() => c.messages.some((m) => m.type === "rejected"));
    expect(c.messages.find((m) => m.type === "rejected")).toMatchObject({ reason: "Monthly spend ceiling reached." });
    c.ws.close();
  });

  it("refuses commands before hello, and hello twice", async () => {
    const c = await connect(null);
    c.ws.send(JSON.stringify({ type: "stop" }));
    await c.until(() => c.messages.some((m) => m.type === "rejected"));
    expect(handler.calls).toEqual([]);
    c.ws.send(JSON.stringify({ type: "hello", lastSeq: 0 }));
    await c.until(c.ready);
    c.ws.send(JSON.stringify({ type: "hello", lastSeq: 0 }));
    await c.until(() => c.messages.filter((m) => m.type === "rejected").length === 2);
    c.ws.close();
  });

  it("closes the connection for an unknown project", async () => {
    const c = await connect(0, { project: "nope" });
    const code = await new Promise<number>((res) => c.ws.once("close", (code) => res(code)));
    expect(code).toBe(4404);
  });

  it("does not send one project's events to another's socket", async () => {
    store.createProject("p2", "Two");
    const c = await connect(0);
    await c.until(c.ready);
    store.append("p2", { type: "user_message", text: "secret" });
    await new Promise((r) => setTimeout(r, 150));
    expect(c.seqs()).toEqual([]);
    c.ws.close();
  });
});

describe("local-only guard (ADR 0002)", () => {
  it("listens on the loopback interface only", () => {
    expect((app.server.address() as { address: string }).address).toBe("127.0.0.1");
  });
  it("accepts loopback hosts and origins only", () => {
    expect(hostAllowed("localhost:3000")).toBe(true);
    expect(hostAllowed("127.0.0.1:5173")).toBe(true);
    expect(hostAllowed("evil.example.com")).toBe(false);
    expect(hostAllowed(undefined)).toBe(false);
    expect(originAllowed(undefined)).toBe(true);
    expect(originAllowed("http://localhost:5173")).toBe(true);
    expect(originAllowed("http://127.0.0.1:3000")).toBe(true);
    expect(originAllowed("https://evil.example.com")).toBe(false);
    expect(originAllowed("http://localhost.evil.com")).toBe(false);
    expect(originAllowed("null")).toBe(false);
  });
  it("refuses a socket from a web page on another site", async () => {
    await expect(connect(0, { origin: "https://evil.example.com" })).rejects.toThrow(/403/);
    const ok = await connect(0, { origin: "http://localhost:5173" });
    await ok.until(ok.ready);
    ok.ws.close();
  });
  it("refuses a request with a foreign Host header (DNS rebinding)", async () => {
    const res = await app.inject({ method: "GET", url: "/anything", headers: { host: "attacker.example.com" } });
    expect(res.statusCode).toBe(403);
  });
});
