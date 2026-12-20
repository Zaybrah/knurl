import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { gitVersion } from "./src/gitVersion.ts";

// In development the Knurl server runs separately (pnpm --filter @knurl/server dev).
const api = process.env.KNURL_SERVER ?? "http://localhost:8080";

/**
 * The version in client error reports: KNURL_VERSION if set, else the git commit. Without the git command
 * (the Docker image) it is read from the .git files the build context keeps (see .dockerignore).
 */
function version(): string {
  if (process.env.KNURL_VERSION) return process.env.KNURL_VERSION;
  try {
    const sha = execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
    if (sha) return sha;
  } catch {
    // no git command, or not a checkout
  }
  const dotGit = fileURLToPath(new URL("../../.git/", import.meta.url));
  const read = (path: string) => {
    try {
      return readFileSync(join(dotGit, path), "utf8");
    } catch {
      return null;
    }
  };
  return gitVersion(read) ?? "dev";
}

export default defineConfig({
  define: { __KNURL_VERSION__: JSON.stringify(version()) },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "Knurl",
        short_name: "Knurl",
        description: "Darts scoring with the phone you already own.",
        theme_color: "#111315",
        background_color: "#111315",
        display: "standalone",
        start_url: "/",
        icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      workbox: {
        // Takes over at once and reloads pages the previous version controlled (see public/sw-reload.js).
        skipWaiting: true,
        clientsClaim: true,
        importScripts: ["sw-reload.js"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/ws/, /^\/healthz/],
      },
    }),
  ],
  server: {
    proxy: {
      "/api": api,
      "/healthz": api,
      "/ws": { target: api.replace(/^http/, "ws"), ws: true },
    },
  },
});
