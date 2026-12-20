import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { LocalSandbox, SandboxManager } from "@harness/sandbox";
import type { StackPack } from "@harness/stack-packs";
import { Store } from "@harness/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/app";
import { Harness } from "../src/harness";
import { Projects } from "../src/projects";

let dir: string;
let store: Store;
let sandboxes: SandboxManager;
let pack: StackPack;
const H = { host: "127.0.0.1:3000" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "projects-"));
  const tpl = join(dir, "tpl");
  mkdirSync(join(tpl, "src"), { recursive: true });
  writeFileSync(join(tpl, "package.json"), '{"name":"x"}');
  writeFileSync(join(tpl, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(tpl, "README.md"), "# Hi\n");
  pack = { id: "t", name: "Test stack", description: "", templateDir: tpl, installCommand: "mkdir -p node_modules/x && echo big > node_modules/x/i.js", verifyCommand: "test -f package.json", startCommand: "true", promptFragment: "" };
  store = new Store(":memory:");
  sandboxes = new SandboxManager((id) => new LocalSandbox(join(dir, "ws", id)), 60_000);
});
afterEach(async () => {
  await sandboxes.stopAll();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const make = () => new Projects(store, sandboxes, pack);

describe("projects", () => {
  it("creates a project, sets it up with progress in the log, and makes the first commit", async () => {
    const p = make();
    const r = p.create("  My   first app ");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.project).toMatchObject({ name: "My first app", status: "creating" });
    expect(p.list()[0]!.status).toBe("creating");
    await r.ready;
    expect(p.list()[0]!.status).toBe("ready");
    const events = store.eventsAfter(r.project.id);
    expect(events.some((e) => e.type === "terminal_output" && e.data.includes("Test stack"))).toBe(true);
    expect(events.some((e) => e.type === "commit_created")).toBe(true);
    const sb = await sandboxes.get(r.project.id);
    expect((await sb.exec("git log --oneline")).output).toContain("Initial project");
  });

  it("refuses empty, long and control-character names", () => {
    const p = make();
    for (const bad of ["", "   ", "x".repeat(81), "a\u0000b", 5, undefined]) expect(p.create(bad).ok).toBe(false);
    expect(store.listProjects()).toHaveLength(0);
  });

  it("marks a project failed, with the reason in its log, when setup fails", async () => {
    pack.verifyCommand = "echo boom && exit 3";
    const p = make();
    const r = p.create("Bad");
    if (!r.ok) throw new Error();
    await r.ready;
    expect(p.list()[0]!.status).toBe("failed");
    const err = store.eventsAfter(r.project.id).find((e) => e.type === "error") as any;
    expect(err.message).toContain("verify step failed");
    expect(err.message).toContain("boom");
  });

  it("lists the file tree without node_modules, git or build output, and reads files", async () => {
    const p = make();
    const r = p.create("T");
    if (!r.ok) throw new Error();
    await r.ready;
    const paths = (await p.tree(r.project.id)).map((e) => e.path);
    expect(paths).toContain("src/a.ts");
    expect(paths.some((x) => x.includes("node_modules") || x.startsWith(".git"))).toBe(false);
    expect(await p.file(r.project.id, "src/a.ts")).toMatchObject({ content: "export const a = 1;\n", truncated: false, binary: false });
    await expect(p.file(r.project.id, "../../etc/passwd")).rejects.toThrow();
    await expect(p.file(r.project.id, "node_modules/x/i.js")).rejects.toThrow(/not shown/);
    await expect(p.file("nope", "a")).rejects.toThrow(/Unknown project/);
  });

  it("exports a zip with the source but not node_modules, and the files match", async () => {
    const p = make();
    const r = p.create("My App!");
    if (!r.ok) throw new Error();
    await r.ready;
    const z = await p.exportZip(r.project.id);
    expect(z.name).toBe("my-app.zip");
    const files = unzipSync(z.data);
    expect(Object.keys(files).sort()).toEqual(["README.md", "package.json", "src/a.ts"]);
    expect(Object.keys(files).some((f) => f.includes("node_modules"))).toBe(false);
    expect(strFromU8(files["src/a.ts"]!)).toBe("export const a = 1;\n");
  });

  it("blocks messages while a project is being set up", async () => {
    const p = make();
    const h = new Harness({ store, sandboxes, getRunConfig: () => ({ model: "m", spend: { blocked: false, remainingUsd: 1 } }), blocked: (id) => (p.isCreating(id) ? "Still setting up this project." : undefined) });
    const r = p.create("Slow");
    if (!r.ok) throw new Error();
    expect(await h.sendMessage(r.project.id, "hi")).toEqual({ ok: false, reason: "Still setting up this project." });
    await r.ready;
  });
});

describe("project routes", () => {
  it("create, list, tree, file, export and trace over HTTP", async () => {
    const p = make();
    const app = await buildServer({ store, handler: {} as any, api: { projects: p } });
    const created = await app.inject({ method: "POST", url: "/api/projects", headers: H, payload: { name: "Web" } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    for (let i = 0; i < 100 && p.isCreating(id); i++) await new Promise((r) => setTimeout(r, 50));
    expect((await app.inject({ url: "/api/projects", headers: H })).json()[0]).toMatchObject({ id, status: "ready" });
    expect((await app.inject({ url: `/api/projects/${id}/tree`, headers: H })).json().length).toBeGreaterThan(2);
    expect((await app.inject({ url: `/api/projects/${id}/file?path=README.md`, headers: H })).json().content).toBe("# Hi\n");
    expect((await app.inject({ url: `/api/projects/${id}/file`, headers: H })).statusCode).toBe(400);
    expect((await app.inject({ url: `/api/projects/${id}/file?path=nope.txt`, headers: H })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/projects/missing/tree`, headers: H })).statusCode).toBe(404);
    const zip = await app.inject({ url: `/api/projects/${id}/export.zip`, headers: H });
    expect(zip.headers["content-type"]).toBe("application/zip");
    expect(zip.headers["content-disposition"]).toContain("web.zip");
    expect(Object.keys(unzipSync(new Uint8Array(zip.rawPayload)))).toContain("README.md");
    const trace = await app.inject({ url: `/api/projects/${id}/trace.jsonl`, headers: H });
    expect(trace.body.trim().split("\n").length).toBeGreaterThan(1);
    expect((await app.inject({ method: "POST", url: "/api/projects", headers: H, payload: { name: "" } })).statusCode).toBe(400);
    await app.close();
  });
});
