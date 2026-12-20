import { DockerSandbox, LocalSandbox, SandboxManager, createEgressProxy, type Sandbox } from "@harness/sandbox";
import { Store } from "@harness/store";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildServer, listen } from "./app.js";
import { Harness } from "./harness.js";
import { Projects } from "./projects.js";
import { Settings } from "./settings.js";
import { registerStatic } from "./static.js";

export interface BootOptions {
  dataDir: string;
  port: number;
  sandbox: "docker" | "local";
  /** Directory of the built browser app, if it should be served. */
  webDir?: string;
  env?: NodeJS.ProcessEnv;
  /** For tests: replace how the model is reached. */
  makeProvider?: ConstructorParameters<typeof Settings>[3];
  log?: (line: string) => void;
}

export interface Running {
  port: number;
  store: Store;
  settings: Settings;
  projects: Projects;
  harness: Harness;
  app: FastifyInstance;
  close(): Promise<void>;
}

/** Wire the whole app together. Used by main.ts and by the end-to-end test. */
export async function boot(o: BootOptions): Promise<Running> {
  const env = o.env ?? process.env;
  const log = o.log ?? (() => {});
  mkdirSync(o.dataDir, { recursive: true });
  const store = new Store(join(o.dataDir, "harness.sqlite"));
  const interrupted = store.recoverInterrupted();
  if (interrupted.length) log(`Marked ${interrupted.length} run(s) that were cut off by the last shutdown as interrupted.`);

  let factory: (id: string) => Sandbox;
  let proxy: ReturnType<typeof createEgressProxy> | undefined;
  if (o.sandbox === "local") {
    log("WARNING: local sandbox. The agent's commands run directly on this computer without isolation.");
    // Network settings are passed through; no tokens or keys ever are (the sandbox strips the rest).
    const net = Object.fromEntries(
      ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"].flatMap((k) => (env[k] ? [[k, env[k]!]] : [])),
    );
    factory = (id) => new LocalSandbox(join(o.dataDir, "workspaces", id), net);
  } else {
    // Containers reach the internet only through this allowlist (npm and pip registries).
    const proxyPort = Number(env.HARNESS_PROXY_PORT ?? 3128);
    proxy = createEgressProxy();
    await new Promise<void>((ok, fail) => proxy!.once("error", fail).listen(proxyPort, "0.0.0.0", ok));
    const image = env.HARNESS_IMAGE ?? "harness-sandbox";
    factory = (id) => new DockerSandbox({ projectId: id, image, proxyUrl: `http://host.docker.internal:${proxyPort}` });
  }

  const sandboxes = new SandboxManager(factory);
  const settings = new Settings(store, env, Date.now, o.makeProvider);
  const projects = new Projects(store, sandboxes);
  const harness = new Harness({ store, sandboxes, getRunConfig: () => settings.runConfig(), blocked: (id) => (projects.isCreating(id) ? "This project is still being set up." : undefined) });
  const app = await buildServer({ store, handler: harness, api: { settings, projects } });
  if (o.webDir) registerStatic(app, o.webDir);
  const port = await listen(app, o.port);

  let closed = false;
  return {
    port, store, settings, projects, harness, app,
    async close() {
      if (closed) return;
      closed = true;
      await harness.stopAll();
      await app.close();
      await sandboxes.stopAll();
      proxy?.close();
      store.close();
    },
  };
}
