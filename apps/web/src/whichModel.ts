import manifest from "@knurl/detector-onnx/model.json";
import { savedKey } from "./training/phone";

/** A model that counts the darts. `sha256`: for one that comes from somewhere else than the build. */
export interface Model {
  file: string;
  url: string;
  sha256?: string;
}
export const USUAL: Model = { file: manifest.file, url: `/models/${manifest.file}` };
/**
 * A trial, for a phone that the owner of the server asks for it: see docs/model-credits.md. Most servers don't have it.
 * With another one here, a phone that tries the one before goes on with this, and its week begins again. A link doesn't
 * name it, so it also gives the newest.
 */
export const TRIAL: Model = {
  file: "knurl-darts-0.0.70.onnx",
  url: "/models/knurl-darts-0.0.70.onnx",
  sha256: "153482f73060844b5c38f2a863914d75a46c7541d494e01179569c8dbec49327",
};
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
  try {
    const phone = savedKey();
    // `file`: which model it was. Without it, it is from before this was kept.
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as (Partial<Trial> & { file?: string }) | null;
    // Only a phone that the owner knows. And not for longer than a week, also when its clock was wrong.
    if (!phone || phone.visitor || typeof saved?.until !== "number") return null;
    const left = saved.until - Date.now();
    if (left <= 0 || left > TRIAL_MS) return null;
    if (saved.file !== TRIAL.file) return { until: Date.now() + TRIAL_MS };
    return { until: saved.until, ...(saved.failed === "start" && { failed: "start" }) };
  } catch {
    return null;
  }
}
const save = (trial: Trial | null) => {
  try {
    if (trial) localStorage.setItem(KEY, JSON.stringify({ ...trial, file: TRIAL.file }));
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
    // Of the one before this its week begins now, and not again at each opening.
    if (trial) save(trial);
  }
  return trial;
}
/** The model that runs, or that is about to. */
export const currentModel = (): Model => {
  const now = currentTrial();
  return now && !now.failed ? TRIAL : USUAL;
};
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
export const trialIsThere = (): Promise<boolean> =>
  fetch(TRIAL.url, { method: "HEAD", cache: "no-store" }).then(
    (res) => res.ok && !(res.headers.get("content-type") ?? "").includes("text/html"),
    () => false,
  );
