import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is web/. Tests live in test/.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
