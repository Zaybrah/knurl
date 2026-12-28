import type { CalibrationPoint, Dart } from "@knurl/detector-onnx";
import type { DetectorEvent } from "@knurl/protocol/detector";
import type { TrainingReason } from "@knurl/protocol/training";
import { DARTS_PER_TURN } from "@knurl/rules";
import { boardShift } from "../boardShift";
import type { FrameSize } from "../cameraPicture";
import { looksEmpty } from "../emptyFirst";

/** Between two looks the board may seem to move this much, and still be still. */
export const STILL_MM = 3;
/** Further than this from the picture before, the camera or the board stands somewhere else. */
const MOVED_MM = 10;
/** A dart that just landed shakes the board: this long it may wait for a still picture. */
const DART_WAIT_MS = 2000;
/** Whoever changes the score often stands in front of the board. */
const PERSON_WAIT_MS = 10_000;
/** So long after a dart was counted it may still get a picture, once everyone in the room is told. */
const TOLD_WAIT_MS = 10_000;
/** When someone changes the score while the board has been gone for this long, the whole view is taken. */
const PERSON_WHOLE_MS = 3000;
/** Taking darts out normally takes less. */
const GONE_MS = 10_000;
/** How often the last picture with all darts is renewed. */
const KEEP_EVERY_MS = 1000;
/** Two pictures of the same darts within this time are the same picture. */
const SAME_MS = 2000;
/** One frame without darts can be a miss. */
const EMPTY_LOOKS = 3;

/** What the model saw in one frame. */
export interface Look {
  boardFound: boolean;
  calibration: CalibrationPoint[];
  darts: Pick<Dart, "x" | "y" | "segment" | "confidence">[];
  frame: FrameSize;
}

/** The visit that is being played. */
export interface Place {
  game: string;
  turn: number;
}

/** With how many darts of it are in the score, and which ones where that is known. */
export interface Score extends Place {
  darts: number;
  segments: readonly string[];
}

export interface Choice extends Place {
  why: TrainingReason;
  /** For a dart the camera counted: which one of the visit. Not when that isn't known: see `begun`. */
  dart?: number;
  /** The board wasn't found: the whole middle of the view, without points. */
  whole: boolean;
  moved: boolean;
  look: Look;
  /** When the camera saw it, in ms. */
  at: number;
}

export interface Hands {
  /** Make a picture of the frame that was just looked at. */
  take: (choice: Choice) => void;
  /** Put the frame that was just looked at aside, in place of the one before. */
  keep: (choice: Choice) => void;
  /** Make a picture of what was put aside. */
  takeKept: () => void;
  /** Whether the frame that was just looked at is the same as at the last call. Only asked without a board. */
  isStill: () => boolean;
  /** Whether there may be another one of the whole view, which then counts. */
  countWhole: () => boolean;
}

const same = (a: Place | null, b: Place | null) => a !== null && a.game === b?.game && a.turn === b.turn;

/** A picture that waits for the next still look. `late`: of a dart from before everyone was told. */
interface Wanted {
  why: "dart" | "person";
  place: Place;
  dart?: number;
  late?: boolean;
  since: number;
  /** For how long, in ms. */
  wait: number;
}

/**
 * Decides of which moments a picture is worth it. Only during a game, and only
 * when the board is still. Knows nothing of canvases or files, so that every rule can be tried without a camera.
 */
export class PictureChooser {
  /** The last look, when it saw the board. */
  private last: Look | null = null;
  private still = false;
  private place: Score | null = null;
  /** The darts this camera counted since they were last taken out, and the visit they are from. */
  private segments: string[] = [];
  private dartsOf: Place | null = null;
  private kept: Choice | null = null;
  private wanted: Wanted | null = null;
  private saved: Choice | null = null;
  /** Looks in a row without any dart, and those with nothing but spots outside the double ring. */
  private withoutDarts = 0;
  private withoutScore = 0;
  /**
   * It has seen the board empty since saving or the detector began. Until then that can have been in the middle of a
   * visit, with darts that it never saw, or with darts of the visit before in the board.
   */
  private begun = false;
  /** The last picture of the empty board. */
  private empty: Choice | null = null;
  /**
   * Nothing should be in the board that the model doesn't see: a game starts, or it saw all three darts of a visit come
   * out. It can still be wrong, so somebody looks at each of these pictures before they are used (see export.ts).
   */
  private clear = false;
  /** It saw the darts come out, so the next turn starts with an empty board. */
  private tookOut = false;
  private paused = false;
  /** Whether the last look could become a picture. Not while it only follows the darts (see `follow`). */
  private makes = false;
  /** Darts were missed: what is in the board can be from any visit, until it is empty. */
  private unsure = false;
  private gone: { since: number; done: boolean } | null = null;

