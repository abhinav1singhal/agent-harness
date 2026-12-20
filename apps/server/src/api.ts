import type { FastifyInstance } from "fastify";
import { NotFound, type Projects } from "./projects.js";
import type { Settings } from "./settings.js";

export interface ApiServices {
  settings?: Settings;
  projects?: Projects;
}

/** Plain JSON routes next to the WebSocket. Each group is added by the feature that needs it. */
export function registerApi(app: FastifyInstance, services: ApiServices): void {
  const { settings, projects } = services;
  if (settings) {
    app.get("/api/settings", async () => settings.get());
    app.patch("/api/settings", async (req, reply) => {
      const r = settings.update(req.body);
      if (!r.ok) return reply.code(400).send({ error: r.reason });
      return r.settings;
    });
  }

  if (projects) {
    app.setErrorHandler((err: Error, _req, reply) => {
      if (err instanceof NotFound) return reply.code(404).send({ error: err.message });
      const status = (err as { statusCode?: number }).statusCode;
      if (status && status < 500) return reply.code(status).send({ error: err.message });
      return reply.code(500).send({ error: "Something went wrong on the server." });
    });
    app.get("/api/projects", async () => projects.list());
    app.post("/api/projects", async (req, reply) => {
      const r = projects.create((req.body as { name?: unknown } | null)?.name);
      if (!r.ok) return reply.code(400).send({ error: r.reason });
      return reply.code(201).send(r.project);
    });
    app.get<{ Params: { id: string } }>("/api/projects/:id/tree", async (req) => projects.tree(req.params.id));
    app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/api/projects/:id/file", async (req, reply) => {
      if (!req.query.path) return reply.code(400).send({ error: "path is required." });
      return projects.file(req.params.id, req.query.path);
    });
    app.get<{ Params: { id: string } }>("/api/projects/:id/export.zip", async (req, reply) => {
      const z = await projects.exportZip(req.params.id);
      return reply.header("content-type", "application/zip").header("content-disposition", `attachment; filename="${z.name}"`).send(Buffer.from(z.data));
    });
    app.get<{ Params: { id: string }; Querystring: { runId?: string } }>("/api/projects/:id/trace.jsonl", async (req, reply) =>
      reply.header("content-type", "application/x-ndjson").send(projects.trace(req.params.id, req.query.runId)),
    );
  }
}
