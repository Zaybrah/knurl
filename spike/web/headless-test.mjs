/* global window, document */
// Headless checks of the test page with Playwright's Chromium.
//   node headless-test.mjs bench  [--ep wasm|webgpu] [--throttle 4] [--n 200]
//   node headless-test.mjs image  --file <sample file name> --shot out.png
//   node headless-test.mjs camera --video <fake_camera.mjpeg> --seconds 10 --shot out.png
import { chromium } from "playwright-core";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const mode = process.argv[2];
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const base = arg("url", "https://localhost:8443/");

function findChromium() {
  const root = join(process.env.LOCALAPPDATA ?? "", "ms-playwright");
  const dirs = readdirSync(root)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const d of dirs)
    for (const sub of ["chrome-win64", "chrome-win"]) {
      const p = join(root, d, sub, "chrome.exe");
      if (existsSync(p)) return p;
    }
  throw new Error("no Playwright Chromium found");
}

const args = ["--ignore-certificate-errors", "--enable-unsafe-webgpu", "--use-fake-ui-for-media-stream"];
if (mode === "camera")
  args.push("--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${arg("video")}`);
const browser = await chromium.launch({ executablePath: findChromium(), headless: arg("headed") ? false : true, args });
const page = await browser.newPage({ viewport: { width: 1000, height: 1100 }, ignoreHTTPSErrors: true });
page.on("console", (m) => {
  if (m.type() === "error") console.log("console error:", m.text());
});
const throttle = Number(arg("throttle", 1));
if (throttle > 1) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
}
const ep = arg("ep");
const q = new URLSearchParams();
if (ep) q.set("ep", ep);
if (arg("model")) q.set("model", arg("model"));
if (arg("size")) q.set("size", arg("size"));
let result;
if (mode === "bench") {
  q.set("bench", arg("n", "200"));
  const t = Date.now();
  await page.goto(`${base}?${q}`);
  await page.waitForFunction(
    () => window.__bench || /^Error/.test(document.getElementById("status").textContent),
    null,
    { timeout: 30 * 60_000, polling: 1000 },
  );
  result = {
    ...(await page.evaluate(() => window.__bench)),
    throttle,
    wallSeconds: (Date.now() - t) / 1000,
    backendLabel: await page.textContent("#backend"),
  };
} else if (mode === "image") {
  q.set("image", `/samples/${arg("file")}`);
  await page.goto(`${base}?${q}`);
  await page.waitForFunction(() => window.__result !== undefined, null, { timeout: 120_000 });
  result = await page.evaluate(() => ({
    boardFound: window.__result.boardFound,
    darts: window.__result.darts.map((d) => d.segment),
    ms: window.__result.totalMs,
  }));
} else if (mode === "camera") {
  q.set("autostart", "1");
  await page.goto(`${base}?${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForTimeout(Number(arg("seconds", 10)) * 1000);
  result = await page.evaluate(() => ({
    status: document.getElementById("status").textContent,
    log: JSON.parse(localStorage.getItem("knurl-detection-log-v1") ?? "[]").map((e) => ({
      visit: e.visit,
      detected: e.detected,
      conf: +e.confidence.toFixed(2),
      triggerToScoreMs: e.triggerToScoreMs && Math.round(e.triggerToScoreMs),
      settleMs: e.settleMs && Math.round(e.settleMs),
      inferenceMs: e.inferenceMs && Math.round(e.inferenceMs),
    })),
  }));
}
if (arg("shot")) await page.screenshot({ path: arg("shot"), fullPage: true });
result.status ??= await page.textContent("#status");
console.log(JSON.stringify(result, null, 1));
await browser.close();
