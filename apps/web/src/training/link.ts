import type { Told } from "@knurl/protocol/training";
import {
  answered,
  emptyWaiting,
  isSendingDarts,
  offKey,
  saveKey,
  savedKey,
  saveOff,
  turnedOff,
  type OffKey,
  type TrainingKey,
} from "./phone";
import { askTraining, TrainingError } from "./trainingApi";

/** Where the page of a phone that is turned on with a link is. */
export const PHONE_PAGE = "/training/phone";
/** What is behind the # goes to no server, and so into no log. */
const TRIES = ".trial";
/** `tries`: the phone also tries another camera model (see whichModel.ts). */
export const linkUrl = (token: string, tries = false) =>
  `${location.origin}${PHONE_PAGE}#${token}${tries ? TRIES : ""}`;
export const tokenIn = (hash: string): string | null => /^#([\w-]{20,100})(\.trial)?$/.exec(hash)?.[1] ?? null;
export const triesIn = (hash: string): boolean => tokenIn(hash) !== null && hash.endsWith(TRIES);

const ASKED = "knurl.training.asked";
/** In the place of a link's token, for a visitor's phone. */
const WITHOUT_LINK = "none";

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
 * The key from when this phone was on before, or null. With it the server knows that it is the same phone, so that a
 * delete also reaches what it sent then. A delete that waits goes first: it may not be forgotten.
 */
async function keyFromBefore(): Promise<string | null> {
  const off = offKey();
  if (off?.deleting) {
    const done = await finishDelete(off);
    if (done === "not-yet" || done === "too-many") throw new TrainingError("offline");
  }
  return offKey()?.key ?? null;
}

/** Turns this phone on with the private code. */
export async function turnOnByCode(code: string): Promise<TrainingKey> {
  const before = await keyFromBefore();
  const { id, key, deletes, link } = await askTraining<Omit<TrainingKey, "saving">>(
    ...([{ code }, "POST", "/phones"] as const),
    before === null ? undefined : { key: before },
  );
  const next = { id, key, saving: true, logs: true, ...(deletes !== undefined && { deletes }), ...(link && { link }) };
  if (!saveKey(next)) {
    await askTraining({ key }, "DELETE", "/phone").catch(() => undefined);
    throw new LinkError("nothing-kept");
  }
  saveOff(null);
  return next;
}

/**
 * Turns this phone on. It makes its own key and keeps that before it asks. So when the answer gets lost, also after a
 * reload, it asks again with the same key, and the server knows that it is the same phone.
 */
export async function turnOnByLink(token: string, allows: boolean, told: Told): Promise<TrainingKey> {
  const now = savedKey();
  // A visitor's phone becomes one of the owner's, and has to stay the same phone: also what it sent before is its own.
  const before = now?.visitor
    ? now.key
    : await keyFromBefore().catch(() => {
        throw new LinkError("no-answer");
      });
  let key: string;
  let again: boolean;
  try {
    const asked = JSON.parse(localStorage.getItem(ASKED) ?? "null") as { token?: unknown; key?: unknown } | null;
    again = asked?.token === token && typeof asked.key === "string";
    key = again ? (asked!.key as string) : (before ?? newKey());
    localStorage.setItem(ASKED, JSON.stringify({ token, key }));
    if (localStorage.getItem(ASKED) === null) throw new Error("nothing is kept");
  } catch {
    throw new LinkError("nothing-kept");
  }
  let answer: { id: number; deletes: number };
  try {
    answer = await askTraining({ link: token }, "POST", "/phones/link", { key, allows, told });
  } catch (e) {
    const { problem } = e instanceof TrainingError ? e : { problem: "failed" as const };
    if (problem === "gone") localStorage.removeItem(ASKED);
    throw new LinkError(
      problem === "gone" || problem === "too-many" ? problem : problem === "offline" ? "no-answer" : "failed",
    );
  }
  const next: TrainingKey = { id: answer.id, key, saving: true, logs: true, deletes: answer.deletes, link: true, told };
  if (!saveKey(next)) throw new LinkError("nothing-kept");
  localStorage.removeItem(ASKED);
  saveOff(null);
  // The server only takes a no from a repeat, because one can come in late. So a change of mind is said once more.
  if (again && allows) await sayAllows(key, true).catch(() => undefined);
  return next;
}

/**
 * After a yes on the camera page: turns this phone on, which is the camera in this room. As with a link it keeps its key
 * before it asks. Fails with a TrainingError, and then nothing is on.
 */
export async function turnOnAsVisitor(room: string, clientId: string, told: Told): Promise<TrainingKey> {
  // The browser may have thrown away what was kept here. With a new key it could never delete what it sent before.
  if (!offKey()) await fromCookie();
  const before = await keyFromBefore();
  let key: string;
  try {
    const last = JSON.parse(localStorage.getItem(ASKED) ?? "null") as { token?: unknown; key?: unknown } | null;
    key = before ?? (last?.token === WITHOUT_LINK && typeof last.key === "string" ? last.key : newKey());
    localStorage.setItem(ASKED, JSON.stringify({ token: WITHOUT_LINK, key }));
  } catch {
    throw new TrainingError("failed");
  }
  const { id, deletes } = await enterRoom(key, room, clientId, told);
  const next: TrainingKey = { id, key, saving: true, logs: true, deletes, visitor: true, told };
  if (!saveKey(next)) throw new TrainingError("failed");
  localStorage.removeItem(ASKED);
  saveOff(null);
  answered();
  return next;
}

