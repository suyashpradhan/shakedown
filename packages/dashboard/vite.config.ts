import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Built into the CLI's dist, where `shakedown view` serves it from (ADR 0051).
// `pnpm dev` here proxies /api to a running `shakedown view --port 4800`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: fileURLToPath(new URL("../cli/dist/dashboard", import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:4800", changeOrigin: true } },
  },
});
