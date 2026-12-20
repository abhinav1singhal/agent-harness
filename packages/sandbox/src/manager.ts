import type { Sandbox } from "./types";

/**
 * Hands out one sandbox per project, starts it on demand and stops it when idle (FR-11).
 * Files survive because stop() keeps the workspace volume.
 */
export class SandboxManager {
  private boxes = new Map<string, Sandbox>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private factory: (projectId: string) => Sandbox, private idleMs = 15 * 60_000) {}

  /** Get the project's sandbox, starting it if it is stopped. Counts as activity. */
  async get(projectId: string): Promise<Sandbox> {
    let box = this.boxes.get(projectId);
    if (!box) {
      box = this.factory(projectId);
      this.boxes.set(projectId, box);
    }
    if (!(await box.isRunning())) await box.start();
    this.touch(projectId);
    return box;
  }

  touch(projectId: string): void {
    const old = this.timers.get(projectId);
    if (old) clearTimeout(old);
    const t = setTimeout(() => void this.stopIdle(projectId), this.idleMs);
    t.unref?.();
    this.timers.set(projectId, t);
  }

  private async stopIdle(projectId: string) {
    this.timers.delete(projectId);
    await this.boxes.get(projectId)?.stop();
  }

  async stopAll(): Promise<void> {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.all([...this.boxes.values()].map((b) => b.stop()));
  }
}
