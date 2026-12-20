import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import type { FastifyInstance } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".map": "application/json",
};

/** Serve the built browser app. Unknown paths get index.html so a reload on #/p/... always works. */
export function registerStatic(app: FastifyInstance, dir: string): void {
  const root = normalize(dir);
  app.get("/*", async (req, reply) => {
    const path = decodeURIComponent(req.url.split("?")[0] ?? "/");
    if (path.startsWith("/api/") || path.startsWith("/ws/")) return reply.code(404).send({ error: "Not found." });
    const target = normalize(join(root, path === "/" ? "index.html" : path));
    const inside = target === root || target.startsWith(root + sep);
    const file = inside && existsSync(target) && statSync(target).isFile() ? target : join(root, "index.html");
    if (!existsSync(file)) return reply.code(404).send({ error: "The browser app is not built. Run: npm run build" });
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    return reply.header("content-type", type).header("cache-control", file.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable").send(readFileSync(file));
  });
}
