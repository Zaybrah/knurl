/** A start of the camera isn't held up for longer than this. */
const WAIT_MS = 2000;

/**
 * After an update of Knurl the old page still opens first, and the new version loads it again a few seconds later (see
 * public/sw-reload.js). The models would start twice then, right after each other, and that takes the most memory of all.
 * So this waits until the browser knows whether there is a new version. When there is one, the page goes meanwhile.
 */
export async function newVersionFirst(workers = navigator.serviceWorker as ServiceWorkerContainer | undefined) {
  // Nothing from an older version is running.
  if (!workers?.controller) return;
  const look = async () => {
    const registration = await workers.getRegistration();
    await registration?.update();
    if (registration?.installing ?? registration?.waiting) await new Promise(() => undefined);
  };
  await Promise.race([look().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
}
