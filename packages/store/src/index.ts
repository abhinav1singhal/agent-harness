import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { EventBody, HarnessEvent } from "@harness/protocol";

// node:sqlite is loaded through require so bundlers and test runners leave it alone.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");

export interface ProjectRow {
  id: string;
  name: string;
  createdAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  project_id TEXT NOT NULL REFERENCES projects(id),
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (project_id, seq)
);
CREATE INDEX IF NOT EXISTS events_type_ts ON events(type, ts);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- The event log is append-only: updates and deletes are refused by the database itself.
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

type Row = Record<string, unknown>;

export class Store {
  private db: DatabaseSyncType;
  private listeners = new Set<(projectId: string, event: HarnessEvent) => void>();

  constructor(path: string = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // ---- projects ----
  createProject(id: string, name: string, now = Date.now()): ProjectRow {
    this.db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(id, name, now);
    return { id, name, createdAt: now };
  }

  getProject(id: string): ProjectRow | undefined {
    const r = this.db.prepare("SELECT id, name, created_at AS createdAt FROM projects WHERE id = ?").get(id) as Row | undefined;
    return r as unknown as ProjectRow | undefined;
  }

  listProjects(): ProjectRow[] {
    return this.db
      .prepare("SELECT id, name, created_at AS createdAt FROM projects ORDER BY created_at DESC, id")
      .all() as unknown as ProjectRow[];
  }

  // ---- events ----
  /** Append one event. The sequence number is the next free one for the project. */
  append(projectId: string, body: EventBody, ts = Date.now()): HarnessEvent {
    const parsed = EventBody.parse(body);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events WHERE project_id = ?").get(projectId) as Row;
      const seq = Number(row.m) + 1;
      this.db
        .prepare("INSERT INTO events (project_id, seq, ts, type, body) VALUES (?, ?, ?, ?, ?)")
        .run(projectId, seq, ts, parsed.type, JSON.stringify(parsed));
      this.db.exec("COMMIT");
      const event = { seq, ts, ...parsed } as HarnessEvent;
      for (const l of this.listeners) l(projectId, event);
      return event;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Events with seq greater than afterSeq, in order. */
  eventsAfter(projectId: string, afterSeq = 0, limit = 100_000): HarnessEvent[] {
    const rows = this.db
      .prepare("SELECT seq, ts, body FROM events WHERE project_id = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(projectId, afterSeq, limit) as unknown as { seq: number; ts: number; body: string }[];
    return rows.map((r) => ({ seq: r.seq, ts: r.ts, ...JSON.parse(r.body) }) as HarnessEvent);
  }

  /**
   * Every event of one run: from just after the previous run ended (so the user's message that started it
   * is included) to its run_finished, or to the latest event if it is still open.
   */
  runEvents(projectId: string, runId: string): HarnessEvent[] {
    const startRow = this.db
      .prepare("SELECT seq FROM events WHERE project_id = ? AND type = 'run_started' AND json_extract(body, '$.runId') = ?")
      .get(projectId, runId) as Row | undefined;
    if (!startRow) return [];
    const startSeq = Number(startRow.seq);
    const prev = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events WHERE project_id = ? AND type = 'run_finished' AND seq < ?")
      .get(projectId, startSeq) as Row;
    const endRow = this.db
      .prepare("SELECT seq FROM events WHERE project_id = ? AND type = 'run_finished' AND json_extract(body, '$.runId') = ?")
      .get(projectId, runId) as Row | undefined;
    const from = Number(prev.m);
    const to = endRow ? Number(endRow.seq) : this.lastSeq(projectId);
    return this.eventsAfter(projectId, from).filter((e) => e.seq <= to);
  }

  lastSeq(projectId: string): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events WHERE project_id = ?").get(projectId) as Row;
    return Number(r.m);
  }

  /** Called after every successful append, in order. Returns an unsubscribe function. */
  onAppend(fn: (projectId: string, event: HarnessEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The run id of a run that started and never finished, if any. */
  openRun(projectId: string): string | undefined {
    const r = this.db
      .prepare(
        `SELECT json_extract(s.body, '$.runId') AS runId FROM events s
         WHERE s.project_id = ? AND s.type = 'run_started'
           AND NOT EXISTS (SELECT 1 FROM events f WHERE f.project_id = s.project_id AND f.type = 'run_finished'
                           AND json_extract(f.body, '$.runId') = json_extract(s.body, '$.runId'))
         ORDER BY s.seq DESC LIMIT 1`,
      )
      .get(projectId) as Row | undefined;
    return r ? String(r.runId) : undefined;
  }

  /**
   * After a crash or restart no run is alive. Close every open run as interrupted
   * so the UI shows an honest state and nothing is lost (FR-13).
   */
  recoverInterrupted(): { projectId: string; runId: string }[] {
    const recovered: { projectId: string; runId: string }[] = [];
    for (const p of this.listProjects()) {
      for (let guard = 0; guard < 100; guard++) {
        const runId = this.openRun(p.id);
        if (!runId) break;
        this.append(p.id, {
          type: "run_finished",
          runId,
          status: "interrupted",
          summary: "The server restarted while this run was in progress.",
        });
        recovered.push({ projectId: p.id, runId });
      }
    }
    return recovered;
  }

  /** Dollars spent on model calls since a time, across all projects. Uses each run's latest cumulative usage event. */
  spendSince(sinceTs: number): number {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(m), 0) AS total FROM (
           SELECT MAX(json_extract(body, '$.usage.costUsd')) AS m FROM events
           WHERE type = 'usage' AND ts >= ?
           GROUP BY project_id, json_extract(body, '$.runId'))`,
      )
      .get(sinceTs) as Row;
    return Number(r.total);
  }

  // ---- settings ----
  getSetting(key: string): string | undefined {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    return r ? String(r.value) : undefined;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }
}
