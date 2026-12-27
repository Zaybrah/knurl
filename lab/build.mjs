// Bundles the page and the server into dist/, with the files of ONNX Runtime that the camera page uses as well.
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

mkdirSync("dist/page/ort", { recursive: true });
for (const f of [
  "ort.webgpu.bundle.min.mjs",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm",
])
  cpSync(`node_modules/onnxruntime-web/dist/${f}`, `dist/page/ort/${f}`);
for (const f of ["index.html", "page.css"]) cpSync(`page/${f}`, `dist/page/${f}`);
const shared = { bundle: true, format: "esm", logLevel: "warning" };
await build({ ...shared, entryPoints: ["page/page.ts"], target: "es2023", outfile: "dist/page/page.js" });
await build({ ...shared, entryPoints: ["src/main.ts"], platform: "node", target: "node24", outfile: "dist/main.mjs" });
