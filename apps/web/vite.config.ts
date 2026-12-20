import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// In development the Knurl server runs separately (pnpm --filter @knurl/server dev).
const api = process.env.KNURL_SERVER ?? "http://localhost:8080";

export default defineConfig({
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
