import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/index";

let dir: string;
let dbPath: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "store-"));
  dbPath = join(dir, "h.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("event log", () => {
  it("numbers events 1, 2, 3 per project and returns them in order", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    s.createProject("b", "B");
    s.append("a", { type: "user_message", text: "one" });
    s.append("b", { type: "user_message", text: "other project" });
    s.append("a", { type: "user_message", text: "two" });
    expect(s.eventsAfter("a").map((e) => e.seq)).toEqual([1, 2]);
    expect(s.eventsAfter("b").map((e) => e.seq)).toEqual([1]);
    expect(s.lastSeq("a")).toBe(2);
    s.close();
  });

  it("returns only events after a given sequence number", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    for (let i = 0; i < 5; i++) s.append("a", { type: "user_message", text: `m${i}` });
    expect(s.eventsAfter("a", 3).map((e) => e.seq)).toEqual([4, 5]);
    expect(s.eventsAfter("a", 5)).toEqual([]);
    s.close();
  });

  it("refuses to update or delete events", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    s.append("a", { type: "user_message", text: "x" });
    const db = (s as unknown as { db: { exec(sql: string): void } }).db;
    expect(() => db.exec("UPDATE events SET body = '{}'")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM events")).toThrow(/append-only/);
    expect(s.eventsAfter("a")).toHaveLength(1);
    s.close();
  });

  it("rejects an invalid event body", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    expect(() => s.append("a", { type: "user_message", text: "" })).toThrow();
    expect(s.lastSeq("a")).toBe(0);
    s.close();
  });

  it("notifies listeners in order after each append", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    const seen: number[] = [];
    const off = s.onAppend((_p, e) => seen.push(e.seq));
    s.append("a", { type: "user_message", text: "1" });
    s.append("a", { type: "user_message", text: "2" });
    off();
    s.append("a", { type: "user_message", text: "3" });
    expect(seen).toEqual([1, 2]);
    s.close();
  });
});

describe("restart recovery (FR-13)", () => {
  it("keeps everything after a restart and closes the open run as interrupted", () => {
    const s1 = new Store(dbPath);
    s1.createProject("a", "A");
    s1.append("a", { type: "user_message", text: "build it" });
    s1.append("a", { type: "run_started", runId: "r1", model: "m" });
    s1.append("a", { type: "text_delta", runId: "r1", text: "working" });
    expect(s1.openRun("a")).toBe("r1");
    s1.close(); // the server is killed mid-run

    const s2 = new Store(dbPath);
    expect(s2.eventsAfter("a")).toHaveLength(3); // nothing lost
    const recovered = s2.recoverInterrupted();
    expect(recovered).toEqual([{ projectId: "a", runId: "r1" }]);
    const last = s2.eventsAfter("a").at(-1)!;
    expect(last.type === "run_finished" && last.status).toBe("interrupted");
    expect(s2.openRun("a")).toBeUndefined();
    expect(s2.recoverInterrupted()).toEqual([]); // idempotent
    s2.close();
  });

  it("does not touch runs that already finished", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    s.append("a", { type: "run_started", runId: "r1", model: "m" });
    s.append("a", { type: "run_finished", runId: "r1", status: "done", summary: "ok" });
    expect(s.recoverInterrupted()).toEqual([]);
    s.close();
  });
});

describe("spend and settings", () => {
  const usage = (cost: number) => ({
    inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: cost, turns: 1, elapsedMs: 1,
  });
  it("sums each run's latest cumulative cost across projects", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    s.createProject("b", "B");
    s.append("a", { type: "usage", runId: "r1", usage: usage(0.1) }, 1000);
    s.append("a", { type: "usage", runId: "r1", usage: usage(0.25) }, 2000);
    s.append("b", { type: "usage", runId: "r2", usage: usage(0.5) }, 3000);
    s.append("b", { type: "usage", runId: "r0", usage: usage(9) }, 10);
    expect(s.spendSince(1000)).toBeCloseTo(0.75);
    s.close();
  });

  it("stores and overwrites settings", () => {
    const s = new Store(dbPath);
    expect(s.getSetting("k")).toBeUndefined();
    s.setSetting("k", "1");
    s.setSetting("k", "2");
    expect(s.getSetting("k")).toBe("2");
    s.close();
  });
});

describe("run export (FR-19)", () => {
  it("returns exactly one run's full stream, including the message that started it", async () => {
    const { eventsFromJsonl, eventsToJsonl } = await import("@harness/protocol");
    const s = new Store(dbPath);
    s.createProject("a", "A");
    s.append("a", { type: "user_message", text: "first" });
    s.append("a", { type: "run_started", runId: "r1", model: "m" });
    s.append("a", { type: "text_delta", runId: "r1", text: "x" });
    s.append("a", { type: "run_finished", runId: "r1", status: "done", summary: "ok" });
    s.append("a", { type: "user_message", text: "second" });
    s.append("a", { type: "run_started", runId: "r2", model: "m" });
    s.append("a", { type: "user_message", text: "sent mid-run" });
    s.append("a", { type: "run_finished", runId: "r2", status: "done", summary: "ok2" });

    const r1 = s.runEvents("a", "r1");
    expect(r1.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    const r2 = s.runEvents("a", "r2");
    expect(r2.map((e) => e.type)).toEqual(["user_message", "run_started", "user_message", "run_finished"]);
    expect(s.runEvents("a", "nope")).toEqual([]);

    // Export, read back, and compare with what the store holds.
    expect(eventsFromJsonl(eventsToJsonl(r2))).toEqual(r2);
    expect(eventsFromJsonl(eventsToJsonl(s.eventsAfter("a")))).toEqual(s.eventsAfter("a"));
    s.close();
  });

  it("returns the events so far for a run that is still open", () => {
    const s = new Store(dbPath);
    s.createProject("a", "A");
    s.append("a", { type: "user_message", text: "go" });
    s.append("a", { type: "run_started", runId: "r1", model: "m" });
    s.append("a", { type: "text_delta", runId: "r1", text: "x" });
    expect(s.runEvents("a", "r1")).toHaveLength(3);
    s.close();
  });
});
