import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

/*
 * Checks the upgrade path for a page that is open during a deploy, with real builds of both versions:
 * a TV on the old build with a game in progress, then the server swapped to the new build on the same
 * port and database. The old TV must show the reload notice instead of stale scores, and one reload must
 * land on the new build.
 *
 *   OLD_DIR=<checkout of the old version, built> node apps/web/scripts/upgrade-check.mjs
 *
 * NEW_DIR defaults to this checkout (build it first). SHOTS=<dir> saves screenshots. Run from apps/web.
 */
const PORT = Number(process.env.PORT ?? 18800);
const BASE = `http://localhost:${PORT}`;
const TMP = join(tmpdir(), "knurl-upgrade");
const SHOTS = process.env.SHOTS;
const shot = (page, name) => (SHOTS ? page.screenshot({ path: join(SHOTS, name) }) : Promise.resolve());
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
if (!process.env.OLD_DIR) throw new Error("Set OLD_DIR to a built checkout of the old version");
const V0 = resolve(process.env.OLD_DIR);
const V1 = resolve(process.env.NEW_DIR ?? "../..");
const bundle = (dir) => /assets\/index-[^"]+\.js/.exec(readFileSync(join(dir, "apps/web/dist/index.html"), "utf8"))[0];
const v0Bundle = bundle(V0),
  v1Bundle = bundle(V1);
console.log("bundles", { v0Bundle, v1Bundle });
// Each build speaks the protocol its own checkout defines, so this script needs no edit for the next bump.
const protocolOf = (dir) => {
  const m = /export const PROTOCOL_VERSION = (\d+)/.exec(
    readFileSync(join(dir, "packages/protocol/src/schemas.ts"), "utf8"),
  );
  if (!m) throw new Error(`No PROTOCOL_VERSION in ${dir}`);
  return Number(m[1]);
};
const OLD_PROTOCOL = protocolOf(V0),
  NEW_PROTOCOL = protocolOf(V1);
console.log("protocols", { old: OLD_PROTOCOL, new: NEW_PROTOCOL });
if (OLD_PROTOCOL === NEW_PROTOCOL) throw new Error("Both builds speak the same protocol: nothing to check");

function server(dir) {
  const p = spawn("node", [join(dir, "apps/server/dist/main.js")], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      DATABASE_PATH: join(TMP, "knurl.db"),
      PUBLIC_DIR: join(dir, "apps/web/dist"),
      LOG_LEVEL: "warn",
      TRUST_PROXY: "false",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  return p;
}
async function healthy() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server did not start");
}
function ws(protocol, room, commands) {
  return new Promise((resolve, reject) => {
    const s = new WebSocket(`ws://localhost:${PORT}/ws`);
    let last = null;
    s.onopen = () => {
      s.send(JSON.stringify({ type: "hello", protocol, room, role: "remote" }));
      for (const c of commands) s.send(JSON.stringify(c));
      setTimeout(() => {
        s.close();
        resolve(last);
      }, 800);
    };
    s.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "state") last = m;
    };
    s.onerror = reject;
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srvRef = null;
setTimeout(() => {
  console.log("watchdog: giving up");
  srvRef?.kill();
  process.exit(2);
}, 150_000).unref();
const bundleOf = (page) =>
  page
    .locator('script[type="module"]')
    .first()
    .getAttribute("src", { timeout: 2000 })
    .catch(() => null);

let srv = server(V0);
srvRef = srv;
await healthy();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const tv = await ctx.newPage();
await tv.goto(BASE + "/");
await tv.getByRole("button", { name: "Create a room" }).click();
await tv.waitForURL(/\/r\/[A-Z0-9]+\/scoreboard$/);
const room = /\/r\/([A-Z0-9]+)\//.exec(tv.url())[1];
await tv.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
// A game in progress on the old build: Ann 180 and darts out, Bob 80.
const T20 = { type: "throw", dart: { segment: "T20" } };
await ws(OLD_PROTOCOL, room, [
  { type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501 } },
  T20,
  T20,
  T20,
  { type: "takeout" },
  T20,
  { type: "throw", dart: { segment: "S20" } },
]);
await tv.getByText("321").first().waitFor();
const tvBundle0 = await bundleOf(tv);
console.log("before deploy:", {
  room,
  tvBundle: tvBundle0,
  controlled: await tv.evaluate(() => !!navigator.serviceWorker.controller),
});
await shot(tv, "upgrade-1-v0-before.png");

// Deploy: the same port and database, now this branch.
srv.kill();
await sleep(500);
srv = server(V1);
srvRef = srv;
await healthy();
const live = await ws(NEW_PROTOCOL, room, [{ type: "throw", dart: { segment: "S1" } }]);
console.log("live after deploy (new client):", live?.game?.summary.scores);

let notice = 0,
  stale = 0;
for (let i = 0; i < 30; i++) {
  await sleep(1000);
  const body = await tv
    .locator("body")
    .innerText({ timeout: 2000 })
    .catch(() => "");
  // Protocol 0 pages show the server's error text; later ones their own "Knurl was updated" screen.
  if (body.includes("Knurl was updated")) notice++;
  if (body.includes("321")) stale++;
}
console.log(`old TV over 30 s: reload notice visible in ${notice}/30 samples, old score 321 visible in ${stale}/30`);
await shot(tv, "upgrade-2-v0-after-deploy.png");

// One reload.
tv.on("framenavigated", (f) => {
  if (f === tv.mainFrame()) console.log(`  navigated: ${f.url()} at +${((Date.now() - t0) / 1000).toFixed(1)} s`);
});
const t0 = Date.now();
await tv.reload({ timeout: 15000 }).catch((e) => console.log("  reload:", e.message.split("\n")[0]));
let bundleNow = null;
for (let i = 0; i < 40; i++) {
  await sleep(500);
  bundleNow = await bundleOf(tv);
  if (bundleNow && bundleNow.includes(v1Bundle.replace("assets/", ""))) break;
}
const onV1 = !!bundleNow && bundleNow.includes(v1Bundle.replace("assets/", ""));
await sleep(1500);
const text = await tv
  .locator("body")
  .innerText({ timeout: 3000 })
  .catch(() => "");
console.log(
  `after one reload: bundle ${bundleNow} (v1: ${onV1}) after ${((Date.now() - t0) / 1000).toFixed(1)} s; game shown: ${text.includes("Ann") && text.includes("Bob")}; live score after the deploy (Bob 420) shown: ${text.includes("420")}`,
);
await shot(tv, "upgrade-3-after-one-reload.png");
await browser.close();
srv.kill();
const ok = onV1 && text.includes("420") && notice >= 25 && stale === 0;
console.log(ok ? "upgrade check passed" : "upgrade check FAILED");
process.exit(ok ? 0 : 1);
