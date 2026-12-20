#!/usr/bin/env node
// Download the Knurl detection model named in model.json and verify its SHA-256.
//
//   node scripts/fetch-model.mjs --out <dir>             download from the release URL
//   node scripts/fetch-model.mjs --out <dir> --from <f>  copy a local file instead (offline/self-host)
//
// Writes <dir>/<file> (versioned name from model.json). Skips the download when the file is
// already there with the right hash. Exits non-zero on a hash mismatch, so a build fails
// instead of serving a corrupted or swapped model.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, "..", "model.json"), "utf8"));
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function main() {
  const outDir = resolve(arg("out") ?? "models");
  const target = join(outDir, manifest.file);
  if (!/^[0-9a-f]{64}$/.test(manifest.sha256)) {
    console.error(`model.json has no valid sha256 yet (${manifest.sha256}); the model is not released.`);
    return 1;
  }
  mkdirSync(outDir, { recursive: true });
  if (existsSync(target)) {
    if (sha256(readFileSync(target)) === manifest.sha256) {
      console.log(`${target} is up to date (${manifest.name} ${manifest.version})`);
      return 0;
    }
    // never leave a wrong file under the released name, even if a caller ignores the exit code
    rmSync(target, { force: true });
  }
  const tmp = `${target}.download`;
  const from = arg("from");
  if (from) {
    if (!existsSync(from)) {
      console.error(`--from file not found: ${from}`);
      return 1;
    }
    copyFileSync(from, tmp);
  } else {
    console.log(`downloading ${manifest.url}`);
    const res = await fetch(manifest.url, { redirect: "follow" });
    if (!res.ok) {
      console.error(`download failed: HTTP ${res.status} ${res.statusText}`);
      return 1;
    }
    writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  }
  const got = sha256(readFileSync(tmp));
  if (got !== manifest.sha256) {
    rmSync(tmp, { force: true });
    console.error(`SHA-256 mismatch for ${manifest.file}: expected ${manifest.sha256}, got ${got}`);
    return 1;
  }
  renameSync(tmp, target);
  console.log(`wrote ${target} (${manifest.name} ${manifest.version}, sha256 ${got})`);
  return 0;
}

// exitCode instead of process.exit(): exiting while fetch handles close trips a libuv assertion on Windows
process.exitCode = await main();
