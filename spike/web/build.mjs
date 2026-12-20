// Bundle the test page into dist/ and copy the ONNX Runtime WASM files next to it.
import { build } from "esbuild";
import { cpSync, mkdirSync, readdirSync } from "node:fs";

const ortDist = "node_modules/onnxruntime-web/dist";
mkdirSync("dist/ort", { recursive: true });
for (const f of readdirSync(ortDist)) {
  // the runtime picks one variant (plain, jsep, asyncify, jspi) at load time
  if (/^ort-wasm-simd-threaded(\.\w+)?\.(wasm|mjs)$/.test(f)) cpSync(`${ortDist}/${f}`, `dist/ort/${f}`);
}
cpSync("index.html", "dist/index.html");
await build({
  entryPoints: ["app.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: "dist/app.js",
  sourcemap: true,
  external: ["*.wasm"],
  logLevel: "info",
});
