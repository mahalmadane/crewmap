import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: here,
  base: "./",
  plugins: [react()],
  build: { outDir: "../dist/ui", emptyOutDir: true },
  server: {
    // En développement : « npm start -- --no-open » dans un terminal, « npm run dev:ui » dans un autre.
    // L'origine est réécrite : le serveur n'accepte les écritures que depuis sa propre adresse.
    proxy: {
      "/api": { target: "http://127.0.0.1:4800", headers: { origin: "http://127.0.0.1:4800" } },
      "/ws": { target: "ws://127.0.0.1:4800", ws: true, headers: { origin: "http://127.0.0.1:4800" } },
    },
  },
});
