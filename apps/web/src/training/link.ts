import { emptyWaiting, leavingKey, saveKey, savedKey, saveLeaving, type TrainingKey } from "./phone";
import { askTraining, TrainingError } from "./trainingApi";

/** Where the page of a phone that is turned on with a link is. */
export const PHONE_PAGE = "/training/phone";
/** What is behind the # goes to no server, and so into no log. */
export const linkUrl = (token: string) => `${location.origin}${PHONE_PAGE}#${token}`;
export const tokenIn = (hash: string): string | null => (/^#[\w-]{20,100}$/.test(hash) ? hash.slice(1) : null);

/**
 * Phones don't send their camera log yet, and the page of a phone with a link says that they do. So until then nobody can
 * make one on the page. A test sets it in the page before that loads. No address or setting does that.
 */
const LINKS_ARE_READY = false;
export const showsLinks = (): boolean =>
  LINKS_ARE_READY || (globalThis as { knurlLinks?: boolean }).knurlLinks === true;

/** The browser inside another app, as far as it says so. What is kept there isn't in the browser that people play in. */
export const isInsideApp = (browser: string): boolean =>
  /WhatsApp|FBAN|FBAV|FB_IAB|Instagram|Snapchat|Telegram|LinkedInApp|Twitter|; wv\)|GSA\//.test(browser);

const ASKED = "knurl.training.asked";

function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Why a phone couldn't be turned on. "nothing-kept": this browser saves nothing, and the link wasn't used. */
export type LinkProblem = "gone" | "no-answer" | "too-many" | "nothing-kept" | "failed";
export class LinkError extends Error {
  constructor(readonly problem: LinkProblem) {
    super(`A link for a phone: ${problem}`);
  }
}

/** What to say when a yes didn't work. */
export function linkProblem(e: unknown, online: boolean): string {
  const problem = e instanceof LinkError ? e.problem : "failed";
  if (problem === "gone") return "This link doesn't work any more. Ask for a new one.";
  if (problem === "nothing-kept")
    return "This browser doesn't save anything, so this phone can't stay on. Turn off private browsing and try again.";
  if (problem === "too-many") return "Too many tries at once. Wait a minute and try again.";
  if (problem === "failed") return "That didn't work. Nothing was changed. Try again.";
  return online ? "The server didn't answer. Try again." : "No connection to the server. Try again.";
}

/**
 * Turns this phone on. It makes its own key and keeps that before it asks. So when the answer gets lost, also after a
 * reload, it asks again with the same key, and the server knows that it is the same phone.
 */
export async function turnOnByLink(token: string, allows: boolean): Promise<TrainingKey> {
  let key: string;
  let again: boolean;
  try {
    const asked = JSON.parse(localStorage.getItem(ASKED) ?? "null") as { token?: unknown; key?: unknown } | null;
    again = asked?.token === token && typeof asked.key === "string";
    key = again ? (asked!.key as string) : newKey();
    localStorage.setItem(ASKED, JSON.stringify({ token, key }));
    if (localStorage.getItem(ASKED) === null) throw new Error("nothing is kept");
  } catch {
    throw new LinkError("nothing-kept");
  }
  let answer: { id: number; deletes: number };
  try {
    answer = await askTraining({ link: token }, "POST", "/phones/link", { key, allows });
  } catch (e) {
    const { problem } = e instanceof TrainingError ? e : { problem: "failed" as const };
    if (problem === "gone") localStorage.removeItem(ASKED);
    throw new LinkError(
      problem === "gone" || problem === "too-many" ? problem : problem === "offline" ? "no-answer" : "failed",
    );
  }
  const next: TrainingKey = { id: answer.id, key, saving: true, deletes: answer.deletes };
  if (!saveKey(next)) throw new LinkError("nothing-kept");
  localStorage.removeItem(ASKED);
  // The server only takes a no from a repeat, because one can come in late. So a change of mind is said once more.
  if (again && allows) await sayAllows(key, true).catch(() => undefined);
  return next;
}

/** Whether what comes from this phone may be trained on. */
export const sayAllows = (key: string, allows: boolean) => askTraining({ key }, "PATCH", "/phone", { allows });

/** Stops on this phone. Without a connection its key just stays unused on the server. */
export async function stopPhone(key: string): Promise<void> {
  await askTraining({ key }, "DELETE", "/phone").catch(() => undefined);
  saveKey(null);
}

/** "unknown": the server doesn't know this phone any more, so nobody can say what is still there. */
export type Deleted = "deleted" | "deleted-with-copies" | "not-yet" | "unknown";

/**
 * Stops, and deletes all of this phone. It is off at once. When the server can't be reached the key is kept, only to try
 * this again.
 */
export async function deleteAndStop(): Promise<Deleted> {
  const mine = savedKey();
  if (mine) {
    saveLeaving({ key: mine.key });
    saveKey(null);
    await emptyWaiting().catch(() => undefined);
  }
  const leaving = leavingKey();
  if (!leaving) return "unknown";
  let { copies } = leaving;
  try {
    if (copies === undefined) {
      const lost = leaving.asked === true;
      saveLeaving({ key: leaving.key, asked: true });
      const { downloaded } = await askTraining<{ downloaded?: boolean }>(
        { key: leaving.key },
        "DELETE",
        "/phone/pictures",
      );
      // When the first answer got lost there is nothing left there to know it from.
      copies = lost || downloaded !== false;
      saveLeaving({ key: leaving.key, copies });
    }
    await askTraining({ key: leaving.key }, "DELETE", "/phone");
  } catch (e) {
    // It was removed there before all of it was deleted here, or the answer to the last question got lost.
    if (!(e instanceof TrainingError) || e.problem !== "code") return "not-yet";
  }
  saveLeaving(null);
  return copies === undefined ? "unknown" : copies ? "deleted-with-copies" : "deleted";
}
