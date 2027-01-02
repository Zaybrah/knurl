import { execSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlib } from "node:zlib";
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
 * Serves ONNX Runtime's browser files at /ort/<its version>/, for the camera model. They are loaded at
 * runtime rather than bundled: only phones that use the model download them. The path changes only with
 * the ONNX Runtime version, so the server can let browsers cache it for good, across deploys. Each file
 * also gets a Brotli copy next to it, which the server sends to browsers that accept it: the largest WASM
 * file is 29 MB as is and about 5 MB compressed. A phone only downloads the build that it uses: see src/onnxRuntime.ts.
 */
function onnxRuntime(): { plugin: Plugin; dir: string } {
  // Of each build the bundle, and the WASM that it loads.
  const files = [
    ...["ort.webgpu.bundle.min.mjs", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"],
    ...["ort.jspi.bundle.min.mjs", "ort-wasm-simd-threaded.jspi.mjs", "ort-wasm-simd-threaded.jspi.wasm"],
    ...["ort.wasm.bundle.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"],
  ];
  const src = dirname(createRequire(import.meta.url).resolve("onnxruntime-web"));
  for (const f of files) if (!existsSync(join(src, f))) throw new Error(`onnxruntime-web has no ${f} in ${src}`);
  const { version } = JSON.parse(readFileSync(join(src, "..", "package.json"), "utf8")) as { version: string };
  const dir = `/ort/${version}/`;
  const plugin: Plugin = {
    name: "knurl-onnxruntime",
    configureServer(server) {
      server.middlewares.use(dir, (req, res, next) => {
        const file = (req.url ?? "").replace(/^\//, "").split("?")[0]!;
        if (!files.includes(file)) return next();
        res.setHeader("Content-Type", file.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        createReadStream(join(src, file)).pipe(res);
      });
    },
    writeBundle(options) {
      const out = join(options.dir!, dir);
      mkdirSync(out, { recursive: true });
      for (const f of files) {
        const data = readFileSync(join(src, f));
        writeFileSync(join(out, f), data);
        // Quality 9: 5.1 MB for the WASM in about 4 s; 11 saves 0.7 MB more but takes ten times as long.
        const br = brotliCompressSync(data, {
          params: { [zlib.BROTLI_PARAM_QUALITY]: 9, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length },
        });
        writeFileSync(join(out, `${f}.br`), br);
      }
      // For the service worker: see public/sw-files.js.
      const sizes = Object.fromEntries(files.map((f) => [f, statSync(join(src, f)).size]));
      writeFileSync(join(options.dir!, "ort-sizes.js"), `self.KNURL_ORT_SIZES = ${JSON.stringify(sizes)};\n`);
    },
  };
  return { plugin, dir };
}

const ort = onnxRuntime();
export default defineConfig({
  define: { __KNURL_VERSION__: JSON.stringify(version()), __KNURL_ORT_DIR__: JSON.stringify(ort.dir) },
  plugins: [
    react(),
    ort.plugin,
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
        importScripts: ["sw-reload.js", "ort-sizes.js", "sw-files.js"],
        // Only for the camera model, and large; and what only the owner of the server and their phones use. Fetched
        // when used, never precached. SendDarts and CameraTest are: right after an update the old page still opens first
        // and asks for its own file, which the server doesn't have any more.
        globIgnores: [
          ...["ort/**", "models/**", "assets/Training*", "assets/training*"],
          ...["assets/link-*", "assets/whyNot-*", "assets/onlyTests-*", "assets/SpeedTest*"],
          ...["assets/speedTest*", "assets/ComputerTest*", "assets/computer-*", "assets/trial-*"],
        ],
        navigateFallback: "/index.html",
        // The page at /speed-test has headers of its own (MORE_CORES in the server), and the one that is kept doesn't.
        navigateFallbackDenylist: [/^\/api\//, /^\/ws/, /^\/healthz/, /^\/speed-test/],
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
