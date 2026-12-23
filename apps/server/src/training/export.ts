import type { TrainingPicture } from "@knurl/protocol/training";
import type { Turn } from "@knurl/rules";
import type { ZipEntry } from "./zip";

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

export interface StoredEvening {
  id: string;
  from: number;
  testOnly: boolean;
  /** In the order in which they are called A, B and so on. */
  phones: number[];
  pictures: StoredPicture[];
  visits: StoredVisit[];
}

const README = `Training pictures from a Knurl server.

One folder per evening, in "training" or, for evenings that must never be trained on, in "test-only".

pictures.jsonl: one line per picture.
  file, phone (A, B, ...), game (1 for the first of the evening) and turn (from 0, over all players)
  why: dart (the camera counted a dart, "dart" says which one of the visit), out (the darts are coming out),
       empty (an empty board), person (someone changed the score), no-board (the board wasn't found)
  seconds: since the first picture of the evening
  board: the four points the model found, on the outer edge of the double ring at the wires 5/20 (top), 17/3 (bottom),
         8/11 (left) and 13/6 (right), in pixels of the picture; null when it found none, and then the picture is
         the whole middle of the camera's view, whatever the reason
  tips: the darts the model saw, in pixels
  moved: the camera stands somewhere else than at the picture before
  model and app: the versions
  check: an empty board at the start of a game. The phone takes it for empty because the model sees no darts, so one
         that the model misses can still be in it. Don't train on it before someone has looked at it

visits.jsonl: one line per visit in the score.
  game and turn: the same numbers as for the pictures
  darts: how the visit ended up in the score, with positions in mm from the bull where they are known (y down), or a
         total. "auto" marks a miss that was filled in when the visit ended
  camera: what the cameras had made of it before a person changed it; null when nobody did, or when that isn't known
  complete: false when not every change was followed: saving started halfway, a change was missed, or the turn was
            undone and maybe played again. Then it isn't known who entered these darts, and some of the pictures may
            show other ones
  check: it isn't certain that these darts belong to the pictures, because complete is false, because a picture shows
         a dart that isn't in the score, or because what a camera saw last isn't all that is in the score. Don't train
         or test on these before someone has looked at them. A visit of which only a total was entered has it too, and
         can't be used at all: nobody knows where those darts landed

A visit that nobody changed isn't always right: a mistake may not have been noticed.
`;

const isDarts = (turn: Turn): turn is Extract<Turn, readonly unknown[]> => Array.isArray(turn);
/** Later on, the camera has seen the darts come out before it calls the board empty. Not in a game's first turn. */
const perhapsEmpty = ({ why, turn }: StoredPicture) => why === "empty" && turn === 0;
const two = (n: number) => String(n).padStart(2, "0");

/** Whether these darts may not be the ones in the pictures: then someone has to look first. */
function needsCheck(visit: StoredVisit, pictures: StoredPicture[]): boolean {
  if (!visit.complete || !isDarts(visit.darts)) return true;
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

/** Everything in the download. `read` gives a picture's file, or null when it was deleted in the meantime. */
export async function* exportEntries(
  evenings: Iterable<StoredEvening>,
  read: (id: string) => Promise<Uint8Array | null>,
): AsyncGenerator<ZipEntry> {
  yield { name: "README.txt", data: Buffer.from(README) };
  for (const e of evenings) {
    const folder = `${e.testOnly ? "test-only" : "training"}/${new Date(e.from).toISOString().slice(0, 10)}-${e.id}`;
    const lines: string[] = [];
    for (const [i, p] of e.pictures.entries()) {
      const data = await read(p.id);
      if (!data) continue;
      const { id: _, phone, takenAt, dart, board, tips, moved, model, app, why, game, turn, width, height } = p;
      const letter = String.fromCharCode(65 + e.phones.indexOf(phone));
      const file = `${String(i + 1).padStart(4, "0")}-game${game}-turn${two(turn)}-${letter}-${why}.jpg`;
      yield { name: `${folder}/${file}`, data };
      const seconds = Math.round((takenAt - e.from) / 1000);
      const info = { file, phone: letter, game, turn, ...(dart !== null && { dart }), why, seconds, width, height };
      lines.push(JSON.stringify({ ...info, board, tips, moved, model, app, check: perhapsEmpty(p) }));
    }
    const visits = e.visits.map((v) => {
      const mine = e.pictures.filter((p) => p.game === v.game && p.turn === v.turn);
      return JSON.stringify({ ...v, check: needsCheck(v, mine) });
    });
    for (const [name, list] of [
      ["pictures", lines],
      ["visits", visits],
    ] as const)
      yield { name: `${folder}/${name}.jsonl`, data: Buffer.from(list.map((l) => `${l}\n`).join("")) };
  }
}
