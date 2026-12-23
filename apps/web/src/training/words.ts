import type { PictureInfo, TrainingError, TrainingEvening, TrainingOverview, TrainingPhone } from "./trainingApi";

const count = (n: number) => n.toLocaleString("en-US");
export const pictures = (n: number) => `${count(n)} ${n === 1 ? "picture" : "pictures"}`;
/** Whole megabytes; never 0 for something that is there. */
export const megabytes = (bytes: number) => `${count(bytes > 0 ? Math.max(1, Math.round(bytes / 1e6)) : 0)} MB`;
const gigabytes = (bytes: number) => count(Math.round(bytes / 1e9));

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const isSameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const day = (ms: number, now: number, weekday: boolean) =>
  new Date(ms)
    .toLocaleDateString("en-GB", {
      ...(weekday && { weekday: "short" }),
      day: "numeric",
      month: "long",
      ...(new Date(ms).getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }),
    })
    .replace(",", "");

const eveningDay = (e: Pick<TrainingEvening, "from">, now: number) => day(e.from, now, true);
/** "Wed 23 December, from 20:00": always with the time, because one date can have two evenings. */
export const eveningTitle = (e: Pick<TrainingEvening, "from">, now: number) =>
  `${eveningDay(e, now)}, from ${clock(e.from)}`;

export const letter = (i: number) => String.fromCharCode(65 + i);
function phonesText(n: number): string {
  const letters = Array.from({ length: n }, (_, i) => letter(i));
  return n < 2 ? "phone A" : `phones ${letters.slice(0, -1).join(", ")} and ${letters.at(-1)}`;
}

const DOWNLOADED = { yes: null, no: "Not downloaded yet", changed: "Changed since the last download" };
/** "184 pictures · 37 MB · phones A and B · still going", and what there is to say about its download. */
export function eveningMeta(e: TrainingEvening): { line: string; download: string | null } {
  const parts = [
    pictures(e.pictures),
    megabytes(e.bytes),
    phonesText(e.phones.length),
    ...(e.going ? ["still going"] : []),
  ];
  return { line: parts.join(" · "), download: DOWNLOADED[e.downloaded] };
}

const added = (p: TrainingPhone, now: number) => `${day(p.addedAt, now, false)}, ${clock(p.addedAt)}`;

/** What to know about a phone to name it. */
export interface PhoneContext {
  now: number;
  /** This is the phone that shows the page. */
  own: boolean;
  /** Newest first. */
  evenings: TrainingEvening[];
  /** All of them. */
  phones: TrainingPhone[];
}
/** What it is called in the newest evening it has pictures in. */
function newestLetter(p: TrainingPhone, { evenings }: Pick<PhoneContext, "evenings">) {
  const newest = evenings.find((e) => e.phones.includes(p.id));
  return newest && { evening: newest, letter: letter(newest.phones.indexOf(p.id)) };
}

/**
 * "Added 23 December, 19:42 · this phone", "412 pictures · last one today, 22:10", and what it is called in its newest
 * evening, so that people can tell two phones apart.
 */
export function phoneText(
  p: TrainingPhone,
  { now, own, evenings }: Omit<PhoneContext, "phones">,
): { title: string; pictures: string; letter: string | null } {
  const last =
    p.last === null
      ? ""
      : ` · last one ${isSameDay(p.last, now) ? "today" : day(p.last, now, false)}, ${clock(p.last)}`;
  const newest = newestLetter(p, { evenings });
  return {
    title: `Added ${added(p, now)}${own ? " · this phone" : p.on ? "" : " · removed"}`,
    pictures: pictures(p.pictures) + last,
    letter: newest ? `Phone ${newest.letter} on ${eveningTitle(newest.evening, now)}` : null,
  };
}

/** What to say when it didn't go as asked. */
export const outcome = {
  /** The server said no, or it was never asked. */
  refused: (nothing: "deleted" | "changed") => `That didn't work. Nothing was ${nothing}. Try again.`,
  /** No answer: it may have happened. */
  unknown: (what: "deleted" | "changed") =>
    `The server didn't answer. This may already be ${what}. Check before you try again.`,
  /** It happened, but the page still shows how it was. `done`: "Deleted." */
  stale: (done: string) => `${done} But the list couldn't be refreshed.`,
  already: "That was already deleted.",
};

const deleteAll = (n: number) => (n === 1 ? "Delete 1 picture" : `Delete all ${pictures(n)}`);
const UNDONE = "This can't be undone.";

