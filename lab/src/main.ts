import { readdirSync } from "node:fs";
import { join } from "node:path";
import { openLab } from "./lab";
import { type Asset, startServer } from "./server";
import { Store } from "./store";

/** build.mjs fills these in. */
declare const __DETECTOR__: string;
declare const __RULES__: string;

const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  wasm: "application/wasm",
};

/** Everything in the folder that build.mjs made. The names are read once, at the start. */
function assetsIn(folder: string): Map<string, Asset> {
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/"));
  const assets = files.flatMap((f): [string, Asset][] => {
    const type = TYPES[f.split(".").at(-1) as keyof typeof TYPES];
    return type ? [[f === "index.html" ? "/" : `/${f}`, { file: join(folder, f), type }]] : [];
  });
  return new Map(assets);
}

const port = Number(process.env.PORT ?? 8450);
const lab = openLab();
await startServer(
  lab,
  new Store(lab.folder, { detector: __DETECTOR__, rules: __RULES__ }),
  assetsIn(join(import.meta.dirname, "page")),
  port,
);
for (const s of lab.sets) console.log(`${s.name}: ${"refused" in s ? s.refused : `${s.source.turns.length} turns`}`);
console.log(`Open http://127.0.0.1:${port}/ on this computer`);
