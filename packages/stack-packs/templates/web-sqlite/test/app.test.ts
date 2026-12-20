import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db";
import { buildApp } from "../src/server";

async function app() {
  const db = openDb(":memory:");
  migrate(db, join(__dirname, "..", "migrations"));
  return buildApp(db);
}

describe("api", () => {
  it("reports healthy", async () => {
    const res = await (await app()).inject({ method: "GET", url: "/api/health" });
    expect(res.json()).toEqual({ ok: true });
  });

  it("adds and lists items, and rejects bad input", async () => {
    const a = await app();
    expect((await a.inject({ method: "POST", url: "/api/items", payload: { title: "Write tests" } })).statusCode).toBe(201);
    expect((await a.inject({ method: "GET", url: "/api/items" })).json()).toEqual([{ id: 1, title: "Write tests", done: false }]);
    expect((await a.inject({ method: "POST", url: "/api/items", payload: { title: "" } })).statusCode).toBe(400);
    expect((await a.inject({ method: "POST", url: "/api/items", payload: { title: "x", extra: 1 } })).statusCode).toBe(400);
  });
});
