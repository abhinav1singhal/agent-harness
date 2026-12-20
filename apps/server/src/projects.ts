import { commitRun } from "@harness/agent-core";
import type { HarnessEvent } from "@harness/protocol";
import { eventsToJsonl } from "@harness/protocol";
import type { Sandbox, SandboxManager } from "@harness/sandbox";
import { scaffold, WEB_SQLITE, type StackPack } from "@harness/stack-packs";
import type { ProjectRow, Store } from "@harness/store";
import { zipSync, strToU8 } from "fflate";
import { randomUUID } from "node:crypto";

export const MAX_NAME = 80;
const HIDDEN = /(^|\/)(node_modules|\.git)(\/|$)|^(data|dist|\.npm|\.cache|web\/dist)(\/|$)|\.sqlite(-\w+)?$/;
export const MAX_VIEW_BYTES = 512 * 1024;

export interface ProjectView extends ProjectRow {
  status: "creating" | "ready" | "failed";
}

export interface TreeEntry {
  path: string;
  type: "file" | "dir";
  size: number;
}

/** Creating, listing and exporting projects, and reading their files for the Code tab (FR-12, FR-9). */
export class Projects {
  private creating = new Set<string>();

  constructor(private store: Store, private sandboxes: SandboxManager, private pack: StackPack = WEB_SQLITE) {}

  isCreating(projectId: string): boolean {
    return this.creating.has(projectId);
  }

  list(): ProjectView[] {
    return this.store.listProjects().map((p) => ({ ...p, status: this.statusOf(p.id) }));
  }

  private statusOf(id: string): ProjectView["status"] {
    if (this.creating.has(id)) return "creating";
    // A project whose creation failed (or was cut off by a restart) has no commit event and a setup error.
    const failed = this.store.getSetting(`setup:${id}`) === "failed";
    return failed ? "failed" : "ready";
  }

  validateName(raw: unknown): { ok: true; name: string } | { ok: false; reason: string } {
    if (typeof raw !== "string") return { ok: false, reason: "Give the project a name." };
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name) return { ok: false, reason: "Give the project a name." };
    if (name.length > MAX_NAME) return { ok: false, reason: `Keep the name under ${MAX_NAME} characters.` };
    if (/[\u0000-\u001f]/.test(name)) return { ok: false, reason: "The name has characters that are not allowed." };
    return { ok: true, name };
  }

  /**
   * Make the project, then set it up in the background: template, install, checks, first commit.
   * Progress goes into the project's event log so the Terminal tab shows it. Returns as soon as the project exists.
   */
  create(rawName: unknown): { ok: true; project: ProjectView; ready: Promise<void> } | { ok: false; reason: string } {
    const n = this.validateName(rawName);
    if (!n.ok) return n;
    const id = randomUUID();
    const row = this.store.createProject(id, n.name);
    this.creating.add(id);
    const out = (data: string, stream: "stdout" | "stderr" = "stdout") => void this.store.append(id, { type: "terminal_output", stream, data });
    const ready = (async () => {
      try {
        out(`Setting up "${n.name}" with the ${this.pack.name} stack…\n`);
        const sandbox = await this.sandboxes.get(id);
        const r = await scaffold(sandbox, this.pack, { onOutput: out });
        if (!r.ok) throw new Error(`The ${r.step} step failed.\n${r.output.slice(-1500)}`);
        const commit = await commitRun(sandbox, "Initial project from the stack template");
        if (commit) this.store.append(id, { type: "commit_created", runId: "setup", sha: commit.sha, message: commit.message });
        out("Ready. Tell the agent what to build.\n");
      } catch (e) {
        this.store.setSetting(`setup:${id}`, "failed");
        this.store.append(id, { type: "error", message: `Project setup failed: ${e instanceof Error ? e.message : e}` });
      } finally {
        this.creating.delete(id);
      }
    })();
    return { ok: true, project: { ...row, status: "creating" }, ready };
  }

  private async sandbox(projectId: string): Promise<Sandbox> {
    if (!this.store.getProject(projectId)) throw new NotFound("Unknown project.");
    return this.sandboxes.get(projectId);
  }

  async tree(projectId: string): Promise<TreeEntry[]> {
    const sb = await this.sandbox(projectId);
    return (await sb.list(".", { recursive: true })).filter((e) => !HIDDEN.test(e.path));
  }

  async file(projectId: string, path: string): Promise<{ path: string; content: string; truncated: boolean; binary: boolean }> {
    const sb = await this.sandbox(projectId);
    if (HIDDEN.test(path)) throw new NotFound("That file is not shown.");
    let content: string;
    try {
      content = await sb.readFile(path);
    } catch (e) {
      throw new NotFound(e instanceof Error ? e.message : "File not found.");
    }
    if (content.includes("\u0000")) return { path, content: "", truncated: false, binary: true };
    const truncated = content.length > MAX_VIEW_BYTES;
    return { path, content: truncated ? content.slice(0, MAX_VIEW_BYTES) : content, truncated, binary: false };
  }

  /** The project's files as a zip: no node_modules or build output, so it is small and runs after `npm install`. */
  async exportZip(projectId: string): Promise<{ name: string; data: Uint8Array }> {
    const sb = await this.sandbox(projectId);
    const files: Record<string, Uint8Array> = {};
    for (const e of await this.tree(projectId)) {
      if (e.type === "file") files[e.path] = strToU8(await sb.readFile(e.path));
    }
    const project = this.store.getProject(projectId)!;
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
    return { name: `${slug}.zip`, data: zipSync(files, { level: 6 }) };
  }

  trace(projectId: string, runId?: string): string {
    if (!this.store.getProject(projectId)) throw new NotFound("Unknown project.");
    const events: HarnessEvent[] = runId ? this.store.runEvents(projectId, runId) : this.store.eventsAfter(projectId);
    return eventsToJsonl(events);
  }
}

export class NotFound extends Error {}
