/* global self */
// Imported into the generated service worker (vite.config.ts, workbox.importScripts).
// A new version takes over at once (skipWaiting + clientsClaim), but pages the previous version
// controlled keep running their old code until they load again, and versions before this script
// never reloaded themselves. So when this version replaces an older one, reload the open pages into it.

// Only an update has an active worker at install time; a first visit is already up to date.
let replacesOlder = false;
self.addEventListener("install", () => {
  replacesOlder = self.registration.active !== null;
});

self.addEventListener("activate", (event) => {
  if (!replacesOlder) return;
  const claimed = self.clients.claim();
  event.waitUntil(claimed);
  // Not inside waitUntil: each page's reload request waits for this worker to finish activating.
  claimed
    .then(() => self.clients.matchAll({ type: "window" }))
    .then((pages) => pages.forEach((page) => page.navigate(page.url).catch(() => undefined)));
});
