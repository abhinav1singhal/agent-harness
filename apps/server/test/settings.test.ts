import { ScriptedProvider } from "@harness/agent-core";
import { Store } from "@harness/store";
import { beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/app";
import { Settings, monthStart } from "../src/settings";

let store: Store;
let now: number;
const NOW = Date.UTC(2026, 11, 20, 12);
beforeEach(() => {
  store = new Store(":memory:");
  store.createProject("p1", "One");
  now = NOW;
});
const make = (env: NodeJS.ProcessEnv = {}) => new Settings(store, env, () => now, () => new ScriptedProvider([]));
const spend = (runId: string, cost: number, ts = NOW) =>
  store.append("p1", { type: "usage", runId, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: cost, turns: 1, elapsedMs: 1 } } as any, ts);

describe("settings", () => {
  it("defaults to the cheap model and a $10 ceiling", () => {
    const s = make().get();
    expect(s).toMatchObject({ apiKeySet: false, model: "claude-haiku-5-5", monthlyCeilingUsd: 10 });
    expect(s.perRun.maxCostUsd).toBe(1);
  });

  it("never returns the API key, only that it is set and its last four characters", () => {
    const st = make();
    expect(st.update({ apiKey: "sk-ant-secret-key-1234" })).toMatchObject({ ok: true });
    const json = JSON.stringify(st.get());
    expect(json).not.toContain("sk-ant-secret");
    expect(st.get()).toMatchObject({ apiKeySet: true, apiKeyHint: "…1234", apiKeySource: "settings" });
    expect(st.runConfig().provider).toBeDefined();
    st.update({ clearApiKey: true });
    expect(st.get().apiKeySet).toBe(false);
    expect(st.runConfig().provider).toBeUndefined();
  });

  it("falls back to ANTHROPIC_API_KEY from the environment", () => {
    expect(make({ ANTHROPIC_API_KEY: "sk-ant-from-env-9999" }).get()).toMatchObject({ apiKeySet: true, apiKeySource: "environment", apiKeyHint: "…9999" });
  });

  it("validates changes and rejects unknown fields", () => {
    const st = make();
    expect(st.update({ monthlyCeilingUsd: -1 })).toMatchObject({ ok: false });
    expect(st.update({ apiKey: "short" })).toMatchObject({ ok: false });
    expect(st.update({ nope: 1 })).toMatchObject({ ok: false });
    expect(st.update({ apiKey: "sk-ant-aaaaaaaaaa", clearApiKey: true })).toMatchObject({ ok: false });
    expect(st.get().monthlyCeilingUsd).toBe(10);
  });

  it("warns at 80% and blocks at 100% of the monthly ceiling, until it is raised", () => {
    const st = make();
    spend("r1", 7.5);
    expect(st.spend()).toMatchObject({ warn: false, blocked: false, remainingUsd: 2.5 });
    spend("r2", 0.6);
    expect(st.spend()).toMatchObject({ warn: true, blocked: false });
    spend("r3", 2);
    expect(st.spend()).toMatchObject({ warn: false, blocked: true, remainingUsd: 0 });
    const cfg = st.runConfig();
    expect(cfg.spend.blocked).toBe(true);
    expect(cfg.spend.reason).toContain("Raise it in Settings");
    st.update({ monthlyCeilingUsd: 20 });
    expect(st.spend().blocked).toBe(false);
    expect(st.runConfig().spend.remainingUsd).toBeCloseTo(9.9);
  });

  it("counts only this month, and a run's cost once", () => {
    const st = make();
    spend("old", 9, monthStart(NOW) - 1000);
    spend("r1", 1);
    spend("r1", 2); // cumulative usage for the same run: latest wins
    expect(st.spend().spentUsd).toBe(2);
  });

  it("saves per-run limits partially and the model choice", () => {
    const st = make();
    st.update({ perRun: { maxCostUsd: 0.25 }, model: "claude-sonnet-5-5" });
    st.update({ perRun: { maxTurns: 10 } });
    expect(st.get().perRun).toMatchObject({ maxCostUsd: 0.25, maxTurns: 10 });
    expect(st.runConfig().model).toBe("claude-sonnet-5-5");
  });
});

describe("settings routes", () => {
  it("GET and PATCH over HTTP, and a bad patch is a 400", async () => {
    const app = await buildServer({ store, handler: {} as any, api: { settings: make() } });
    const host = { host: "127.0.0.1:3000" };
    const patched = await app.inject({ method: "PATCH", url: "/api/settings", headers: host, payload: { apiKey: "sk-ant-abcdefghij1234", monthlyCeilingUsd: 5 } });
    expect(patched.statusCode).toBe(200);
    expect(patched.body).not.toContain("abcdefghij");
    const got = await app.inject({ url: "/api/settings", headers: host });
    expect(got.json()).toMatchObject({ apiKeySet: true, monthlyCeilingUsd: 5 });
    const bad = await app.inject({ method: "PATCH", url: "/api/settings", headers: host, payload: { monthlyCeilingUsd: "lots" } });
    expect(bad.statusCode).toBe(400);
    const evil = await app.inject({ url: "/api/settings", headers: { host: "evil.com" } });
    expect(evil.statusCode).toBe(403);
    await app.close();
  });
});
