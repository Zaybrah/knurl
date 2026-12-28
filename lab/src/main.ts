import { spawn } from "node:child_process";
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
  woff2: "font/woff2",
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

/** In the browser that people use. */
function openInBrowser(url: string): void {
  const [command, ...args]: [string, ...string[]] =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => console.log(`Open ${url}`));
}

const port = Number(process.env.PORT ?? 8450);
const url = `http://127.0.0.1:${port}/`;
const opens = process.argv.includes("--open");

try {
  console.log("Reading the photos");
  const lab = openLab();
  const store = new Store(lab.folder, { detector: __DETECTOR__, rules: __RULES__ });
  await startServer(lab, store, assetsIn(join(import.meta.dirname, "page")), port);
  for (const s of lab.sets) console.log(`${s.name}: ${"refused" in s ? s.refused : `${s.source.turns.length} turns`}`);
  console.log(`\nThe Failure Explorer is at ${url}\nClose this window to stop it.`);
  if (opens) openInBrowser(url);
} catch (e) {
  // It runs already: then only the page is needed.
  if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || !opens) throw e;
  console.log("The Failure Explorer is on already.");
  openInBrowser(url);
}
