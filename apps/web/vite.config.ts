import { execSync } from "node:child_process";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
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

/**
 * Serves ONNX Runtime's browser files at /ort/, for the camera model. They are loaded at runtime rather
 * than bundled: only phones that use the model download them (the WASM file is about 29 MB).
 */
function onnxRuntime(): Plugin {
  // The WebGPU bundle, with the WASM build it loads for its CPU fallback.
  const files = [
    "ort.webgpu.bundle.min.mjs",
    "ort-wasm-simd-threaded.asyncify.mjs",
    "ort-wasm-simd-threaded.asyncify.wasm",
  ];
  const dir = dirname(createRequire(import.meta.url).resolve("onnxruntime-web"));
  for (const f of files) if (!existsSync(join(dir, f))) throw new Error(`onnxruntime-web has no ${f} in ${dir}`);
  return {
    name: "knurl-onnxruntime",
    configureServer(server) {
      server.middlewares.use("/ort/", (req, res, next) => {
        const file = (req.url ?? "").replace(/^\//, "").split("?")[0]!;
        if (!files.includes(file)) return next();
        res.setHeader("Content-Type", file.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        createReadStream(join(dir, file)).pipe(res);
      });
    },
    writeBundle(options) {
      const out = join(options.dir!, "ort");
      mkdirSync(out, { recursive: true });
      for (const f of files) copyFileSync(join(dir, f), join(out, f));
    },
  };
}
export default defineConfig({
  define: { __KNURL_VERSION__: JSON.stringify(version()) },
  plugins: [
    react(),
    onnxRuntime(),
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
        // Only for the camera model, and large: fetched when used, never precached.
        globIgnores: ["ort/**", "models/**"],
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
