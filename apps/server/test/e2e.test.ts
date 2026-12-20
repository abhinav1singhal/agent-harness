import { call, end, ScriptedProvider, say } from "@harness/agent-core";
import type { HarnessEvent } from "@harness/protocol";
import { strFromU8, unzipSync } from "fflate";
import { request } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boot, type Running } from "../src/bootstrap";

/**
 * The whole product with a scripted model instead of a real one: create a project (real template,
 * real npm install, real checks), ask for a feature, watch the agent build, verify, commit and run it,
 * and read the result back through the same routes the browser uses. Needs network for npm.
 */

// Built at run time: a distinctive fake key that is not a literal in the repository.
const SECRET = ["fake", "model", "key", "for", "e2e", "0000"].join("-");
const NETWORK_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "npm_config_https_proxy", "npm_config_proxy", "npm_config_noproxy"];

const MIGRATION = `CREATE TABLE notes (
  id         INTEGER PRIMARY KEY,
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
`;
const TEST = `import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db";
import { buildApp } from "../src/server";

describe("notes", () => {
  it("lists notes, empty at first", async () => {
    const db = openDb(":memory:");
    migrate(db, join(__dirname, "..", "migrations"));
    const res = await (await buildApp(db)).inject({ method: "GET", url: "/api/notes" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });
});
`;
const ROUTE = `  app.get("/api/notes", async () => db.prepare("SELECT id, body, created_at FROM notes ORDER BY id").all());

  // Example routes.`;

let dir: string;
let webDir: string;
let r: Running;
let base: string;
const tuse = end("tool_use");

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "e2e-"));
  webDir = join(dir, "web");
  mkdirSync(webDir);
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Harness</title>");
  const env = { ...Object.fromEntries(NETWORK_VARS.filter((k) => process.env[k]).map((k) => [k, process.env[k]!])), ANTHROPIC_API_KEY: "" };
  r = await boot({
    dataDir: join(dir, "data"),
    port: 0,
    sandbox: "local",
    webDir,
    env,
    makeProvider: () =>
      new ScriptedProvider([
        [say("I'll add a notes list."), call("a", "write_file", { path: "migrations/0002_notes.sql", content: MIGRATION }), call("b", "write_file", { path: "test/notes.test.ts", content: TEST }), call("c", "edit_file", { path: "src/server.ts", old_string: "  // Example routes.", new_string: ROUTE }), tuse],
        [call("e", "run_command", { command: "env" }), tuse],
        [call("v", "verify", {}), tuse],
        [call("s", "start_process", { name: "web", command: "npm start" }), tuse],
        [call("f", "finish", { summary: "Added a notes list (GET /api/notes) with a migration and a test." }), tuse],
      ]),
  });
  base = `http://127.0.0.1:${r.port}`;
}, 60_000);

afterAll(async () => {
  await r?.close();
  rmSync(dir, { recursive: true, force: true });
});

