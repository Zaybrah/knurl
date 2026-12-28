#!/usr/bin/env node
// Download the models named in model.json (counts the darts) and check-20.json (checks which number is the 20), and
// verify their SHA-256.
//
//   node scripts/fetch-model.mjs --out <dir>                       download from the release URLs
//   node scripts/fetch-model.mjs --out <dir> --from <f> --from <g>  copy local files instead (offline/self-host)
//
// Writes <dir>/<file> for each (versioned names). Skips the download when a file is already there with the right hash.
// Exits non-zero on a hash mismatch, so a build fails instead of serving a corrupted or swapped model. A local file is
// known by its hash, so its name doesn't matter.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const manifests = ["model.json", "check-20.json"].map((name) =>
  JSON.parse(readFileSync(join(here, "..", name), "utf8")),
);
const all = (name) =>
  process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]] : []));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Puts the file in its place, or fails without leaving anything under the released name. */
async function place(manifest, outDir, get) {
  const target = join(outDir, manifest.file);
  const about = `${manifest.name} ${manifest.version}`;
  if (existsSync(target)) {
    if (sha256(readFileSync(target)) === manifest.sha256) return console.log(`${target} is up to date (${about})`);
    // never leave a wrong file under the released name, even if a caller ignores the exit code
    rmSync(target, { force: true });
  }
  const tmp = `${target}.download`;
  await get(tmp);
  const got = sha256(readFileSync(tmp));
  if (got !== manifest.sha256) {
    rmSync(tmp, { force: true });
    throw new Error(`SHA-256 mismatch for ${manifest.file}: expected ${manifest.sha256}, got ${got}`);
  }
  renameSync(tmp, target);
  console.log(`wrote ${target} (${about}, sha256 ${got})`);
}

async function main() {
  const outDir = resolve(all("out")[0] ?? "models");
  mkdirSync(outDir, { recursive: true });
  const from = all("from");
  if (from.length === 0) {
    for (const m of manifests)
      await place(m, outDir, async (tmp) => {
        console.log(`downloading ${m.url}`);
        const res = await fetch(m.url, { redirect: "follow" });
        if (!res.ok) throw new Error(`download failed: HTTP ${res.status} ${res.statusText}`);
        writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      });
    return;
  }
  for (const file of from) {
    if (!existsSync(file)) throw new Error(`--from file not found: ${file}`);
    const got = sha256(readFileSync(file));
    const m = manifests.find((m) => m.sha256 === got);
    if (!m)
      throw new Error(`SHA-256 mismatch: ${file} (${got}) is neither ${manifests.map((m) => m.file).join(" nor ")}`);
    await place(m, outDir, (tmp) => copyFileSync(file, tmp));
  }
  const missing = manifests.filter((m) => !existsSync(join(outDir, m.file))).map((m) => m.file);
  if (missing.length > 0) console.log(`still missing: ${missing.join(", ")}`);
}

// exitCode instead of process.exit(): exiting while fetch handles close trips a libuv assertion on Windows
await main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
