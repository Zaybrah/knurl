// Bundles the page and the server into dist/, with the files of ONNX Runtime that the camera page uses as well.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync } from "node:fs";

const ORT = [
  "ort.webgpu.bundle.min.mjs",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm",
];
const ortFile = (f) => `node_modules/onnxruntime-web/dist/${f}`;
const shared = { bundle: true, format: "esm", logLevel: "warning" };

/** Of the code itself, with everything that it uses: another comment or layout is the same version. */
async function versionOf(entry, more = []) {
  const { outputFiles } = await build({
    ...shared,
    entryPoints: [entry],
    minify: true,
    write: false,
    target: "es2023",
  });
  const hash = createHash("sha256");
  for (const data of [outputFiles[0].contents, ...more]) hash.update(data);
  return hash.digest("hex").slice(0, 12);
}

mkdirSync("dist/page/ort", { recursive: true });
for (const f of ORT) cpSync(ortFile(f), `dist/page/ort/${f}`);
cpSync("page/index.html", "dist/page/index.html");
const define = {
  __DETECTOR__: JSON.stringify(
    await versionOf(
      "page/see.ts",
      ORT.map((f) => readFileSync(ortFile(f))),
    ),
  ),
  __RULES__: JSON.stringify(await versionOf("src/judge.ts")),
};
await build({
  ...shared,
  entryPoints: ["page/page.tsx"],
  outfile: "dist/page/page.js",
  target: "es2023",
  jsx: "automatic",
  minify: true,
  define: { ...define, "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "file" },
});
await build({
  ...shared,
  entryPoints: ["src/main.ts"],
  platform: "node",
  target: "node24",
  outfile: "dist/main.mjs",
  define,
});
console.log(`detector ${define.__DETECTOR__}, rules ${define.__RULES__}`);
