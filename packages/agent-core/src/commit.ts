import type { Sandbox } from "@harness/sandbox";
import { randomUUID } from "node:crypto";

export interface CommitResult {
  sha: string;
  message: string;
}

/**
 * Commit the project after a successful run (FR-14). The message is the run summary.
 * Returns undefined when there is nothing to commit. Throws with a readable message if git fails.
 */
export async function commitRun(sandbox: Sandbox, summary: string): Promise<CommitResult | undefined> {
  const run = async (cmd: string) => {
    const r = await sandbox.exec(cmd, { timeoutMs: 60_000 });
    if (r.exitCode !== 0) throw new Error(`git failed: ${r.output.trim().slice(0, 300)}`);
    return r.output.trim();
  };

  const hasRepo = (await sandbox.exec("git rev-parse --is-inside-work-tree", { timeoutMs: 10_000 })).exitCode === 0;
  if (!hasRepo) {
    await run("git init -q -b main");
  }
  await run('git config user.name "Harness Agent" && git config user.email "agent@harness.local"');
  await run("git add -A");
  const staged = await sandbox.exec("git diff --cached --quiet", { timeoutMs: 10_000 });
  if (staged.exitCode === 0) return undefined; // nothing to commit

  const message = summary.trim() || "Agent run";
  const marker = `HARNESS_${randomUUID().replaceAll("-", "")}`;
  await run(`git commit -q --no-verify -F - <<'${marker}'\n${message}\n${marker}`);
  const sha = await run("git rev-parse HEAD");
  return { sha, message };
}