  constructor(private readonly hands: Hands) {}

  private get counted(): number {
    return this.segments.length;
  }

  /**
   * Every look of the model. `place`: null while no game is being played. `makes`: false while a picture may not be made
   * yet.
   */
  look(look: Look, place: Score | null, at: number, makes = true): void {
    this.paused = false;
    // This frame can still be from before it was allowed: only the next one can become a picture.
    if (makes && !this.makes) this.last = this.gone = null;
    this.makes = makes;
    this.isClear(place);
    this.place = place;
    if (this.wanted && (!same(this.wanted.place, place) || at - this.wanted.since > this.wanted.wait))
      this.wanted = null;
    if (!look.boardFound) return this.without(look, at);
    this.gone = null;
    const before = this.last;
    this.last = look;
    this.still = before !== null && boardShift(look.calibration, before.calibration) <= STILL_MM;
    this.withoutDarts = look.darts.length === 0 ? this.withoutDarts + 1 : 0;
    this.withoutScore = looksEmpty(look) ? this.withoutScore + 1 : 0;
    if (this.withoutDarts >= EMPTY_LOOKS) this.isEmpty();
    if (!makes || !place || !this.still || this.unsure) return;
    if (this.wanted) this.takeWanted(at);
    else if (this.counted > 0) this.keep(at);
    else if (this.withoutDarts >= EMPTY_LOOKS && this.clear) this.takeEmpty(place, at);
  }

  /** What the detector made of the last look. Comes right after it, before the next. */
  event(e: DetectorEvent, at: number): void {
    if (e.type === "unsure" || e.type === "aside") return;
    // A person ended the visit before, and the board wasn't seen empty: those darts can still be there.
    if (e.type === "dart" && e.newVisit) {
      this.dartsAreOut();
      this.unsure = true;
    }
    if (this.paused && e.type === "dart") this.unsure = true;
    if (this.unsure && e.type === "dart") return;
    if (e.type === "dart") {
      if (this.counted === 0) this.dartsOf = this.place;
      this.segments.push(e.dart.segment);
      if (!this.place || this.wanted?.why === "person") return;
      const late = !this.makes;
      const wait = late ? TOLD_WAIT_MS : DART_WAIT_MS;
      const nth = this.begun ? { dart: this.counted } : {};
      this.wanted = { why: "dart", place: this.place, ...nth, late, since: at, wait };
      if (this.makes && this.still) this.takeWanted(at);
    } else if (e.type === "takeout") {
      // Print on the board can look like a dart in every look. The detector knows it from a real one there, which would
      // have to come out first.
      if (this.withoutScore >= EMPTY_LOOKS) this.isEmpty();
      const kept = this.kept;
      const already = this.saved && same(this.saved, kept) && kept!.at - this.saved.at < SAME_MS;
      this.clear = this.place !== null && same(this.dartsOf, this.place) && this.sawAll(this.place);
      this.tookOut = this.clear;
      this.dartsAreOut();
      if (kept && !already && this.place?.game === kept.game) {
        this.saved = kept;
        this.hands.takeKept();
      }
    } else if (e.status === "starting") {
      this.dartsAreOut();
      this.last = this.gone = null;
      this.still = this.begun = false;
    }
  }

  /**
   * Nothing is taken for now. What was seen before doesn't belong to what comes after. What a person did still does: that
   * comes from the room, and is only waiting for a picture.
   */
  pause(): void {
    this.paused = true;
    if (this.counted > 0) this.unsure = true;
    this.dartsAreOut();
    this.last = this.gone = this.place = null;
    this.still = this.clear = this.tookOut = false;
    this.withoutDarts = this.withoutScore = 0;
  }

