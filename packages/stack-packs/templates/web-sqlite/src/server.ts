import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Db, migrate, openDb } from "./db.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function buildApp(db: Db) {
  // removeAdditional is off so unknown fields are rejected with a 400 instead of silently dropped.
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });

  app.get("/api/health", async () => ({ ok: true }));

  // Example routes. Validate every input with a JSON schema.
  app.get("/api/items", async () => {
    const rows = db.prepare("SELECT id, title, done FROM items ORDER BY id").all() as { id: number; title: string; done: number }[];
    return rows.map((r) => ({ ...r, done: r.done === 1 }));
  });

  app.post<{ Body: { title: string } }>(
    "/api/items",
    { schema: { body: { type: "object", required: ["title"], additionalProperties: false, properties: { title: { type: "string", minLength: 1, maxLength: 200 } } } } },
    async (req, reply) => {
      const r = db.prepare("INSERT INTO items (title) VALUES (?)").run(req.body.title.trim());
      return reply.code(201).send({ id: Number(r.lastInsertRowid), title: req.body.title.trim(), done: false });
    },
  );

  app.setErrorHandler((err: { statusCode?: number; message: string }, _req, reply) => {
    const status = err.statusCode ?? 500;
    reply.code(status).send({ error: status >= 500 ? "Something went wrong" : err.message });
  });

  const dist = join(root, "web", "dist");
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist });
  return app;
}

// Run the server when this file is the entry point.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const db = openDb(process.env.DATABASE_PATH ?? join(root, "data", "app.sqlite"));
  migrate(db, join(root, "migrations"));
  const app = await buildApp(db);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: "0.0.0.0" });
  console.log(`Listening on http://localhost:${port}`);
}
