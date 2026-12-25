import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

/**
 * Vercel is the hosted default. Portable builds set `XDL_NITRO_PRESET=node-server`
 * so Nitro emits a self-hosted `.output/server/index.mjs` instead of a
 * serverless function bundle.
 */
const nitroPreset = process.env.XDL_NITRO_PRESET?.trim() || "vercel";

export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview ? [nitro({ preset: nitroPreset })] : []),
    viteReact(),
  ],
}));
