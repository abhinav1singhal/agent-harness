// Boots the real server on a free port and checks it answers. Part of `npm run verify`.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = await new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const dbPath = join(mkdtempSync(join(tmpdir(), "boot-")), "boot.sqlite");
// Run node directly (not through npx) so killing the child really stops the server.
const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { env: { ...process.env, PORT: String(port), DATABASE_PATH: dbPath }, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
child.stdout.on("data", (d) => (logs += d));
child.stderr.on("data", (d) => (logs += d));

async function waitFor(path, check) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      if (await check(res)) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

const healthy = await waitFor("/api/health", async (r) => r.ok && (await r.json()).ok === true);
const serving = healthy && (await waitFor("/", async (r) => r.ok && (await r.text()).includes('id="root"')));
child.kill("SIGKILL");
if (!healthy || !serving) {
  console.error(`Boot check failed (health: ${healthy}, page: ${serving}).\n${logs}`);
  process.exit(1);
}
console.log("Boot check passed.");
process.exit(0);
