/**
 * Reloads into the newest deployed version. A plain reload could be answered from the service worker's
 * cache with the old app, so first ask for the new service worker: once it takes over it reloads this
 * page itself (public/sw-reload.js). Without a new one, reload at once.
 */
export async function reloadToLatest(timeoutMs = 10_000): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (reg) {
    const takenOver = new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true }),
    );
    await reg.update().catch(() => undefined);
    if (reg.installing || reg.waiting) {
      await Promise.race([takenOver, new Promise((r) => setTimeout(r, timeoutMs))]);
    }
  }
  location.reload();
}
