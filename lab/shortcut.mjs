// Puts a finished copy of the Lab in its own folder, with a file to double-click that starts it and opens the page. It
// doesn't need the repository any more, so it keeps working while people work on that. Run it again for a newer version.
// usage: node shortcut.mjs <the Lab's own folder>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const folder = process.argv[2] ?? process.env.KNURL_LAB;
if (!folder || !existsSync(join(folder, "settings.json"))) {
  console.error("Say which folder has the Lab's settings.json: node shortcut.mjs <folder>");
  process.exit(1);
}
// While it is on, its page and its server would be of two versions.
const isOn = await fetch(`http://127.0.0.1:${process.env.PORT ?? 8450}/`).then(
  () => true,
  () => false,
);
if (isOn) {
  console.error("The Failure Explorer is on. Close its window and its tabs first.");
  process.exit(1);
}
execFileSync(process.execPath, ["build.mjs"], { cwd: import.meta.dirname, stdio: "inherit" });
const app = join(resolve(folder), "app");
rmSync(app, { recursive: true, force: true });
cpSync(join(import.meta.dirname, "dist"), app, { recursive: true });
const start = join(resolve(folder), "Failure Explorer.cmd");
writeFileSync(
  start,
  [
    "@echo off",
    "title Failure Explorer",
    'cd /d "%~dp0"',
    'set "KNURL_LAB=%~dp0."',
    "node app\\main.mjs --open",
    "if errorlevel 1 pause",
    "",
  ].join("\r\n"),
);
console.log(`Double-click this to start it: ${start}`);
