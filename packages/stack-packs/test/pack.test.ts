import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSandbox } from "@harness/sandbox";
import { afterAll, describe, expect, it } from "vitest";
import { getPack, listPacks, scaffold, templateFiles, WEB_SQLITE } from "../src/index";

describe("web-sqlite pack", () => {
  it("is registered with the four parts a pack needs", () => {
    expect(listPacks().map((p) => p.id)).toEqual(["web-sqlite"]);
    const p = getPack("web-sqlite");
    expect(p.installCommand).toContain("npm install");
    expect(p.verifyCommand).toBe("bash scripts/verify.sh");
    expect(p.startCommand).toContain("npm start");
    expect(p.promptFragment).toContain("migrations");
    expect(() => getPack("nope")).toThrow(/Unknown/);
  });

  it("ships the template without junk and with the verify script", () => {
    const files = templateFiles(WEB_SQLITE);
    for (const must of ["package.json", "src/server.ts", "src/db.ts", "migrations/0001_init.sql", "scripts/verify.sh", "scripts/boot-check.mjs", "web/src/App.tsx", ".gitignore"]) {
      expect(Object.keys(files), must).toContain(must);
    }
    expect(Object.keys(files).some((f) => f.includes("node_modules"))).toBe(false);
  });

  it("keeps the prompt fragment short enough to be cheap on every turn", () => {
    expect(WEB_SQLITE.promptFragment.length).toBeLessThan(3500);
  });
});

describe("scaffolding (FR-7)", () => {
  const dir = mkdtempSync(join(tmpdir(), "scaffold-"));
  // Only network settings are passed through (this workspace reaches npm through a proxy). No tokens or keys.
  const NETWORK_VARS = [
    "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy",
    "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "npm_config_https_proxy", "npm_config_proxy", "npm_config_noproxy",
  ];
  const networkEnv = Object.fromEntries(NETWORK_VARS.filter((k) => process.env[k]).map((k) => [k, process.env[k]!]));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // This installs real packages and boots the real server, so it needs network access and takes a minute.
  it(
    "builds and boots before the agent's first edit",
    async () => {
      const sandbox = new LocalSandbox(dir, networkEnv);
      const out: string[] = [];
      const result = await scaffold(sandbox, WEB_SQLITE, { onOutput: (c) => out.push(c) });
      expect(result.output + out.join("")).toContain("Boot check passed.");
      expect(result).toMatchObject({ ok: true, step: "done" });
      expect(result.output).toContain("All checks passed.");
      // The app really serves: the example API works against the real database file.
      const started = await sandbox.startProcess("web", "npm start");
      const probe = `node -e "fetch('http://127.0.0.1:${started.port}/api/items').then(r=>r.json()).then(j=>{console.log(JSON.stringify(j));process.exit(0)})"`;
      let body = "";
      for (let i = 0; i < 40 && !body; i++) {
        const r = await sandbox.exec(probe, { timeoutMs: 4000 });
        if (r.exitCode === 0) body = r.output.trim();
        else await new Promise((res) => setTimeout(res, 500));
      }
      await sandbox.stopProcess("web");
      expect(body).toBe("[]");
    },
    420_000,
  );
});