  /** From here on it knows whose darts are in the board. */
  private isEmpty(): void {
    this.unsure = false;
    this.begun = true;
  }

  /**
   * Nothing may be made for now, but what is seen and counted goes on, so that it knows whose darts are in the board once
   * it may. Only while this phone hears of everything that happens in the game.
   */
  follow(): void {
    this.makes = false;
    this.kept = null;
  }

  /** Whether the board can still be called empty when the model sees nothing in it. When in doubt it can't. */
  private isClear(place: Score | null): void {
    const before = this.place;
    if (!place) this.clear = false;
    else if (before?.game !== place.game) this.clear = place.turn === 0;
    // Someone pressed Next: a dart that the model didn't see can still be in the board.
    else if (before.turn !== place.turn) this.clear = this.tookOut;
    if (before && place && !same(before, place)) this.tookOut = false;
    if (place && place.darts > 0) this.clear = false;
  }

  /** Someone changed the score of the visit that is being played: this is where the camera was wrong. */
  person(place: Place, at: number): void {
    // Not at once: the frame that is being looked at now isn't the one of the last look any more.
    this.wanted = { why: "person", place, since: at, wait: PERSON_WAIT_MS };
  }

  /**
   * With fewer than three darts, or when the score says something else, it can have missed one: that can still be there.
   */
  private sawAll({ segments }: Score): boolean {
    const list = (all: readonly string[]) => [...all].sort().join(" ");
    return this.counted === DARTS_PER_TURN && list(this.segments) === list(segments);
  }

  private dartsAreOut(): void {
    this.segments = [];
    this.dartsOf = this.kept = null;
    if (this.wanted?.why === "dart") this.wanted = null;
  }

  private choice(why: TrainingReason, place: Place, at: number): Choice {
    const look = this.last!;
    const from = this.saved;
    const moved = from !== null && boardShift(look.calibration, from.look.calibration) > MOVED_MM;
    return { why, game: place.game, turn: place.turn, whole: false, moved, look, at };
  }

  private take(choice: Choice): void {
    this.saved = choice;
    this.hands.take(choice);
  }

  private takeWanted(at: number): void {
    const { why, place, dart, late } = this.wanted!;
    // Darts of the visit before are still in the board: then it isn't a picture of one visit.
    if (this.counted > 0 && !same(this.dartsOf, place)) return;
    // Meanwhile someone can have begun to take them out.
    if (late && this.last!.darts.length < this.counted) return;
    this.wanted = null;
    this.take({ ...this.choice(why, place, at), ...(dart !== undefined && { dart }) });
  }

  private keep(at: number): void {
    const { darts } = this.last!;
    if (!same(this.dartsOf, this.place) || darts.length < this.counted) return;
    if (this.kept && at - this.kept.at < KEEP_EVERY_MS && this.kept.look.darts.length >= darts.length) return;
    this.kept = this.choice("out", this.place!, at);
    this.hands.keep(this.kept);
  }

  private takeEmpty(place: Place, at: number): void {
    const from = this.empty;
    const moved = from && boardShift(this.last!.calibration, from.look.calibration) > MOVED_MM;
    if (from?.game === place.game && !moved) return;
    this.empty = this.choice("empty", place, at);
    this.take(this.empty);
  }

  /** No board in this look. */
  private without(look: Look, at: number): void {
    this.last = null;
    this.still = false;
    this.withoutDarts = this.withoutScore = 0;
    if (!this.place || !this.makes) {
      this.gone = null;
      return;
    }
    this.gone ??= { since: at, done: false };
    if (this.gone.done) return;
    const person = this.wanted?.why === "person";
    // Someone who changes the score often stands in front of the board for a moment.
    if (at - this.gone.since < (person ? PERSON_WHOLE_MS : GONE_MS) || !this.hands.isStill()) return;
    if (!this.hands.countWhole()) return;
    this.gone.done = true;
    this.wanted = null;
    const { game, turn } = this.place;
    this.hands.take({ why: person ? "person" : "no-board", game, turn, whole: true, moved: false, look, at });
  }
}
