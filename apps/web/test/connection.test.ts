import { call, end, ScriptedProvider, say } from "@harness/agent-core";
import { LocalSandbox, SandboxManager } from "@harness/sandbox";
import { Store } from "@harness/store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer, Harness, listen } from "../../server/src/index";
import { Connection, type ConnectionStatus, type WebSocketLike } from "../src/lib/connection";
import { initialState, reduce, type ViewState } from "../src/lib/state";

let dir: string;
let store: Store;
let sandboxes: SandboxManager;
let app: Awaited<ReturnType<typeof buildServer>>;
let port: number;
let harness: Harness;
const tuse = end("tool_use");

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "conn-"));
  store = new Store(":memory:");
  store.createProject("p1", "One");
  sandboxes = new SandboxManager((id) => new LocalSandbox(join(dir, id)), 60_000);
  harness = new Harness({
    store,
    sandboxes,
    getRunConfig: () => ({
      model: "m",
      spend: { blocked: false, remainingUsd: 5 },
      provider: new ScriptedProvider([
        [say("Working."), call("1", "write_file", { path: "a.txt", content: "x" }), tuse],
        [call("v", "verify", {}), tuse],
        [call("2", "finish", { summary: "ok" }), tuse],
      ]),
    }),
    pack: { id: "t", name: "t", description: "", templateDir: dir, installCommand: "true", verifyCommand: "true", startCommand: "true", promptFragment: "" },
  });
  app = await buildServer({ store, handler: harness });
  port = await listen(app, 0);
});
afterEach(async () => {
  await harness.stopAll();
  await app.close();
  await sandboxes.stopAll();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

function client(opts: { state: { v: ViewState } }) {
  const statuses: ConnectionStatus[] = [];
  const conn = new Connection({
    url: `ws://127.0.0.1:${port}/ws/projects/p1`,
    getLastSeq: () => opts.state.v.lastSeq,
    onEvent: (e) => (opts.state.v = reduce(opts.state.v, e)),
    onStatus: (s) => statuses.push(s),
    createSocket: (u) => new WebSocket(u, { headers: { origin: `http://127.0.0.1:${port}` } }) as unknown as WebSocketLike,
    minDelayMs: 20,
    maxDelayMs: 50,
  });
  return { conn, statuses };
}

describe("browser connection", () => {
  it("shows a whole run live, then a reload with a new client rebuilds the identical screen", async () => {
    const live = { v: initialState() };
    const a = client({ state: live });
    a.conn.start();
    await waitFor(() => live.v.lastSeq >= 0 && a.statuses.includes("live"));
    expect(a.conn.send({ type: "send_message", text: "make a.txt" })).toBe(true);
    await waitFor(() => live.v.items.some((i) => i.kind === "run_end"));
    const kinds = live.v.items.map((i) => i.kind);
    expect(kinds[0]).toBe("user");
    expect(kinds.at(-1)).toBe("run_end");
    expect(kinds).toEqual(expect.arrayContaining(["assistant", "tool", "verify", "commit"]));
    expect(live.v.items.some((i) => i.kind === "tool" && i.status === "ok")).toBe(true);
    a.conn.stop();

    const reloaded = { v: initialState() };
    const b = client({ state: reloaded });
    b.conn.start();
    await waitFor(() => b.statuses.includes("live"));
    expect(reloaded.v).toEqual(live.v);
    b.conn.stop();
  });

  it("reconnects after the server drops it and resumes from its last sequence number without gaps or repeats", async () => {
    const st = { v: initialState() };
    const c = client({ state: st });
    c.conn.start();
    await waitFor(() => c.statuses.includes("live"));
    store.append("p1", { type: "user_message", text: "one" });
    await waitFor(() => st.v.lastSeq === 1);

    // Cut every socket from the server side, then add events while the client is offline.
    for (const s of (app as any).websocketServer.clients) s.terminate();
    await waitFor(() => c.statuses.at(-1) === "offline" || c.statuses.at(-1) === "connecting");
    store.append("p1", { type: "user_message", text: "two" });
    store.append("p1", { type: "user_message", text: "three" });
    await waitFor(() => st.v.lastSeq === 3 && c.statuses.at(-1) === "live");
    expect(st.v.items.map((i) => (i.kind === "user" ? i.text : "?"))).toEqual(["one", "two", "three"]);
    expect(st.v.gap).toBe(false);
    expect(c.statuses).toContain("offline");
    c.conn.stop();
  });

  it("cannot send while offline", () => {
    const st = { v: initialState() };
    const c = client({ state: st });
    expect(c.conn.send({ type: "stop" })).toBe(false);
  });
});
