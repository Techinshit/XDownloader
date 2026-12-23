import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    // The WebView loads from https://localhost, so relative asset URLs keep
    // working regardless of the served path.
    assetsDir: "assets",
    target: "es2022",
  },
  server: {
    host: "0.0.0.0",
    port: 8090,
  },
});
