import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { boot } from "./bootstrap.js";

/**
 * The whole app in one process: pnpm start. Local only (ADR 0002).
 *   HARNESS_PORT      port to listen on, default 4317
 *   HARNESS_DATA      where the database and (local mode) workspaces live, default ~/.harness
 *   HARNESS_SANDBOX   docker (default) or local. local runs the agent's commands directly on this
 *                     computer with no isolation: for development of the harness itself only.
 *   HARNESS_IMAGE     docker image, default harness-sandbox
 */
async function main() {
  const mode = process.env.HARNESS_SANDBOX ?? "docker";
  if (mode !== "docker" && mode !== "local") throw new Error(`HARNESS_SANDBOX must be docker or local, not "${mode}".`);
  const dataDir = resolve(process.env.HARNESS_DATA ?? join(homedir(), ".harness"));
  const running = await boot({
    dataDir,
    port: Number(process.env.HARNESS_PORT ?? 4317),
    sandbox: mode,
    webDir: resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist"),
    log: (l) => console.log(l),
  });
  console.log(`Harness is running at http://127.0.0.1:${running.port}  (${mode} sandbox, data in ${dataDir})`);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    console.log("Shutting down…");
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
