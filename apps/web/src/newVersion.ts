import { useSyncExternalStore } from "react";

/** So long the camera waits for the browser to know whether there is a new version. */
const LOOK_MS = 2000;
/** So long in all when there is one. It took 3.7 seconds to take over on a PC, and then the page loads again. */
const INSTALL_MS = 8000;

let isUpdating = false;
const listeners = new Set<() => void>();
const says = (updating: boolean) => {
  isUpdating = updating;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const updatingNow = (): boolean => isUpdating;
/** Whether the camera waits because a new version is being installed. Not while the browser still looks for one. */
export const useUpdating = (): boolean => useSyncExternalStore(subscribe, updatingNow, updatingNow);

const after = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));
/** The new version couldn't be installed, for example because the connection went. */
const failed = (worker: ServiceWorker) =>
  new Promise<void>((resolve) => {
    const look = () => worker.state === "redundant" && resolve();
    worker.addEventListener("statechange", look);
    look();
  });

/**
 * After an update of Knurl the old page still opens first, and the new version loads it again a few seconds later (see
 * public/sw-reload.js). The models would start twice then, right after each other, and that takes the most memory of all.
 * So this waits until the browser knows whether there is a new version. When there is one, the page goes meanwhile.
 */
export async function newVersionFirst(workers = navigator.serviceWorker as ServiceWorkerContainer | undefined) {
  // Nothing from an older version is running.
  if (!workers?.controller) return;
  const late = after(INSTALL_MS);
  const look = async () => {
    const registration = await workers.getRegistration();
    await registration?.update();
    return registration?.installing ?? registration?.waiting ?? null;
  };
  const worker = await Promise.race([look().catch(() => null), after(LOOK_MS)]);
  if (!worker) return;
  says(true);
  await Promise.race([failed(worker), late]);
  says(false);
}
