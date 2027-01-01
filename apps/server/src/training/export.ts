import { OLD_TEXT, type Told, type TrainingPicture } from "@knurl/protocol/training";
import type { Turn } from "@knurl/rules";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import type { SessionDetails, SessionInfo } from "./board-sessions";
import type { Streamed, ZipEntry } from "./zip";

export interface StoredPicture extends Pick<TrainingPicture, "board" | "tips" | "moved" | "model" | "app" | "why"> {
  id: string;
  /** Only of a board session: how large the picture was that it was cut out of. */
  from?: { width: number; height: number };
  phone: number;
  game: number;
  turn: number;
  dart: number | null;
  takenAt: number;
  width: number;
  height: number;
}

export interface StoredVisit {
  game: number;
  turn: number;
  /** As it is in the score now. */
  darts: Turn;
  /** What the cameras had made of it before a person changed it; null when nobody did. */
  camera: Turn | null;
  /**
   * False when not every change was followed: saving started halfway, a change was missed, or the turn was undone. Then
   * nobody knows who entered what, and a picture can be from before.
   */
  complete: boolean;
}

/** The camera log of one phone in one game. */
export interface StoredLog {
  phone: number;
  game: number;
  /** In the order in which they were written. */
  parts: string[];
  lines: number;
  leftOut: number;
  /** What the phone's clock said when the evening began. */
  start: number;
}

/** What an evening of visitors may be used for. The owner says so, after looking at all its pictures. */
export const USES = ["not-yet", "training", "testing"] as const;
export type Use = (typeof USES)[number];

export interface StoredEvening {
  id: string;
  from: number;
  to: number;
  /**
   * Only for one of visitors. `test`: people scored by hand, so it's never for training. `tests`: its phones that are for
   * testing, and `trained`: those of which something was downloaded for training, so that they can't be for testing.
   */
  visitors?: { use: Use; test: boolean; tests: number[]; trained: { phone: number; at: number }[] };
  testOnly: boolean;
  /** Of these nothing may be trained on, also when `testOnly` is false. */
  testPhones: number[];
  /** In the order in which they are called A, B and so on. */
  phones: number[];
  pictures: StoredPicture[];
  logs: StoredLog[];
  visits: StoredVisit[];
  /** Only for a board session. */
  session?: SessionInfo & SessionDetails;
  /**
   * To which text somebody said yes, for each picture and part of a log. One that isn't in it is from a phone that the owner
   * turned on with the code.
   */
  told?: Map<string, Told>;
}

