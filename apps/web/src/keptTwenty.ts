import type { TwentyCheck } from "@knurl/detector-onnx";
import { boardShift } from "./boardShift";
import type { BoardPlace } from "./twenty";

/**
 * On some boards the check is never sure, also when they hang straight. So the phone remembers that somebody said "20", also
 * after a reload. Nobody saw what happened to the phone in between: it only counts when the check finds the same as then,
 * with the board in the same place. See docs/decisions/0009-second-model-for-the-20.md for how these limits were chosen.
 */
const SAME_DEGREES = 4;
const SAME_MM = 10;
/** For one evening. */
const KEEP_MS = 12 * 3_600_000;

/** What both models found when somebody pressed "20", and when that was. */
export interface KeptTwenty extends BoardPlace {
  /** The six looks of the second model. Null without a board. */
  looks: ({ twenty: number; sure: number } | null)[];
  at: number;
}

const apart = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
const looksOf = ({ turned, sure }: TwentyCheck): KeptTwenty["looks"] =>
  turned.map((twenty, i) => (twenty === null ? null : { twenty, sure: sure[i] ?? 0 }));

/**
 * How much surer the second model is of the picture as it is than of the same one upside down, on average. The angles alone
 * don't tell those two apart: on some boards it finds a 20 at the top whatever is there.
 */
function surer(looks: KeptTwenty["looks"]): number {
  const mean = (of: KeptTwenty["looks"]) => of.reduce((sum, look) => sum + (look?.sure ?? 0), 0) / 3;
  return mean(looks.slice(0, 3)) - mean(looks.slice(3));
}

/** It found the same 20, and only wasn't sure whether the picture is upside down. */
const isUnsure = ({ why }: TwentyCheck) => why === "steady" || why === "surer";

/** What to remember of a "20" that somebody pressed, or null when it couldn't be trusted later. */
export function keepable(check: TwentyCheck, place: BoardPlace, at: number): KeptTwenty | null {
  const looks = looksOf(check);
  if (!isUnsure(check) || surer(looks) <= 0) return null;
  return { points: place.points, frame: place.frame, slant: check.slant, looks, at };
}

/** Whether what somebody said then still holds for what the check finds now. */
export function isAsThen(kept: KeptTwenty, check: TwentyCheck, place: BoardPlace, now: number): boolean {
  const looks = looksOf(check);
  if (!isUnsure(check) || !isFresh(kept.at, now) || apart(check.slant, kept.slant) > SAME_DEGREES) return false;
  const areSame = kept.looks.every((then, i) => {
    const look = looks[i] ?? null;
    return then && look ? apart(look.twenty, then.twenty) <= SAME_DEGREES : then === look;
  });
  return areSame && surer(looks) > 0 && isWhere(place, kept);
}

/** The board is in the same place in the picture. */
export const isWhere = (place: BoardPlace, kept: BoardPlace): boolean =>
  place.frame.width === kept.frame.width &&
  place.frame.height === kept.frame.height &&
  boardShift(place.points, kept.points) <= SAME_MM;

/** Not when the clock was set back since then: nobody knows how long ago it was. */
const isFresh = (at: number, now: number) => at <= now && now - at <= KEEP_MS;

/** Where the phone keeps it. */
export interface Keeps {
  load: () => KeptTwenty | null;
  save: (kept: KeptTwenty) => void;
  forget: () => void;
}
export const KEEPS_NOTHING: Keeps = { load: () => null, save: () => undefined, forget: () => undefined };

export const KEPT_KEY = "knurl.the20";
const isNumber = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const isKept = (k: Partial<KeptTwenty> | null): k is KeptTwenty =>
  !!k &&
  isNumber(k.at) &&
  isNumber(k.slant) &&
  isNumber(k.frame?.width) &&
  isNumber(k.frame.height) &&
  Array.isArray(k.points) &&
  k.points.length === 4 &&
  k.points.every((p) => isNumber(p.x) && isNumber(p.y)) &&
  Array.isArray(k.looks) &&
  k.looks.length === 6 &&
  k.looks.every((look) => look === null || (isNumber(look.twenty) && isNumber(look.sure)));

/**
 * In this browser, and nowhere else. `check`: the model that checked it, because another one can be sure of something else.
 * Another model that counts is no matter: if it chooses other wires, the board isn't in the same place (see isAsThen). So
 * that one is always written down as 0.4.0, as the page did when that was the one. Then it also holds after an update, and
 * an older page in another tab doesn't throw it away.
 */
export function keptTwenty(check: string, now: () => number = Date.now): Keeps {
  const models = `/models/knurl-darts-0.4.0.onnx ${check}`;
  const forget = () => {
    try {
      localStorage.removeItem(KEPT_KEY);
    } catch {
      // Then it was never kept.
    }
  };
  return {
    load: () => {
      try {
        const saved = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "null") as
          (Partial<KeptTwenty> & { by?: string }) | null;
        if (saved?.by === models && isKept(saved) && isFresh(saved.at, now())) return saved;
      } catch {
        // Not something that this page wrote, or the storage is blocked.
      }
      forget();
      return null;
    },
    save: (kept) => {
      try {
        localStorage.setItem(KEPT_KEY, JSON.stringify({ ...kept, by: models }));
      } catch {
        // Then it asks again after a reload.
      }
    },
    forget,
  };
}