const j = async (path: string, init?: RequestInit) => fetch(base + path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
const until = async (cond: () => boolean | Promise<boolean>, ms: number, what: string) => {
  const t = Date.now();
  while (!(await cond())) {
    if (Date.now() - t > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((res) => setTimeout(res, 200));
  }
};

describe("end to end", () => {
  it("refuses to run without an API key, and says so in the chat", async () => {
    expect((await (await j("/api/settings")).json()).apiKeySet).toBe(false);
    const created = await (await j("/api/projects", { method: "POST", body: JSON.stringify({ name: "No key" }) })).json();
    await until(async () => (await (await j("/api/projects")).json()).find((p: any) => p.id === created.id)?.status === "ready", 240_000, "setup of the first project");
    const events = await collect(created.id, (e) => e.type === "error", "Add your", async (send) => send({ type: "send_message", text: "hi" }));
    expect(events.find((e) => e.type === "error")).toMatchObject({ message: expect.stringContaining("API key") });
  }, 300_000);

  it("builds a feature with the real template, checks, commit, running app, export and trace", async () => {
    const saved = await j("/api/settings", { method: "PATCH", body: JSON.stringify({ apiKey: SECRET }) });
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain(SECRET);

    const created = await (await j("/api/projects", { method: "POST", body: JSON.stringify({ name: "Notes app" }) })).json();
    const id = created.id as string;
    expect(created.status).toBe("creating");
    await until(async () => (await (await j("/api/projects")).json()).find((p: any) => p.id === id)?.status === "ready", 240_000, "project setup");

    const events = await collect(id, (e) => e.type === "run_finished", undefined, async (send) => send({ type: "send_message", text: "Add a notes list" }), 240_000);
    const types = events.map((e) => e.type);

    // The run did what the script said, in order, and ended done.
    expect(events.find((e) => e.type === "run_finished")).toMatchObject({ status: "done", summary: expect.stringContaining("notes list") });
    expect(events.filter((e) => e.type === "file_changed").map((e: any) => e.path).sort()).toEqual(["migrations/0002_notes.sql", "src/server.ts", "test/notes.test.ts"]);
    const verify = events.find((e) => e.type === "verify_result") as any;
    expect(verify.ok).toBe(true);
    expect(verify.output).toContain("All checks passed.");
    expect(verify.output).toContain("notes"); // the new test ran
    expect(types).toContain("commit_created");

    // The model's key never reached the project's environment.
    const env = events.find((e) => e.type === "tool_call_finished" && (e as any).callId === "e") as any;
    expect(env.output).toContain("PATH=");
    expect(env.output).not.toContain(SECRET);
    expect(env.output).not.toContain("ANTHROPIC");

    // The app is really running and has the new endpoint, with the migration applied.
    const status = events.filter((e) => e.type === "process_status").at(-1) as any;
    expect(status).toMatchObject({ status: "running" });
    await until(async () => (await fetch(`${status.url}/api/notes`).catch(() => undefined))?.ok === true, 30_000, "the app to answer");
    expect(await (await fetch(`${status.url}/api/notes`)).json()).toEqual([]);

    // Git has the scaffold commit and the agent's commit.
    const sb = await (r.harness as any).deps.sandboxes.get(id);
    const log = (await sb.exec("git log --format=%s")).output.trim().split("\n");
    expect(log).toHaveLength(2);
    expect(log[0]).toContain("Added a notes list");

    // Read the result back the way the browser does.
    const tree = (await (await j(`/api/projects/${id}/tree`)).json()) as { path: string }[];
    expect(tree.map((t) => t.path)).toContain("migrations/0002_notes.sql");
    const zip = unzipSync(new Uint8Array(await (await j(`/api/projects/${id}/export.zip`)).arrayBuffer()));
    expect(strFromU8(zip["migrations/0002_notes.sql"]!)).toBe(MIGRATION);
    expect(Object.keys(zip).some((p) => p.startsWith("node_modules"))).toBe(false);
    const trace = (await (await j(`/api/projects/${id}/trace.jsonl`)).text()).trim().split("\n");
    expect(trace.length).toBe(await storeCount(id));

    // Spend is tracked and under the ceiling.
    const s = await (await j("/api/settings")).json();
    expect(s.spend.blocked).toBe(false);
    expect(s.apiKeyHint).toBe("…0000");
  }, 600_000);

  it("serves the browser app, falls back to index.html, and refuses other hosts and paths outside it", async () => {
    expect(await (await j("/")).text()).toContain("<title>Harness</title>");
    expect(await (await j("/p/anything")).text()).toContain("<title>Harness</title>");
    expect((await j("/api/nope")).status).toBe(404);
    const traversal = await fetch(`${base}/..%2f..%2f..%2fetc/passwd`);
    expect(await traversal.text()).not.toContain("root:");
    const evil = await new Promise<number>((ok, fail) =>
      request({ host: "127.0.0.1", port: r.port, path: "/api/settings", headers: { host: "evil.example" } }, (res) => (res.resume(), ok(res.statusCode ?? 0))).on("error", fail).end(),
    );
    expect(evil).toBe(403);
  });
});

const storeCount = async (id: string) => r.store.eventsAfter(id).length;

/** Open a socket as the browser would, run `act`, and return every event until `until` is true. */
function collect(
  projectId: string,
  until: (e: HarnessEvent) => boolean,
  _label: string | undefined,
  act: (send: (m: object) => void) => void | Promise<void>,
  timeoutMs = 20_000,
): Promise<HarnessEvent[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${r.port}/ws/projects/${projectId}`, { headers: { origin: base } });
    const seen: HarnessEvent[] = [];
    const timer = setTimeout(() => (ws.terminate(), reject(new Error(`Timed out. Saw: ${seen.map((e) => e.type).join(", ")}`))), timeoutMs);
    let acted = false;
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", lastSeq: 0 })));
    ws.on("message", async (raw: Buffer) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "event") {
        seen.push(m.event);
        if (acted && until(m.event)) (clearTimeout(timer), ws.close(), resolve(seen.filter((e) => acted)));
      } else if (m.type === "ready" && !acted) {
        acted = true;
        seen.length = 0; // only what happens after we act
        await act((msg) => ws.send(JSON.stringify(msg)));
      } else if (m.type === "rejected") reject(new Error(m.reason));
    });
    ws.on("error", reject);
  });
}