/**
 * After a yes to a board session: the key that this phone had, or a new one. It is only kept as one that is off: that yes is
 * no yes to saving pictures in games. With it the phone can always delete.
 */
export async function keyForSession(): Promise<string> {
  const mine = savedKey();
  if (mine) return mine.key;
  // The browser may have thrown away what was kept here. With a new key it could never delete what it sent before.
  if (!offKey()) await fromCookie();
  const before = await keyFromBefore();
  if (before !== null) return before;
  const key = newKey();
  saveOff({ key, visitor: true });
  if (offKey()?.key !== key) throw new LinkError("nothing-kept");
  return key;
}

/**
 * A visitor's phone may only send from a room where the server has seen it as the camera. `told`: what its yes was to. When
 * the server knows something else, or nothing is said, it takes it for the old text.
 */
export const enterRoom = (key: string, room: string, clientId: string, told: Told | undefined) =>
  askTraining<{ id: number; deletes: number }>(null, "POST", "/phones/visitor", { key, room, clientId, told });

/**
 * For a phone that has nothing here: asks the server for the key in its cookie. That only makes it a phone that is off, with
 * which somebody can delete: another part of this domain can put a cookie there too, so it may never turn anything on.
 * `asks`: whether the camera page of this server asks visitors.
 */
export async function fromCookie(): Promise<{ asks: boolean }> {
  type Phone = { key: string; link: boolean; visitor: boolean; barred: boolean };
  const { asks, phone } = await askTraining<{ asks: boolean; phone?: Phone }>(null, "POST", "/phone/again");
  if (phone) {
    const { key, link, visitor, barred } = phone;
    saveOff({ key, ...(link && { link }), ...(visitor && { visitor }), ...(barred && { removed: true }) });
  }
  return { asks };
}

/** Whether what comes from this phone may be trained on. */
export const sayAllows = (key: string, allows: boolean) => askTraining({ key }, "PATCH", "/phone", { allows });

/** Stops on this phone. Without a connection the server hears of it later: see leftOf. */
export async function stopPhone(): Promise<OffKey | null> {
  const mine = savedKey();
  if (!mine) return offKey();
  const off = turnedOff(mine);
  await askTraining({ key: mine.key }, "DELETE", "/phone").catch(() => undefined);
  return off;
}

/**
 * What there still is of a phone that is off. "copies": only those, because the owner deleted it on the server.
 * "unknown": this server doesn't know the phone, so nobody can say.
 */
export type Left = "server" | "copies" | "nothing" | "unknown" | "no-answer";

/** Forgets the key when it is good for nothing any more. */
export async function leftOf({ key, link, visitor }: OffKey): Promise<Left> {
  try {
    const { on, server, copies } = await askTraining<Record<"on" | "server" | "copies", boolean>>(
      ...([{ key }, "GET", "/phone/left"] as const),
    );
    // It never heard that this phone was stopped. One that sends pictures of its board is on for that.
    if (on && !isSendingDarts()) await askTraining({ key }, "DELETE", "/phone").catch(() => undefined);
    if (server || copies) return server ? "server" : "copies";
    saveOff(null);
    return "nothing";
  } catch (e) {
    if (!(e instanceof TrainingError) || e.problem !== "code") return "no-answer";
    saveOff(null);
    // A server that knows links forgets a phone once nothing is left of it. One that was removed on an older server was
    // forgotten at once, with its pictures still there.
    return link || visitor ? "nothing" : "unknown";
  }
}

/**
 * "unknown": the server doesn't know this phone any more, so nobody can say what is still there. "too-many": the server said
 * no, because this phone asked too often, so all of it is still there.
 */
export type Deleted = "deleted" | "deleted-with-copies" | "not-yet" | "too-many" | "unknown";

/**
 * Stops, and deletes all of this phone. It is off at once. When the server can't be reached the key is kept, only to try
 * this again.
 */
export async function deleteAndStop(): Promise<Deleted> {
  // Also when only its cookie knew this phone: somebody chose, so the camera page doesn't ask it.
  answered();
  const mine = savedKey();
  const off = mine ? turnedOff(mine, { deleting: true }) : offKey();
  if (mine) await emptyWaiting().catch(() => undefined);
  return off ? finishDelete(off) : "unknown";
}

async function finishDelete(off: OffKey): Promise<Deleted> {
  const { key } = off;
  let { copies } = off;
  try {
    if (copies === undefined) {
      saveOff({ ...off, deleting: true, asked: true });
      const { downloaded } = await askTraining<{ downloaded?: boolean }>({ key }, "DELETE", "/phone/pictures");
      // When the first answer got lost there may be nothing left there to know it from.
      copies = off.asked === true || downloaded !== false;
      saveOff({ ...off, deleting: true, copies });
    }
    await askTraining({ key }, "DELETE", "/phone");
  } catch (e) {
    if (e instanceof TrainingError && e.problem === "too-many") {
      // It wasn't done, so the next answer can say whether there are copies.
      if (copies === undefined) saveOff({ ...off, deleting: true });
      return copies === undefined ? "too-many" : "not-yet";
    }
    // It was removed there before all of it was deleted here, or the answer to the last question got lost.
    if (!(e instanceof TrainingError) || e.problem !== "code") return "not-yet";
    // It was asked before. That worked then: a server that knows links only forgets a phone once nothing is left of it.
    if (off.asked && (off.link || off.visitor)) copies ??= true;
  }
  saveOff(null);
  return copies === undefined ? "unknown" : copies ? "deleted-with-copies" : "deleted";
}
