import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db";

const real = join(__dirname, "..", "migrations");

describe("migrations", () => {
  it("apply once, in order, and are safe to run again", () => {
    const db = openDb(":memory:");
    const applied = migrate(db, real);
    expect(applied[0]).toBe("0001_init.sql");
    expect(applied).toEqual([...applied].sort()); // in order, however many migrations the project has grown
    expect(migrate(db, real)).toEqual([]);
  });

  it("refuse to run when an applied migration was edited", () => {
    const dir = mkdtempSync(join(tmpdir(), "mig-"));
    cpSync(real, dir, { recursive: true });
    const db = openDb(":memory:");
    migrate(db, dir);
    writeFileSync(join(dir, "0001_init.sql"), "CREATE TABLE other (id INTEGER PRIMARY KEY) STRICT;");
    expect(() => migrate(db, dir)).toThrow(/changed after it was applied/);
  });

  it("roll back a failing migration completely", () => {
    const dir = mkdtempSync(join(tmpdir(), "mig-"));
    writeFileSync(join(dir, "0001_bad.sql"), "CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT; INSERT INTO nope VALUES (1);");
    const db = openDb(":memory:");
    expect(() => migrate(db, dir)).toThrow(/0001_bad.sql failed/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'a'").all()).toEqual([]);
  });

  it("enforce foreign keys", () => {
    const db = openDb(":memory:");
    db.exec("CREATE TABLE p (id INTEGER PRIMARY KEY) STRICT; CREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER NOT NULL REFERENCES p(id)) STRICT;");
    expect(() => db.exec("INSERT INTO c (p_id) VALUES (99)")).toThrow(/FOREIGN KEY/);
  });
});
