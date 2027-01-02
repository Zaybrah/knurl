import type { BoardPhone } from "@knurl/protocol/board-session";
import type { Turn } from "@knurl/rules";
import { clock } from "../clock";
import type {
  DartsLink,
  EveningPictures,
  OfVisitors,
  PictureInfo,
  TrainingError,
  TrainingEvening,
  TrainingOverview,
  TrainingPhone,
  Use,
} from "./trainingApi";

const count = (n: number) => n.toLocaleString("en-US");
export const pictures = (n: number) => `${count(n)} ${n === 1 ? "picture" : "pictures"}`;
/** Whole megabytes; never 0 for something that is there. */
export const megabytes = (bytes: number) => `${count(bytes > 0 ? Math.max(1, Math.round(bytes / 1e6)) : 0)} MB`;
const gigabytes = (bytes: number) => count(Math.round(bytes / 1e9));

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
/**
 * "Wed 23 December, from 20:00": always with the time, because one date can have two evenings. One of visitors also says
 * until when, "20:00 to 22:40": somebody who asks to delete a picture says when that was.
 */
export const eveningTitle = (
  e: Pick<TrainingEvening, "from"> & { to?: number; visitors?: unknown; session?: object },
  now: number,
): string =>
  e.session
    ? `Board session, ${eveningDay(e, now)}, ${clock(e.from)}`
    : e.visitors && e.to !== undefined
      ? `${eveningDay(e, now)}, ${clock(e.from)} to ${clock(e.to)}`
      : `${eveningDay(e, now)}, from ${clock(e.from)}`;

