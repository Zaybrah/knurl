/* global self, caches */
// Imported into the generated service worker (vite.config.ts, workbox.importScripts).
// ONNX Runtime's files are large and never change, so the server lets browsers keep them for a year. Not every browser does:
// an iPhone downloaded them each time that the camera page was opened. Then they are kept here, where that phone does keep
// them. A browser that keeps them itself gets no copy here: Chromium keeps its compiled copy with them, and starts faster.
// Each step may fail or never answer, and then the file is simply downloaded.
// A copy is only used when it is exactly as large as the build says (ort-sizes.js, from vite.config.ts). When it doesn't work
// after all the page deletes it (doubtRuntime in src/onnxRuntime.ts, which knows this name too).
// A phone has no memory to spare when the camera starts, so no copies are made here. (WebKit does give a file in one piece.)
const KEPT_FILES = "knurl-onnx-runtime";
const ANSWER_MS = 5000;
/** A newer service worker can't take over while this one is busy. */
const KEEP_MS = 120_000;

const inTime = (work, ms = ANSWER_MS) =>
  Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(null), ms))]).catch(() => null);
const onlyKept = (url) => fetch(url, { cache: "only-if-cached", mode: "same-origin" }).catch(() => null);
/** Safari downloads it then after all, and that looks the same. So this first asks for something that can't be there. */
let asksServer = false;
async function alwaysAsks(url) {
  asksServer ||= (await onlyKept(new URL(`/sw-files.js?${Math.random()}`, url).href)) !== null;
  return asksServer;
}
/** What the browser kept by itself. */
async function ownCopy(url) {
  if (await alwaysAsks(url)) return null;
  const file = await onlyKept(url);
  return file?.ok ? file : null;
}

const sizeOf = (url) => self.KNURL_ORT_SIZES[new URL(url).pathname.split("/").at(-1)];
/** Holds on to none of the pieces. */
async function sizeIn(file) {
  const reader = file.body.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return size;
    size += value.byteLength;
  }
}

/** Our copy, if all of it is there. */
async function keptCopy(url) {
  const kept = await caches.open(KEPT_FILES);
  const file = await kept.match(url);
  if (!file) return null;
  if ((await sizeIn(file)) === sizeOf(url)) return (await kept.match(url)) ?? null;
  await kept.delete(url);
  return null;
}

async function keepCopy(url, download) {
  let file = download;
  // Only a browser that can say what it kept: that is known once it has all of it.
  if ((await inTime(alwaysAsks(url))) === false) {
    const bytes = await download.arrayBuffer();
    const own = await inTime(ownCopy(url));
    if (own) return void own.body?.cancel();
    file = new Response(bytes, download);
  }
  const kept = await caches.open(KEPT_FILES);
  // Those of another version of ONNX Runtime.
  const folder = new URL(".", url).href;
  for (const { url: old } of await kept.keys()) if (!old.startsWith(folder)) await kept.delete(old);
  await kept.put(url, file);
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
      if (file.ok) event.waitUntil(inTime(keepCopy(url.href, file.clone()), KEEP_MS));
      return file;
    })(),
  );
});