const README = `Training pictures and camera logs from a Knurl server.

One folder per evening, in "training" or, for what must never be trained on, in "test-only". An evening with phones of
both kinds is in both, each with its own pictures and logs. It then has a file split.jsonl, because both show the same
board and darts: a model that was trained on the one part knows the other, so that isn't a fair test for it.

What visitors sent, with a phone that wasn't the owner's, is in "visitors" until the owner has looked at it. NEVER TRAIN OR
TEST ON THAT FOLDER: people can be in its pictures, and scores can be wrong. After that it's in "training" or in
"test-only", whichever the owner chose. Visitors can delete their pictures at any time, and all of them go after a year. So
use them only like this:
  - keep the "sha256" of each picture with "visitor": true in pictures.jsonl, also when you copy it to somewhere else
  - before each training, throw away each of those that isn't in visitors-allowed.txt, and before each test each of those
    that isn't in visitors-test.txt. Both are in the folder of the script that fetches the evenings. They have one line per
    picture that may be used now: the sha256 and the file, as sha256sum does it. They're written again each time the
    script has seen the server's list. Don't use visitors' pictures when they aren't there, or are older than a day
  - compare two models only on the pictures that are there at that moment
  - in "test-only" scores of visitors can be wrong: correct them before you test. That these are the hard ones is why they
    are kept

WHAT AN AI SERVICE MAY SEE: look at "ai" in the line of each picture and each log, before an AI agent opens the file or it's sent
to one. People said yes to a text, and not every text named an AI service. visits.jsonl goes with the pictures beside it,
and so does session.jsonl, which says something about a person's phone.
  ai: "yes": only the companies in "yes" may get it. "not-yet": nobody, until the owner has chosen what it's for. "no": nobody,
      because the yes was to another text. "ask": it's from a phone that the owner turned on with the private code, so ask the
      owner first
  A line without "ai" is from before this was kept, and then no AI service may see it. Fetch that evening again. Nor may one see
  anything in the folder "visitors", whatever its lines say
  yes: the text that somebody said yes to, and the companies that it named. {"text": 1, "ai": null} is the one from before this
  A log has the strictest of all its parts. Someone can have said yes again later: that never counts for what came before it

pictures.jsonl: one line per picture.
  file, phone (A, B, ...), game (1 for the first of the evening) and turn (from 0, over all players)
  why: dart (the camera counted a dart, "dart" says which one of the visit; without it the phone doesn't know, because
       it hasn't seen the board empty since saving or the camera began), out (the darts are coming out),
       empty (an empty board), person (someone changed the score), no-board (the board wasn't found)
  dart: never train on this number. In made-up test evenings about 3 of 100 were wrong, mostly one too low, and nothing
        says which
  seconds: since the evening began: its first picture or part of a log
  board: the four points the model found, on the outer edge of the double ring at the wires 5/20 (top), 17/3 (bottom),
         8/11 (left) and 13/6 (right), in pixels of the picture; null when it found none, and then the picture is
         the whole middle of the camera's view, whatever the reason
  tips: the darts the model saw, in pixels
  moved: the camera stands somewhere else than at the picture before
  model and app: the versions
  visitor and sha256: only for a picture from a visitor, see above. The sha256 is of the file
  check: an empty board. The phone takes it for empty because the model sees no darts, so one that the model misses
         can still be in it. Don't train on it before someone has looked at it

visits.jsonl: one line per visit in the score.
  game and turn: the same numbers as for the pictures
  darts: how the visit ended up in the score, with positions in mm from the bull where they are known (y down), or a
         total. "auto" marks a miss that was filled in when the visit ended
  camera: what the cameras had made of it before a person changed it; null when nobody did, or when that isn't known
  complete: false when not every change was followed: saving started halfway, a change was missed, or the turn was
            undone and maybe played again. Then it isn't known who entered these darts, and some of the pictures may
            show other ones
  check: it isn't certain that these darts belong to the pictures, because complete is false, because a picture shows
         a dart that isn't in the score, because what a camera saw last isn't all that is in the score, or because the
         phone hadn't seen the board empty before it, as after a reload. Don't train or test on these before someone has
         looked at them. A visit of which only a total was entered has it too, and can't be used at all: nobody knows
         where those darts landed

A visit that nobody changed isn't always right: a mistake may not have been noticed.

A board session has one or two more files. Somebody sent pictures of their own board there, without a game: visits.jsonl is empty.
session.jsonl: one line. before: that person says that this board was sent before, perhaps with another phone. Then look for
  the other session, and never use one board both for training and for testing. times: how many seconds each part took.
  phone: what kind of phone it was, as far as the browser says: the browser, the system and the model; inApp: the page was open
  inside another app; and its camera: how many there are on the back (backs), which one of those it was (nth, from 1) and of
  what kind, and the largest picture that it can give (most) next to the one that it gave. What isn't certain isn't there. Null
  when the yes was to a text that didn't name this, or when nothing came in about it
The pictures have two things more. "place": photo-1 to photo-4 (the empty board, taken by hand), turn-1-0 (the empty board just
  before the first dart of that turn, from where the phone stands) and turn-1-1, turn-1-2 and so on. In these, turns begin with
  1. The phone made one each time that something had changed and was still again. So one can show no new dart, or two. The last
  one of a turn has all its darts. "from": how large the whole picture was that this one is cut out of: what the camera gave
  then, or the photo.
marks.jsonl: only when somebody pointed out darts, which the page doesn't ask now. One line per turn. NOBODY HAS CHECKED THEM: look at each before you train or test with it.
  turn: the same number as for the pictures
  file: the picture in which they were pointed out, the last one of that turn. The ones before it show the same darts, but
        nobody looked there. The phone can have moved a little between them: "board" of each picture says where the board is
  darts: for each, marks: where the person put the point of the dart, in pixels, and "why". Each answer comes after the one
         before, and the last one counts. why: first; score (the number of the mark before wasn't right); apart (the page asked
         to look once more, because the model's own point was more than 5 mm away, and didn't say that); count (it asked
         whether there is another one). mark: seen, hidden (something was in front of it), unseen (it is there, but nobody can
         say where the point is) or null (it was taken away). score: what the last mark comes to, and whether the person said
         that this is right
  out: so many darts weren't in the board. more: the page asked whether there is another one, and this was the answer
  The model's own points are "tips" in pictures.jsonl. Nobody in the session saw those. A photo with "board" null is one in
  which the model didn't find the board: a person put the square around it

log-game1-A.jsonl, and so on: the camera log of a phone in a game. docs/camera-log.md in Knurl's source says what the
  lines mean. In them, "game" is the phone's own number: the name of the file has the one of this evening.
logs.jsonl: one line per log, when there are any.
  file, phone, game and lines
  start: what the clock of that phone said when the evening began. (t - start) / 1000 of a line is the same as "seconds"
         of a picture. It can be a little less than 0, and a second or so off
  leftOut: how many lines the server didn't know, and didn't keep
`;

