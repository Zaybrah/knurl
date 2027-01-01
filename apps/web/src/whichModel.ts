import manifest from "@knurl/detector-onnx/model.json";
import { savedKey } from "./training/phone";
import { TRIAL } from "./trialModel";

/** A model that counts the darts. `sha256`: for one that comes from somewhere else than the build. */
export interface Model {
  file: string;
  url: string;
  sha256?: string;
}
export const USUAL: Model = { file: manifest.file, url: `/models/${manifest.file}` };
const TRIAL_MS = 7 * 24 * 3_600_000;
const KEY = "knurl.modelTrial";

/**
 * `failed`: why this page uses the usual one after all. "download": it tries again the next time. "start": it doesn't, but
 * goes on saying so.
 */
export interface Trial {
  until: number;
  failed?: "download" | "start";
}

function savedTrial(): Trial | null {
  if (!TRIAL) return null;
  try {
    const phone = savedKey();
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Trial> | null;
    // Only a phone that the owner knows. And not for longer than a week, also when its clock was wrong.
    if (!phone || phone.visitor || typeof saved?.until !== "number") return null;
    const left = saved.until - Date.now();
    if (left <= 0 || left > TRIAL_MS) return null;
    return { until: saved.until, ...(saved.failed === "start" && { failed: "start" }) };
  } catch {
    return null;
  }
}
const save = (trial: Trial | null) => {
  try {
    if (trial) localStorage.setItem(KEY, JSON.stringify(trial));
    else localStorage.removeItem(KEY);
  } catch {
    // Then it's the usual one the next time.
  }
};

/** Somebody said yes to it. For a page that has no model yet: one that runs stays as it is until the page loads again. */
export const startTrial = () => save({ until: Date.now() + TRIAL_MS });
export const endTrial = () => save(null);
/** What the next page that opens does. */
export const nextTrial = savedTrial;

const listeners = new Set<() => void>();
export const subscribeTrial = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
/** Decided when the camera first needs to know, and then it stays so in this page, also in another room. */
let trial: Trial | null | undefined;
export function currentTrial(): Trial | null {
  if (trial === undefined) {
    trial = savedTrial();
    // Otherwise the next trial would begin by itself on a phone that had this one.
    if (!TRIAL) endTrial();
  }
  return trial;
}
/** One from before the usual one, that this page goes on with because it can't get that. */
let before: Model | null = null;
/** The model that runs, or that is about to. */
export const currentModel = (): Model => {
  const now = currentTrial();
  return before ?? (TRIAL && now && !now.failed ? TRIAL : USUAL);
};
/** Null: the usual one is there after all. The next page that opens always looks for that first. */
export function goOnWith(model: Model | null): void {
  before = model;
  for (const listener of listeners) listener();
}
/** From now on this page uses the usual one. */
export function trialFailed(failed: NonNullable<Trial["failed"]>): void {
  const now = currentTrial();
  if (!now) return;
  trial = { ...now, failed };
  if (failed === "start") save(trial);
  for (const listener of listeners) listener();
}
/** Somebody has read that it failed, and doesn't want it any more. The usual one runs already. */
export function stopFailedTrial(): void {
  if (!currentTrial()?.failed) return;
  endTrial();
  trial = null;
  for (const listener of listeners) listener();
}

/** Whether this server has the file. Then its owner can ask a phone to try it. */
export const trialIsThere = async (): Promise<boolean> =>
  TRIAL !== null &&
  fetch(TRIAL.url, { method: "HEAD", cache: "no-store" }).then(
    (res) => res.ok && !(res.headers.get("content-type") ?? "").includes("text/html"),
    () => false,
  );
