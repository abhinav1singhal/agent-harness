import type { FastifyInstance } from "fastify";
import type { Settings } from "./settings.js";

export interface ApiServices {
  settings?: Settings;
}

/** Plain JSON routes next to the WebSocket. Each group is added by the feature that needs it. */
export function registerApi(app: FastifyInstance, services: ApiServices): void {
  const { settings } = services;
  if (settings) {
    app.get("/api/settings", async () => settings.get());
    app.patch("/api/settings", async (req, reply) => {
      const r = settings.update(req.body);
      if (!r.ok) return reply.code(400).send({ error: r.reason });
      return r.settings;
    });
  }
}
