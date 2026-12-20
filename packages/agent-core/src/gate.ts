import type { Sandbox } from "@harness/sandbox";

/**
 * The verification gate (FR-6): "done" is accepted only after a passing verify run that came after the last
 * change to the project. The model cannot talk its way past it, because the check lives in the loop.
 */
export class VerifyGate {
  private changedSinceVerify = false;
  private everChanged = false;
  private lastVerify?: { ok: boolean; output: string };

  recordChange(): void {
    this.changedSinceVerify = true;
    this.everChanged = true;
  }

  recordVerify(ok: boolean, output: string): void {
    this.lastVerify = { ok, output };
    if (ok) this.changedSinceVerify = false;
  }

  /** null means finishing is allowed; otherwise the reason, written for the model. */
  checkFinish(): string | null {
    if (!this.everChanged && !this.lastVerify) return null; // nothing was changed, nothing to verify
    if (!this.lastVerify) {
      return "finish was rejected: you changed the project but have not run verify. Call verify, fix any failures, then call finish again.";
    }
    if (!this.lastVerify.ok) {
      return `finish was rejected: the last verify run failed. Fix the problem and call verify again.\nLast verify output (tail):\n${this.lastVerify.output.slice(-1500)}`;
    }
    if (this.changedSinceVerify) {
      return "finish was rejected: the project changed after the last passing verify run. Call verify again, then finish.";
    }
    return null;
  }
}

/**
 * A cheap fingerprint of the project's source files (names, sizes, times), used to notice when a shell
 * command changed files. Build output, dependencies and databases are left out.
 */
export async function fingerprint(sandbox: Sandbox): Promise<string> {
  const r = await sandbox.exec(
    `find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -path './dist/*' -not -path './web/dist/*' ` +
      `-not -path './coverage/*' -not -name '*.sqlite*' -not -name '*.log' -printf '%p %s %T@\\n' | sort | md5sum`,
    { timeoutMs: 15_000 },
  );
  return r.output.trim();
}