/** A to Z, and then AA, as in the download. */
export const letter = (i: number): string =>
  (i < 26 ? "" : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
/** "phone B", or "phones A and B". */
const named = (letters: string[]) =>
  letters.length < 2 ? `phone ${letters.join("")}` : `phones ${letters.slice(0, -1).join(", ")} and ${letters.at(-1)}`;

const DOWNLOADED = { yes: null, no: "Not downloaded yet", changed: "Changed since the last download" };
/**
 * "184 pictures · 37 MB · log 3 MB · phones A and B · no log from phone B · still going", and what there is to say about
 * its download.
 */
export function eveningMeta(e: TrainingEvening): { line: string; download: string | null } {
  if (e.session) {
    const { photos, thrown, before } = e.session;
    const parts = [
      `${photos} ${photos === 1 ? "photo" : "photos"}`,
      ...(thrown > 0 ? [`${thrown} ${thrown === 1 ? "turn" : "turns"}`] : []),
      megabytes(e.bytes),
      named(e.phones.map((_, i) => letter(i))),
      ...(before ? ["sent this board before"] : []),
      ...(e.going ? ["still going"] : []),
    ];
    return { line: parts.join(" · "), download: DOWNLOADED[e.downloaded] };
  }
  const log = e.logs.reduce((sum, l) => sum + l.bytes, 0);
  const letters = e.phones.map((_, i) => letter(i));
  const without = letters.filter((_, i) => !e.logs.some((l) => l.phone === e.phones[i]));
  const parts = [
    ...(e.pictures > 0 ? [pictures(e.pictures), megabytes(e.bytes)] : ["No pictures"]),
    ...(log > 0 ? [`log ${megabytes(log)}`] : []),
    named(letters),
    // Not when nobody sent one: then it is from before the logs.
    ...(log > 0 && without.length > 0 ? [`no log from ${named(without)}`] : []),
    ...(e.going ? ["still going"] : []),
  ];
  return { line: parts.join(" · "), download: DOWNLOADED[e.downloaded] };
}

const LENS = {
  main: "main camera",
  "wide-angle": "wide-angle camera",
  telephoto: "telephoto camera",
  switches: "camera that switches lenses",
};
/** The shortest side first, as the phone stands. */
const sides = ({ width, height }: { width: number; height: number }) =>
  `${Math.min(width, height)} x ${Math.max(width, height)}`;
/** A photo is a little larger than the largest film, and that is no difference. */
const isSmaller = (gave: { width: number; height: number }, most: { width: number; height: number }) =>
  1.2 * Math.max(gave.width, gave.height) < Math.max(most.width, most.height);

/**
 * On what kind of phone a board session was: "Pixel 8 · Android 15 · Chrome 131 · main camera · 2160 x 3840". What isn't
 * known is left out. Null when there is nothing to say about it yet.
 */
export function sessionPhoneLine(session: NonNullable<TrainingEvening["session"]>): string | null {
  const { phone, thrown } = session;
  if (!phone) return null;
  if (phone === "old") return "Phone not saved: the yes was to a text without it";
  return phoneLine(thrown > 0 ? phone : { ...phone, camera: undefined });
}
/** The same for the games of an evening, for each phone of which it's known. */
export const gamePhoneLines = ({ kinds = [], phones }: Pick<TrainingEvening, "kinds" | "phones">): string[] =>
  kinds.map(({ phone, kind: { camera, ...about } }) => {
    // Games never ask for the largest picture.
    const line = phoneLine({ ...about, camera: camera && { ...camera, most: undefined } });
    return phones.length > 1 ? `Phone ${letter(phones.indexOf(phone))}: ${line}` : line;
  });

function phoneLine(phone: BoardPhone): string {
  const { model, system, systemVersion, browser, browserVersion, inApp } = phone;
  const withVersion = (name: string, version?: string) => (version ? `${name} ${version}` : name);
  const { kind, nth, backs, gave, most } = phone.camera ?? {};
  const which = kind
    ? LENS[kind]
    : backs === 1
      ? "the only back camera"
      : nth && backs
        ? `camera ${nth} of ${backs}`
        : undefined;
  const parts = [
    model,
    // "iPhone · iOS" says it twice.
    system && (systemVersion || system === "Android" || !model) ? withVersion(system, systemVersion) : undefined,
    browser && withVersion(browser, browserVersion),
    which,
    gave && sides(gave) + (most && isSmaller(gave, most) ? `, can give ${sides(most)}` : ""),
    inApp ? "opened in another app" : undefined,
  ].filter(Boolean);
  return parts.length === 0 ? "Phone not known: the browser didn't say" : parts.join(" · ");
}

/** "Phone B: only for testing": because its user wants that, or the owner of the server. */
export const testPhonesText = (e: Pick<TrainingEvening, "phones" | "testPhones">): string | null => {
  const letters = e.testPhones.map((id) => letter(e.phones.indexOf(id)));
  const text = named(letters);
  return letters.length === 0 ? null : `${text[0]!.toUpperCase()}${text.slice(1)}: only for testing`;
};

const AI_OWN = "AI may see it if you say so: you turned on this phone yourself";
const AI_OLD = "AI may not see it: the yes was to a text without these names";
/**
 * Whether an AI service may look at an evening, by what people said yes to. The names are those of the yes. The download says
 * it for each picture.
 */
export function aiLines({ told, use }: Pick<TrainingEvening, "told" | "use">): string[] {
  if (!told) return [AI_OWN];
  const when = use === "not-yet" ? " once you choose what it's for" : "";
  const others =
    told.ai.length === 0
      ? AI_OLD
      : told.all
        ? `AI may see it${when}: ${told.ai.join("; ")}`
        : `AI may see only a part of it${when}: the download says which pictures`;
  return told.own ? [others, AI_OWN] : [others];
}
/** The same for a phone: what its next games are. Null for one that only sent pictures of its board. */
export function phoneAiLine({ link, visitor, yes }: Pick<TrainingPhone, "link" | "visitor" | "yes">): string | null {
  if (!link && !visitor) return AI_OWN;
  return !yes ? null : yes.ai === null ? AI_OLD : `AI may see it: ${yes.ai}`;
}

/** In the list of evenings of visitors. */
export const USED: Record<Use, string> = {
  "not-yet": "Not looked at yet: not used",
  training: "For training",
  testing: "For testing: never in a training",
};
type ToUse = Pick<EveningPictures, "phones"> & { visitors: NonNullable<EveningPictures["visitors"]> };
const lettersOf = (phones: readonly number[], some: readonly number[]) =>
  phones.flatMap((id, i) => (some.includes(id) ? [letter(i)] : []));
/** What is for the phone itself isn't chosen for one evening: its games would go along. */
function ownPhones(phones: readonly number[], some: readonly number[], areTests: boolean): string {
  const letters = lettersOf(phones, some);
  const [who, are, them] =
    letters.length === 1
      ? [`You turned on phone ${letters[0]} yourself, and`, "it's", "it"]
      : [`You turned on ${named(letters)} yourself, and`, "they're", "them"];
  return areTests
    ? `${who} ${are} only for testing, so nothing from ${them} goes into a training. You can only change that under Your phones.`
    : `${who} the games on ${them} can be used for training. To use this for testing, first choose "Only for testing" under Your phones.`;
}
/** Why an evening of visitors can't be used for that, or null. */
export function whyNotFor(use: Use, { phones, visitors: v }: ToUse, now: number): string | null {
  if (use === "not-yet" || use === v.use) return null;
  if (use === "testing") {
    if (v.trained.length === 0) return v.open.length === 0 ? null : ownPhones(phones, v.open, false);
    const letters = lettersOf(
      phones,
      v.trained.map((t) => t.phone),
    );
    const first = day(Math.min(...v.trained.map((t) => t.at)), now, false);
    return letters.length === 1
      ? `Phone ${letters[0]} was downloaded for training on ${first}, so a model can know this board. It can't be a test any more.`
      : `P${named(letters).slice(1)} were downloaded for training, the first on ${first}, so a model can know this board. They can't be a test any more.`;
  }
  if (v.test) return "Scored by hand on a test evening, so it isn't for training.";
  if (v.marked.length > 0) return ownPhones(phones, v.marked, true);
  if (v.use === "testing" || v.tests.length === 0) return null;
  const letters = lettersOf(phones, v.tests);
  const why =
    letters.length === 1
      ? `Phone ${letters[0]} is for testing, so nothing from it goes into a training.`
      : `P${named(letters).slice(1)} are for testing, so nothing from them goes into a training.`;
  // That way is closed when another phone of the evening can't be for testing.
  return v.trained.length > 0 ? why : `${why} To change that, choose For testing first, and then For training.`;
}
/** What to ask first, when it is about more than this evening. */
export function askFor(use: Use, { phones, visitors: v }: ToUse): string | null {
  if (use === "testing") {
    const more = lettersOf(
      phones,
      phones.filter((id) => !v.tests.includes(id)),
    );
    if (more.length === 0) return null;
    return `Use this for testing? Then nothing from ${named(more)} goes into a training, also not ${more.length === 1 ? "its" : "their"} other evenings and later ones: they are of the same board.`;
  }
  if (use !== "training" || v.use !== "testing") return null;
  const letters = lettersOf(phones, v.tests);
  const [are, their] = letters.length === 1 ? ["is", "Its"] : ["are", "Their"];
  return `Use this for training? Then ${named(letters)} ${are} no test any more. ${their} other evenings go back to Not yet. After the next download you can't change that back.`;
}

/** "Fri 15 January" */
export const dartsLinkDay = (until: number, now: number) => day(until, now, true);
/** "5 sent · 1 busy · 2 sent nothing", or nothing while nobody began. */
export const sessionsText = ({ complete, busy, nothing }: DartsLink): string =>
  [
    ...(complete > 0 ? [`${complete} sent`] : []),
    ...(busy > 0 ? [`${busy} busy`] : []),
    ...(nothing > 0 ? [`${nothing} sent nothing`] : []),
  ].join(" · ");
/** Calculated for 4 photos and 5 turns. */
const SESSION_BYTES = 18e6;
/** When so many sessions don't fit on the server, or null. */
export function sessionsRoomText(sessions: number, room: number): string | null {
  const fits = Math.floor(room / SESSION_BYTES);
  if (sessions <= fits) return null;
  const more = "Download and delete what you have, or give visitors more room.";
  if (fits === 0) return `This server has no room for sessions now. ${more}`;
  return `This server has room for about ${count(fits)} ${fits === 1 ? "session" : "sessions"} now. When it's full, nobody can send more. ${more}`;
}

/** "Mon 28 December, 20:14" */
export const linkUntil = (until: number, now: number) => `${day(until, now, true)}, ${clock(until)}`;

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
    title: `${p.visitor ? "Visitor since" : "Added"} ${added(p, now)}${p.link ? " · with a link" : ""}${p.visitor && p.tests ? " · for testing" : ""}${own ? " · this phone" : p.on ? "" : " · removed"}`,
    pictures:
      (p.lastLog === null
        ? p.pictures === 0
          ? "No pictures"
          : pictures(p.pictures)
        : p.pictures === 0
          ? "No pictures, only its log"
          : `${pictures(p.pictures)} and its log`) + last,
    letter: newest
      ? `Phone ${newest.letter} ${newest.evening.session ? "in the board session of" : "on"} ${eveningTitle(newest.evening, now).replace("Board session, ", "")}`
      : null,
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

/** "Delete all 184 pictures and the logs": nobody should delete more than the question says. */
const deleteAll = (n: number, logs: boolean) =>
  n === 0 && logs
    ? "Delete the logs"
    : `${n === 1 ? "Delete 1 picture" : `Delete all ${pictures(n)}`}${logs ? " and the logs" : ""}`;
const UNDONE = "This can't be undone.";
/** What there is of a phone, or null. */
export const has = (p: Pick<TrainingPhone, "pictures" | "lastLog">): string | null =>
  p.pictures > 0 ? (p.lastLog === null ? "pictures" : "pictures and logs") : p.lastLog === null ? null : "logs";

/** What the browser asks before something is deleted. */
export const question = {
  evening: (e: TrainingEvening, now: number) =>
    [
      `${deleteAll(e.pictures, e.logs.length > 0)}${e.visitors ? " from visitors" : ""} of ${eveningTitle(e, now)}?`,
      UNDONE,
      ...(e.downloaded === "no"
        ? [`You haven't downloaded ${e.pictures === 1 && e.logs.length === 0 ? "it" : "them"} yet.`]
        : []),
      ...(e.downloaded === "changed" ? ["Something changed since your last download."] : []),
      ...((e.visitors ? e.test : e.testOnly) ? ["This is a test evening."] : []),
    ].join(" "),
  phone: (p: TrainingPhone, c: PhoneContext) =>
    `${deleteAll(p.pictures, p.lastLog !== null)} from ${phoneName(p, c)}? That's from every evening, also the test evenings. ${UNDONE}`,
  phoneOfEvening: (n: number, phone: string, logs: boolean) =>
    `${deleteAll(n, logs)} from phone ${phone} of this evening? ${UNDONE}`,
  removePhone: (p: TrainingPhone, c: PhoneContext) =>
    `Remove ${phoneName(p, c)}? It stops saving${p.visitor ? ", and its user can't turn it on again" : ""}.${has(p) ? ` Its ${has(p)} stay until you delete them.` : ""}`,
  everything: (evenings: TrainingEvening[]) =>
    [
      `${deleteAll(
        evenings.reduce((sum, e) => sum + e.pictures, 0),
        evenings.some((e) => e.logs.length > 0),
      )} from ${evenings.some((e) => e.visitors) ? "visitors, from " : ""}every evening, also the test evenings?`,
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
  const name = p.visitor ? `the visitor's phone of ${added(p, now)}` : `the phone added ${added(p, now)}`;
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

/** "Score of the whole turn: S20 · T5 · Miss": to compare a picture with. A picture from halfway shows fewer of them. */
export function scoreText(darts: Turn | undefined): string {
  if (darts && !Array.isArray(darts)) return `Score of the whole turn: ${darts.total} in all`;
  // A miss that was filled in when the visit ended isn't a dart that somebody threw.
  const thrown = (darts ?? []).filter((d) => !d.auto).map((d) => (d.segment === "MISS" ? "Miss" : d.segment));
  return `Score of the whole turn: ${thrown.join(" · ") || "no darts"}`;
}

/** In a board session: "Photo 2", "Turn 2, empty board" or "Turn 2, picture 1". */
function placeText(place: string): string {
  const [what, n, nth] = place.split("-");
  if (what !== "turn") return `Photo ${n}`;
  return `Turn ${n}, ${nth === "0" ? "empty board" : `picture ${nth}`}`;
}

/** "Phone A · visit 12 · 34 minutes in"; the game too when there were several. From visitors it's the time: "20:34". */
export function pictureText(
  p: PictureInfo,
  { phones, from, games, visitors }: { phones: number[]; from: number; games: number; visitors?: unknown },
): { line: string; why: string; alt: string } {
  const minutes = Math.floor((p.takenAt - from) / 60_000);
  const place = [
    `Phone ${letter(phones.indexOf(p.phone))}`,
    ...(games > 1 ? [`game ${p.game}`] : []),
    p.place ? placeText(p.place) : `visit ${p.turn + 1}`,
  ];
  return {
    line: [...place, visitors ? clock(p.takenAt) : `${minutes} ${minutes === 1 ? "minute" : "minutes"} in`].join(" · "),
    why: WHY[p.why],
    alt: [...place, WHY[p.why].toLowerCase()].join(", "),
  };
}

export const spaceText = (o: Pick<TrainingOverview, "used" | "max">) =>
  `The pictures and logs use ${megabytes(o.used)} of the ${megabytes(o.max)} allowed.`;
export const diskText = ({ disk }: Pick<TrainingOverview, "disk">) =>
  `The server's disk has ${gigabytes(disk.free)} GB free of ${gigabytes(disk.total)} GB.`;

export const visitorsSpaceText = (o: Pick<OfVisitors, "used" | "max" | "asks">) =>
  (o.max > 0
    ? `The pictures and logs from visitors use ${megabytes(o.used)} of the ${megabytes(o.max)} for visitors.`
    : `The pictures and logs from visitors use ${megabytes(o.used)}.`) +
  " They're deleted a year after they were made.";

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