const isDarts = (turn: Turn): turn is Extract<Turn, readonly unknown[]> => Array.isArray(turn);
const two = (n: number) => String(n).padStart(2, "0");
/** What a phone is called: A to Z, and then AA. It becomes part of a file's name. */
const letter = (i: number): string =>
  (i < 26 ? "" : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

type Kind = "training" | "test-only" | "visitors";
/** One line for each phone, and in which folder it is. */
const split = (e: StoredEvening, kindOf: (phone: number) => Kind, letterOf: (phone: number) => string) =>
  e.phones.map((phone) => JSON.stringify({ phone: letterOf(phone), folder: kindOf(phone) }));

/** Whether an AI service may see a file. Of visitors only what the owner chose for training or testing, as the text says. */
const forAi = (yes: Told | undefined, { visitors }: StoredEvening): "yes" | "not-yet" | "no" | "ask" => {
  if (!yes) return "ask";
  if (yes.ai === null) return "no";
  return visitors?.use === "not-yet" ? "not-yet" : "yes";
};

/** Whether these darts may not be the ones in the pictures: then someone has to look first. */
function needsCheck(visit: StoredVisit, pictures: StoredPicture[]): boolean {
  if (!visit.complete || !isDarts(visit.darts)) return true;
  // The phone didn't see the darts before it, also when every change of the score is known.
  if (pictures.some((p) => p.why === "dart" && p.dart === null)) return true;
  const inScore = visit.darts.filter((d) => !(d as { auto?: boolean }).auto).map((d) => d.segment);
  /** How many darts of the score it doesn't show, or null when it shows one that isn't in the score. */
  const missing = ({ tips }: StoredPicture): number | null => {
    const left: string[] = [...inScore];
    for (const { segment } of tips) {
      const i = left.indexOf(segment);
      if (i < 0) return null;
      left.splice(i, 1);
    }
    return left.length;
  };
  // Earlier ones may show fewer darts. The last one of each phone should show them all.
  const last = new Map<number, number | null>();
  for (const p of pictures) {
    if (!p.board || p.why === "empty") continue;
    if (missing(p) === null) return true;
    last.set(p.phone, missing(p));
  }
  return [...last.values()].some((n) => n !== 0);
}

/** What a person pointed out, with the file that it was in, and what the session says about the board. */
const sessionLists = (
  { marks, before, times, phone }: NonNullable<StoredEvening["session"]>,
  files: Map<string, string>,
) =>
  [
    ["session", [JSON.stringify({ before, times, phone: phone === "old" ? null : phone })]],
    ...(marks.length > 0
      ? [
          [
            "marks",
            marks.map(({ turn, place, ...said }) =>
              JSON.stringify({ turn: turn - 1, file: files.get(place) ?? null, ...said }),
            ),
          ] as const,
        ]
      : []),
  ] as const;

type Read = (id: string) => Promise<Uint8Array | null>;

/** The parts of a log after each other, or null when they are all gone. A log of a whole game is too much at once. */
async function together(ids: readonly string[], read: Read): Promise<Streamed | null> {
  let [size, crc] = [0, 0];
  const there: string[] = [];
  for (const id of ids) {
    const part = await read(id);
    if (!part) continue;
    there.push(id);
    size += part.length;
    crc = crc32(part, crc);
  }
  if (size === 0) return null;
  const again = async function* () {
    for (const id of there) yield (await read(id)) ?? new Uint8Array();
  };
  return { size, crc, read: again };
}

/**
 * Everything in the download. `read` gives a picture's file, and `readLog` the lines of a part of a log, or null when it
 * was deleted in the meantime.
 */
export async function* exportEntries(
  evenings: Iterable<StoredEvening>,
  read: Read,
  readLog: Read,
): AsyncGenerator<ZipEntry> {
  yield { name: "README.txt", data: Buffer.from(README) };
  for (const e of evenings) {
    const kindOf = (phone: number): Kind => {
      if (e.visitors?.use === "not-yet") return "visitors";
      return e.testOnly || e.testPhones.includes(phone) ? "test-only" : "training";
    };
    const kinds = [...new Set(e.phones.map(kindOf))].sort().reverse();
    const mark = e.visitors && { visitor: true };
    const letterOf = (phone: number) => letter(e.phones.indexOf(phone));
    /** Of a session: which file is which picture. */
    const files = new Map<string, string>();
    for (const kind of kinds) {
      const folder = `${kind}/${new Date(e.from).toISOString().slice(0, 10)}-${e.id}`;
      const lines: string[] = [];
      for (const [i, p] of e.pictures.entries()) {
        if (kindOf(p.phone) !== kind) continue;
        const data = await read(p.id);
        if (!data) continue;
        const { id: _, phone, takenAt, dart, board, tips, moved, model, app, why, game, turn, width, height, from } = p;
        const name = letterOf(phone);
        const file = `${String(i + 1).padStart(4, "0")}-game${game}-turn${two(turn)}-${name}-${why}.jpg`;
        yield { name: `${folder}/${file}`, data };
        const seconds = Math.round((takenAt - e.from) / 1000);
        const info = { file, phone: name, game, turn, ...(dart !== null && { dart }), why, seconds, width, height };
        const place = e.session?.places[p.id];
        if (place) files.set(place, file);
        const yes = e.told?.get(p.id);
        const print = mark && {
          ...(place && { place }),
          ...(from && { from }),
          ...mark,
          sha256: createHash("sha256").update(data).digest("hex"),
        };
        lines.push(
          JSON.stringify({
            ...info,
            board,
            tips,
            moved,
            model,
            app,
            check: why === "empty",
            ...print,
            ai: forAi(yes, e),
            ...(yes && { yes }),
          }),
        );
      }
      const logs: string[] = [];
      for (const { phone, game, parts, lines, leftOut, start } of e.logs) {
        if (kindOf(phone) !== kind) continue;
        const data = await together(parts, readLog);
        if (!data) continue;
        const file = `log-game${game}-${letterOf(phone)}.jsonl`;
        yield { name: `${folder}/${file}`, data };
        const told = parts.flatMap((id) => e.told?.get(id) ?? []);
        const isSame = told.every((t) => t.text === told[0]!.text && t.ai === told[0]!.ai);
        const yes = told.length === 0 ? undefined : isSame ? told[0] : OLD_TEXT;
        const info = {
          file,
          phone: letterOf(phone),
          game,
          lines,
          start,
          leftOut,
          ...mark,
          ai: forAi(yes, e),
          ...(yes && { yes }),
        };
        logs.push(JSON.stringify(info));
      }
      const visits = e.visits.map((v) => {
        const mine = e.pictures.filter((p) => p.game === v.game && p.turn === v.turn);
        return JSON.stringify({ ...v, check: needsCheck(v, mine) });
      });
      for (const [name, list] of [
        ["pictures", lines],
        ["visits", visits],
        ...(logs.length > 0 ? [["logs", logs] as const] : []),
        ...(kinds.length > 1 ? [["split", split(e, kindOf, letterOf)] as const] : []),
        ...(e.session ? sessionLists(e.session, files) : []),
      ] as const)
        yield { name: `${folder}/${name}.jsonl`, data: Buffer.from(list.map((l) => `${l}\n`).join("")) };
    }
  }
}
