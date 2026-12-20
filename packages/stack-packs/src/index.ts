import type { Sandbox } from "@harness/sandbox";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A Stack Pack is everything the agent needs to build one kind of app well: a working template,
 * the commands to install, check and run it, and the conventions as a prompt fragment (PRD, Agent design).
 */
export interface StackPack {
  id: string;
  name: string;
  description: string;
  templateDir: string;
  installCommand: string;
  /** Exit code 0 means every check passed. This is what the verify gate runs. */
  verifyCommand: string;
  /** Builds the browser app and starts the server on $PORT. */
  startCommand: string;
  promptFragment: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIP = new Set(["node_modules", "dist", "data", ".npm", ".cache"]);

export const WEB_SQLITE: StackPack = {
  id: "web-sqlite",
  name: "Web app with SQLite",
  description: "TypeScript, React + Vite, Fastify and SQLite, with migrations.",
  templateDir: join(HERE, "..", "templates", "web-sqlite"),
  installCommand: "npm install --no-audit --no-fund --loglevel=error",
  verifyCommand: "bash scripts/verify.sh",
  startCommand: "npm run build && npm start",
  promptFragment: `Stack: web-sqlite (TypeScript, React + Vite, Fastify, SQLite via node:sqlite).

The project already contains a working example (an "items" list). Adapt or replace it; do not start from scratch.

Layout
- src/server.ts: Fastify routes under /api, serves web/dist. src/db.ts: openDb and migrate.
- migrations/NNNN_name.sql: schema changes. web/src: React app. test/: vitest tests.

Commands (run them with run_command)
- npm install <pkg> to add a dependency. npm run build builds the browser app. npm test runs tests.
- Start the app with start_process, name "web", command "npm run build && npm start". It listens on $PORT.
- verify runs typecheck, tests, build and a boot check.

Conventions
- API: JSON under /api. Validate every request body and query with a Fastify JSON schema (additionalProperties false). Return { error } with a 4xx status for bad input.
- Database: every table is STRICT, with an INTEGER PRIMARY KEY, NOT NULL where a value is required, CHECK constraints for allowed values, FOREIGN KEY ... REFERENCES for relations, an index on every foreign key column, and TEXT ISO-8601 UTC timestamps. Names are snake_case, tables plural.
- Migrations: add the next numbered file (0002_add_tags.sql). Never edit one that has been applied: migrate() refuses it. Write the migration so it works on a database that already has data.
- Tests: use buildApp(db) with openDb(":memory:") and app.inject. Add a test for every route and every migration you add.
- UI: function components, fetch to /api, show loading, empty and error states.
- Keep dependencies few. Do not add an ORM or a CSS framework unless the user asks.`,
};

const PACKS: StackPack[] = [WEB_SQLITE];

export function listPacks(): StackPack[] {
  return PACKS;
}
export function getPack(id: string): StackPack {
  const p = PACKS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown stack pack: ${id}`);
  return p;
}

/** The template as { path: content }, paths relative to the project root with forward slashes. */
export function templateFiles(pack: StackPack): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (SKIP.has(name)) continue;
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out[relative(pack.templateDir, abs).split(sep).join("/")] = readFileSync(abs, "utf8");
    }
  };
  walk(pack.templateDir);
  return out;
}

export interface ScaffoldResult {
  ok: boolean;
  step: "write" | "install" | "verify" | "done";
  output: string;
}

/**
 * Put the template in the sandbox, install it and run the checks, so the project builds and boots
 * before the agent makes its first edit (FR-7).
 */
export async function scaffold(
  sandbox: Sandbox,
  pack: StackPack,
  opts: { onOutput?: (chunk: string, stream: "stdout" | "stderr") => void; signal?: AbortSignal } = {},
): Promise<ScaffoldResult> {
  for (const [path, content] of Object.entries(templateFiles(pack))) await sandbox.writeFile(path, content);
  const install = await sandbox.exec(pack.installCommand, { timeoutMs: 300_000, ...opts });
  if (install.exitCode !== 0) return { ok: false, step: "install", output: install.output };
  const verify = await sandbox.exec(pack.verifyCommand, { timeoutMs: 300_000, ...opts });
  if (verify.exitCode !== 0) return { ok: false, step: "verify", output: verify.output };
  return { ok: true, step: "done", output: verify.output };
}
