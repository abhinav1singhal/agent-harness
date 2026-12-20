import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The browser app lives in web/ and builds to web/dist, which the server serves.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
});
