/* global self, caches */
// Imported into the generated service worker (vite.config.ts, workbox.importScripts).
// ONNX Runtime's files are large and never change, so the server lets browsers keep them for a year. Not every browser does:
// an iPhone downloaded them each time that the camera page was opened. Then they are kept here, where that phone does keep
// them. A browser that keeps them itself gets no copy here: Chromium keeps its compiled copy with them, and starts faster.
// Each step may fail or never answer, and then the file is simply downloaded.
const KEPT_FILES = "knurl-onnx-runtime";
const SUM = "x-knurl-sha256";
const ANSWER_MS = 5000;

const inTime = (work) =>
  Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(null), ANSWER_MS))]).catch(() => null);
const sumOf = async (bytes) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
const onlyKept = (url) => fetch(url, { cache: "only-if-cached", mode: "same-origin" }).catch(() => null);
/** Safari downloads it then after all, and that looks the same. So this first asks for something that can't be there. */
let asksServer = false;
/** What the browser kept by itself. */
async function ownCopy(url) {
  asksServer ||= (await onlyKept(new URL(`/sw-files.js?${Math.random()}`, url).href)) !== null;
  if (asksServer) return null;
  const file = await onlyKept(url);
  return file?.ok ? file : null;
}

/** Our copy, if it is still what was downloaded. */
async function keptCopy(url) {
  const kept = await caches.open(KEPT_FILES);
  const file = await kept.match(url);
  if (!file) return null;
  const bytes = await file.arrayBuffer();
  if ((await sumOf(bytes)) === file.headers.get(SUM)) return new Response(bytes, { headers: file.headers });
  await kept.delete(url);
  return null;
}

async function keepCopy(url, file) {
  const bytes = await file.arrayBuffer();
  const own = await ownCopy(url);
  if (own) return void own.body?.cancel();
  const kept = await caches.open(KEPT_FILES);
  // Those of another version of ONNX Runtime.
  const folder = new URL(".", url).href;
  for (const { url: old } of await kept.keys()) if (!old.startsWith(folder)) await kept.delete(old);
  const headers = { "content-type": file.headers.get("content-type") ?? "", [SUM]: await sumOf(bytes) };
  await kept.put(url, new Response(bytes, { headers }));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith("/ort/")) return;
  event.respondWith(
    (async () => {
      // Ours first: Safari asks the network for its own copy, and with Wi-Fi that has no internet that never ends.
      const there = (await inTime(keptCopy(url.href))) ?? (await inTime(ownCopy(url.href)));
      if (there) return there;
      const file = await fetch(url.href);
      if (file.ok) event.waitUntil(keepCopy(url.href, file.clone()).catch(() => undefined));
      return file;
    })(),
  );
});
