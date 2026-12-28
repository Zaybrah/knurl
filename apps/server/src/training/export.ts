import type { TrainingPicture } from "@knurl/protocol/training";
import type { Turn } from "@knurl/rules";
import { crc32 } from "node:zlib";
import type { Streamed, ZipEntry } from "./zip";

export interface StoredPicture extends Pick<TrainingPicture, "board" | "tips" | "moved" | "model" | "app" | "why"> {
  id: string;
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

export interface StoredEvening {
  id: string;
  from: number;
  testOnly: boolean;
  /** Of these nothing may be trained on, also when `testOnly` is false. */
  testPhones: number[];
  /** In the order in which they are called A, B and so on. */
  phones: number[];
  pictures: StoredPicture[];
  logs: StoredLog[];
  visits: StoredVisit[];
}

const README = `Training pictures and camera logs from a Knurl server.

One folder per evening, in "training" or, for what must never be trained on, in "test-only". An evening with phones of
both kinds is in both, each with its own pictures and logs. It then has a file split.jsonl, because both show the same
board and darts: a model that was trained on the one part knows the other, so that isn't a fair test for it.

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

/** One line for each phone, and in which of the two folders it is. */
const split = (e: StoredEvening, isTest: (phone: number) => boolean, letterOf: (phone: number) => string) =>
  e.phones.map((phone) => JSON.stringify({ phone: letterOf(phone), folder: isTest(phone) ? "test-only" : "training" }));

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
    const isTest = (phone: number) => e.testOnly || e.testPhones.includes(phone);
    const kinds = [...new Set(e.phones.map(isTest))].sort();
    const letterOf = (phone: number) => String.fromCharCode(65 + e.phones.indexOf(phone));
    for (const test of kinds) {
      const folder = `${test ? "test-only" : "training"}/${new Date(e.from).toISOString().slice(0, 10)}-${e.id}`;
      const lines: string[] = [];
      for (const [i, p] of e.pictures.entries()) {
        if (isTest(p.phone) !== test) continue;
        const data = await read(p.id);
        if (!data) continue;
        const { id: _, phone, takenAt, dart, board, tips, moved, model, app, why, game, turn, width, height } = p;
        const letter = letterOf(phone);
        const file = `${String(i + 1).padStart(4, "0")}-game${game}-turn${two(turn)}-${letter}-${why}.jpg`;
        yield { name: `${folder}/${file}`, data };
        const seconds = Math.round((takenAt - e.from) / 1000);
        const info = { file, phone: letter, game, turn, ...(dart !== null && { dart }), why, seconds, width, height };
        lines.push(JSON.stringify({ ...info, board, tips, moved, model, app, check: why === "empty" }));
      }
      const logs: string[] = [];
      for (const { phone, game, parts, lines, leftOut, start } of e.logs) {
        if (isTest(phone) !== test) continue;
        const data = await together(parts, readLog);
        if (!data) continue;
        const file = `log-game${game}-${letterOf(phone)}.jsonl`;
        yield { name: `${folder}/${file}`, data };
        logs.push(JSON.stringify({ file, phone: letterOf(phone), game, lines, start, leftOut }));
      }
      const visits = e.visits.map((v) => {
        const mine = e.pictures.filter((p) => p.game === v.game && p.turn === v.turn);
        return JSON.stringify({ ...v, check: needsCheck(v, mine) });
      });
      for (const [name, list] of [
        ["pictures", lines],
        ["visits", visits],
        ...(logs.length > 0 ? [["logs", logs] as const] : []),
        ...(kinds.length > 1 ? [["split", split(e, isTest, letterOf)] as const] : []),
      ] as const)
        yield { name: `${folder}/${name}.jsonl`, data: Buffer.from(list.map((l) => `${l}\n`).join("")) };
    }
  }
}