/** What the browser asks before something is deleted. */
export const question = {
  evening: (e: TrainingEvening, now: number) =>
    [
      `${deleteAll(e.pictures)} of ${eveningTitle(e, now)}?`,
      UNDONE,
      ...(e.downloaded === "no" ? [`You haven't downloaded ${e.pictures === 1 ? "it" : "them"} yet.`] : []),
      ...(e.downloaded === "changed" ? ["Something changed since your last download."] : []),
      ...(e.testOnly ? ["This is a test evening."] : []),
    ].join(" "),
  phone: (p: TrainingPhone, c: PhoneContext) =>
    `${deleteAll(p.pictures)} from ${phoneName(p, c)}? That's from every evening, also the test evenings. ${UNDONE}`,
  phoneOfEvening: (n: number, phone: string) => `${deleteAll(n)} from phone ${phone} of this evening? ${UNDONE}`,
  removePhone: (p: TrainingPhone, c: PhoneContext) =>
    `Remove ${phoneName(p, c)}? It stops saving.${p.pictures > 0 ? " Its pictures stay until you delete them." : ""}`,
  everything: (evenings: TrainingEvening[]) =>
    [
      `${deleteAll(evenings.reduce((sum, e) => sum + e.pictures, 0))} from every evening, also the test evenings?`,
      UNDONE,
      ...(evenings.some((e) => e.downloaded !== "yes") ? ["Not everything has been downloaded."] : []),
    ].join(" "),
};
/**
 * "This phone" would be wrong on a PC, or on another phone. Two phones are often turned on within a minute: then it
 * also says what this one is called.
 */
export function phoneName(p: TrainingPhone, { now, own, evenings, phones }: PhoneContext): string {
  if (own) return "this phone";
  const name = `the phone added ${added(p, now)}`;
  if (!phones.some((other) => other.id !== p.id && added(other, now) === added(p, now))) return name;
  const newest = newestLetter(p, { evenings });
  return `${name} (${newest ? `phone ${newest.letter} on ${eveningDay(newest.evening, now)}` : "without pictures"})`;
}

const WHY: Record<PictureInfo["why"], string> = {
  dart: "After a dart",
  out: "Darts coming out",
  person: "Score changed",
  empty: "Empty board",
  "no-board": "Board not found",
};

/** "Phone A · visit 12 · 34 minutes in"; the game too when there were several. */
export function pictureText(
  p: PictureInfo,
  { phones, from, games }: { phones: number[]; from: number; games: number },
): { line: string; why: string; alt: string } {
  const minutes = Math.floor((p.takenAt - from) / 60_000);
  const place = [
    `Phone ${letter(phones.indexOf(p.phone))}`,
    ...(games > 1 ? [`game ${p.game}`] : []),
    `visit ${p.turn + 1}`,
  ];
  return {
    line: [...place, `${minutes} ${minutes === 1 ? "minute" : "minutes"} in`].join(" · "),
    why: WHY[p.why],
    alt: [...place, WHY[p.why].toLowerCase()].join(", "),
  };
}

export const spaceText = (o: Pick<TrainingOverview, "used" | "max">) =>
  `The pictures use ${megabytes(o.used)} of the ${megabytes(o.max)} allowed.`;
export const diskText = ({ disk }: Pick<TrainingOverview, "disk">) =>
  `The server's disk has ${gigabytes(disk.free)} GB free of ${gigabytes(disk.total)} GB.`;

/** Why phones can't save any more, or that it will come to that. */
export function storageWarning(
  o: Pick<TrainingOverview, "used" | "max" | "storage">,
): { tone: "info" | "bad"; text: string } | null {
  if (o.storage === "disk-full")
    return {
      tone: "bad",
      text: "The server's disk is almost full, so phones have stopped saving. Scoring goes on. Make room on the server itself.",
    };
  if (o.storage === "full")
    return {
      tone: "bad",
      text: "The storage is full, so phones have stopped saving. Scoring goes on. Delete an evening to make room; download it first if you still need it.",
    };
  const percent = Math.floor((100 * o.used) / o.max);
  if (percent < 80) return null;
  return {
    tone: "info",
    text: `The storage is ${percent}% full. When it's full, phones stop saving. Download and delete evenings you don't need, but keep the test evenings.`,
  };
}

export function codeProblem({ problem, wait }: TrainingError): string {
  if (problem === "code") return "That code isn't right. Check it and try again.";
  if (problem === "offline") return "No connection to the server. Try again.";
  if (problem !== "too-many") return "The server couldn't answer. Try again.";
  if (wait === null) return "Too many wrong codes. Wait a while and try again.";
  const time = wait <= 90 ? `${wait} ${wait === 1 ? "second" : "seconds"}` : `${Math.ceil(wait / 60)} minutes`;
  return `Too many wrong codes. Try again in ${time}.`;
}
