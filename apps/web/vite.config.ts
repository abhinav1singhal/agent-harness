import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the browser app talks to the server on 127.0.0.1:4317 through this proxy.
const SERVER = process.env.HARNESS_SERVER ?? "http://127.0.0.1:4317";
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": SERVER, "/ws": { target: SERVER, ws: true } } },
  build: { outDir: "dist", emptyOutDir: true },
});
