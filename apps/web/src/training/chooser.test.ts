import { applyHomography, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PictureChooser, type Choice, type Look, type Score } from "./chooser";
import { boardShift } from "../boardShift";
import { countWholeView } from "./phone";
import { boardSquare, pictureSide, toPicture, wholeSquare } from "./square";

const FRAME = { width: 1920, height: 1080 };
/** Where the four points are with the bull at (x, y) and so many pixels for a mm. */
const seenAt = (x = 960, y = 540, scale = 1.5): Point[] =>
  CALIBRATION_MM.map((p) => ({ x: x + p.x * scale, y: y + p.y * scale }));

let taken: Choice[];
let kept: Choice[];
let still: boolean;
let now: number;
let place: Score | null;
let board: Point[] | null;
let chooser: PictureChooser;
/** Everyone in the room is told, so pictures may be made. */
let makes: boolean;
/** The model takes something on the edge of the board for a dart, in every look. */
let print: boolean;
beforeEach(() => {
  [taken, kept, still, now, makes, print] = [[], [], true, 0, true, false];
  place = { game: "g1", turn: 0, darts: 0, segments: [] };
  board = seenAt();
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
  });
  chooser = start();
});
afterEach(() => void vi.unstubAllGlobals());

const start = () =>
  new PictureChooser({
    take: (c) => taken.push(c),
    keep: (c) => kept.push(c),
    takeKept: () => taken.push(kept.at(-1)!),
    isStill: () => still,
    countWhole: () => countWholeView(now),
  });

/** So many looks, 100 ms apart, with so many darts in the board. */
function look(times: number, darts = 0) {
  for (let i = 0; i < times; i++) {
    now += 100;
    const result: Look = {
      boardFound: board !== null,
      calibration: (board ?? seenAt()).map((p) => ({ ...p, confidence: board ? 0.9 : 0.01 })),
      darts: [
        ...Array.from({ length: board ? darts : 0 }, (_, n) => ({
          ...{ x: 900 + 20 * n, y: 500, segment: "S20" as const, confidence: 0.9 },
        })),
        ...(board && print ? [{ x: 960, y: 250, segment: "MISS" as const, confidence: 0.7 }] : []),
      ],
      frame: FRAME,
    };
    chooser.look(result, place, now, makes);
  }
}
/** A dart that lands: it counts at the third look. */
function dart(nth: number, segment = "S20") {
  look(3, nth);
  chooser.event({ type: "dart", dart: { segment, x: 0, y: -130 } }, now);
  tap(segment);
}
/** A dart in the score, from whoever. */
function tap(segment = "S20") {
  if (place) place = { ...place, darts: place.darts + 1, segments: [...place.segments, segment] };
}
/** The darts are pulled, which counts at the fifth look; then it is the next player's turn. */
function takeout() {
  look(5);
  chooser.event({ type: "takeout" }, now);
  next();
}
/** The next player's turn, also when someone presses Next. */
function next() {
  if (place) place = { ...place, turn: place.turn + 1, darts: 0, segments: [] };
}
const shown = () => taken.map((c) => [c.why, c.turn, ...(c.dart ? [c.dart] : []), ...(c.whole ? ["whole"] : [])]);

describe("which moments", () => {
  it("takes the empty board once, each dart, and what was in the board before the darts came out", () => {
    look(20);
    dart(1);
    look(10, 1);
    dart(2);
    look(10, 2);
    dart(3);
    look(30, 3);
    takeout();
    look(20);
    dart(1);
    expect(shown()).toEqual([
      ["empty", 0],
      ["dart", 0, 1],
      ["dart", 0, 2],
      ["dart", 0, 3],
      ["out", 0],
      ["dart", 1, 1],
    ]);
    expect(taken[4]!.look.darts).toHaveLength(3);
    // The last one with all darts, at most a second old.
    expect(taken[4]!.at).toBeGreaterThan(taken[3]!.at + 2000);
  });

  it("doesn't take the same darts twice when they are pulled right after the third", () => {
    look(5);
    dart(1);
    dart(2);
    dart(3);
    look(15, 3);
    takeout();
    expect(shown().map(([why]) => why)).toEqual(["empty", "dart", "dart", "dart"]);
  });

  it("takes nothing while no game is being played, and nothing of before", () => {
    place = null;
    look(20);
    dart(1);
    look(30, 1);
    board = null;
    look(300);
    board = seenAt();
    look(5, 1);
    expect(taken).toEqual([]);
    place = { game: "g1", turn: 0, darts: 0, segments: [] };
    look(30, 1);
    takeout();
    expect(taken).toEqual([]);
  });

  it("takes the empty board again in the next game, and when the camera has moved", () => {
    look(20);
    board = seenAt(975);
    look(20);
    // 10 mm: someone may have touched the board.
    expect(taken.map((c) => c.moved)).toEqual([false]);
    board = seenAt(1000);
    look(20);
    expect(taken.map((c) => c.moved)).toEqual([false, true]);
    place = { game: "g2", turn: 0, darts: 0, segments: [] };
    look(20);
    expect(shown()).toHaveLength(3);
  });

  it("waits until the board is still, but not longer than two seconds for a dart", () => {
    look(5);
    look(2, 1);
    board = seenAt(970);
    look(1, 1);
    chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    expect(shown()).toEqual([["empty", 0]]);
    look(1, 1);
    expect(shown().at(-1)).toEqual(["dart", 0, 1]);
    const { at } = taken.at(-1)!;
    expect(at).toBe(now);

    for (let i = 0; i < 30; i++) {
      board = seenAt(970 + 10 * (i % 2));
      look(1, 2);
      if (i === 2) chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    }
    board = seenAt(970);
    look(3, 2);
    expect(taken.filter((c) => c.why === "dart")).toHaveLength(1);
  });

  it("takes a dart that hides another one", () => {
    look(5);
    dart(1);
    look(3, 1);
    chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    expect(shown().at(-1)).toEqual(["dart", 0, 2]);
  });

  it("calls two darts in one look the second", () => {
    look(5);
    look(3, 2);
    for (let i = 0; i < 2; i++) chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    look(5, 2);
    // The first is taken at once, and so is the second: the same frame, with both darts in it.
    expect(shown().slice(1)).toEqual([
      ["dart", 0, 1],
      ["dart", 0, 2],
    ]);
  });
});

describe("when saving begins in the middle of a visit", () => {
  it("doesn't say which dart it is, because it never saw the ones before", () => {
    tap("T19");
    look(5, 1);
    dart(2);
    dart(3);
    expect(shown()).toEqual([
      ["dart", 0],
      ["dart", 0],
    ]);
    look(30, 3);
    takeout();
    // It has seen those come out, so it knows the next visit from its beginning.
    dart(1);
    expect(shown().slice(2)).toEqual([
      ["out", 0],
      ["dart", 1, 1],
    ]);
  });

  it("doesn't say it with nothing in the score either: it can be a dart of the visit before", () => {
    dart(1);
    expect(shown()).toEqual([["dart", 0]]);
  });

  it("says it once it has seen the board empty, also when somebody entered the dart before the camera counts it", () => {
    look(5);
    tap();
    look(3, 1);
    chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    expect(shown().at(-1)).toEqual(["dart", 0, 1]);
  });

  it("doesn't say it either when the detector started again during the visit", () => {
    look(5);
    dart(1);
    chooser.event({ type: "status", status: "starting" }, now);
    // The first can have been taken out meanwhile.
    dart(1);
    expect(shown()).toEqual([
      ["empty", 0],
      ["dart", 0, 1],
      ["dart", 0],
    ]);
  });
});

describe("with print on the board that the model takes for a dart", () => {
  beforeEach(() => void (print = true));
  /** The phone counted a dart while nothing was made, so it doesn't know whose that is. */
  const lost = () => {
    look(5);
    chooser.pause();
    chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    tap();
  };

  it("begins again once the darts are out, and not only after a reload", () => {
    lost();
    look(20, 1);
    expect(shown()).toEqual([]);
    takeout();
    dart(1);
    expect(shown()).toEqual([["dart", 1, 1]]);
  });

  it("waits until the detector says that they are out: it can be a real dart in that place", () => {
    lost();
    next();
    look(50);
    dart(1);
    expect(shown()).toEqual([]);
  });

  it("isn't misled when the darts of one visit come out, and one of another stays", () => {
    lost();
    look(5, 1);
    chooser.event({ type: "takeout" }, now);
    next();
    dart(2);
    expect(shown()).toEqual([]);
  });

  it("isn't misled either when they come out while it doesn't look", () => {
    lost();
    chooser.event({ type: "takeout" }, now);
    next();
    dart(2);
    expect(shown()).toEqual([]);
  });

  it("makes no picture of an empty board: it can be a dart", () => {
    look(50);
    expect(shown()).toEqual([]);
  });
});

describe("before everyone is told", () => {
  beforeEach(() => {
    makes = false;
    look(5);
  });

  it("makes and keeps nothing, and then still takes the dart that is in the board, but not of the first look", () => {
    dart(1);
    look(30, 1);
    expect([taken, kept]).toEqual([[], []]);
    makes = true;
    // The phone can have made this frame before that.
    look(1, 1);
    expect([taken, kept]).toEqual([[], []]);
    look(1, 1);
    expect(shown()).toEqual([["dart", 0, 1]]);
    expect(taken[0]!.at).toBe(now);
    // And from here on everything is as always.
    dart(2);
    look(30, 2);
    takeout();
    expect(shown().slice(1)).toEqual([
      ["dart", 0, 2],
      ["out", 0],
    ]);
  });

  it("takes one picture when more darts were counted, with the number of the last one", () => {
    dart(1);
    dart(2);
    makes = true;
    look(20, 2);
    expect(shown()).toEqual([["dart", 0, 2]]);
  });

  it("waits for 10 seconds, and after that only takes what comes next", () => {
    dart(1);
    look(98, 1);
    makes = true;
    look(2, 1);
    expect(shown()).toEqual([["dart", 0, 1]]);

    [chooser, taken.length, makes] = [start(), 0, false];
    dart(2);
    look(99, 2);
    makes = true;
    look(30, 2);
    expect(shown()).toEqual([]);
    takeout();
    expect(shown()).toEqual([["out", 0]]);
  });

  it("takes nothing when the next player is up by then", () => {
    dart(1);
    next();
    makes = true;
    look(50, 1);
    expect(shown()).toEqual([]);
  });

  it("takes nothing while someone takes them out, or when they are out", () => {
    dart(1);
    dart(2);
    makes = true;
    look(5, 1);
    expect(shown()).toEqual([]);
    // It was only an arm.
    look(1, 2);
    expect(shown()).toEqual([["dart", 0, 2]]);

    [chooser, taken.length, makes] = [start(), 0, false];
    dart(1);
    takeout();
    makes = true;
    look(10);
    dart(1);
    expect(shown()).toEqual([["dart", 1, 1]]);
  });

  it("begins again when it may not make any for a while, without what it kept", () => {
    makes = true;
    look(5);
    dart(1);
    look(30, 1);
    expect(kept.length).toBeGreaterThan(0);
    const before = taken.length;
    chooser.follow();
    // Seen in the last look, before the next one.
    chooser.event({ type: "dart", dart: { segment: "S20" } }, now);
    makes = false;
    look(5);
    chooser.event({ type: "takeout" }, now);
    expect(taken).toHaveLength(before);
  });

  it("counts the ten seconds without a board again when it stopped only between two looks", () => {
    makes = true;
    look(3);
    board = null;
    look(99);
    chooser.follow();
    // This frame can be from before everyone was told again.
    look(5);
    expect(taken.filter((c) => c.whole)).toEqual([]);
    look(97);
    expect(taken.filter((c) => c.whole)).toHaveLength(1);
  });

  it("doesn't look whether the picture is still, and counts the ten seconds without a board from then on", () => {
    board = null;
    const asked = vi.fn(() => true);
    chooser = new PictureChooser({
      ...{ take: (c) => taken.push(c), keep: (c) => kept.push(c), takeKept: () => undefined },
      ...{ isStill: asked, countWhole: () => true },
    });
    look(200);
    expect(asked).not.toHaveBeenCalled();
    makes = true;
    look(99);
    expect(taken).toEqual([]);
    look(3);
    expect(shown()).toEqual([["no-board", 0, "whole"]]);
  });
});

describe("whose darts are in the board", () => {
  it("never gives darts of an earlier visit to the next player", () => {
    look(5);
    dart(1);
    dart(2);
    look(10, 2);
    // Someone presses Next while the darts are still in the board.
    next();
    look(50, 2);
    dart(3);
    chooser.person(place!, now);
    look(20, 3);
    expect(shown().filter(([, turn]) => turn === 1)).toEqual([]);
    look(5);
    chooser.event({ type: "takeout" }, now);
    // From before Next was pressed.
    expect(kept.every((c) => c.turn === 0)).toBe(true);
    dart(1);
    expect(shown().at(-1)).toEqual(["dart", 1, 1]);
  });

  it("starts again when the detector does", () => {
    look(5);
    dart(1);
    look(30, 1);
    chooser.event({ type: "status", status: "starting" }, now);
    const before = taken.length;
    takeout();
    expect(taken.slice(before).filter((c) => c.why === "out")).toEqual([]);
  });
});

describe("when someone changes the score", () => {
  it("takes the board at the next still look, not the frame that is being looked at now", () => {
    look(5);
    dart(1);
    const before = taken.length;
    chooser.person(place!, now);
    expect(taken).toHaveLength(before);
    look(1, 2);
    expect(shown().at(-1)).toEqual(["person", 0]);
    expect(taken.at(-1)!.look.darts).toHaveLength(2);
  });

  it("takes the whole view when the board has been gone for three seconds, and only when that is still", () => {
    look(5);
    board = null;
    look(5);
    chooser.person(place!, now);
    look(24);
    expect(shown()).toEqual([["empty", 0]]);
    still = false;
    look(5);
    expect(shown()).toHaveLength(1);
    still = true;
    look(100);
    expect(shown().slice(1)).toEqual([["person", 0, "whole"]]);
  });

  it("forgets it after ten seconds without looks, and when the next player is up", () => {
    look(5);
    chooser.person(place!, now);
    now += 11_000;
    look(5);
    chooser.person(place!, now);
    next();
    look(5);
    expect(shown()).toEqual([["empty", 0]]);
  });
});

describe("the empty board", () => {
  const empties = () => taken.filter((c) => c.why === "empty").length;

  it("isn't taken with a dart in the score that the model doesn't see", () => {
    look(2);
    tap();
    chooser.person(place!, now);
    look(50);
    expect(shown()).toEqual([["person", 0]]);
    // Undone again: the dart itself can still be there.
    place = { ...place!, darts: 0, segments: [] };
    look(50);
    expect(empties()).toBe(0);
  });

  it("isn't taken after Next, and also not after a takeout of fewer darts than there were", () => {
    look(2);
    tap();
    next();
    look(50);
    expect(empties()).toBe(0);
    // The camera sees one of two darts, and that one comes out.
    dart(1);
    tap();
    look(5, 1);
    takeout();
    look(50);
    expect(empties()).toBe(0);
    // It saw all of them come out.
    dart(1, "T20");
    dart(2, "S5");
    dart(3, "S1");
    look(5, 3);
    takeout();
    look(50);
    expect(empties()).toBe(1);
  });

  it("isn't taken after a visit in which the camera may have missed a dart", () => {
    place = { game: "g1", turn: 1, darts: 0, segments: [] };
    // The score has two as well: nobody knows yet whether there is a third.
    dart(1);
    dart(2);
    look(5, 2);
    takeout();
    look(50);
    expect(empties()).toBe(0);
    // It took a flight for the third dart, and someone put the real one in the score.
    dart(1);
    dart(2);
    dart(3, "S5");
    place = { ...place, segments: ["S20", "S20", "MISS"] };
    look(5, 3);
    takeout();
    look(50);
    expect(empties()).toBe(0);
    // A total doesn't say which darts.
    dart(1);
    dart(2);
    dart(3);
    place = { ...place, segments: [] };
    look(5, 3);
    takeout();
    look(50);
    expect(empties()).toBe(0);
  });

  it("isn't taken when the page opens in the middle of a game", () => {
    place = { game: "g1", turn: 7, darts: 0, segments: [] };
    look(50);
    expect(taken).toEqual([]);
  });
});

describe("when the board is gone", () => {
  it("takes the whole view after ten seconds, once for each time, and five times an hour", () => {
    look(5);
    board = null;
    look(99);
    expect(shown()).toHaveLength(1);
    look(300);
    expect(shown().slice(1)).toEqual([["no-board", 0, "whole"]]);
    for (let i = 0; i < 8; i++) {
      board = seenAt();
      look(3);
      board = null;
      look(150);
    }
    expect(shown().filter(([why]) => why === "no-board")).toHaveLength(5);
    // A reload doesn't start the count again.
    chooser = start();
    look(150);
    expect(shown().filter(([why]) => why === "no-board")).toHaveLength(5);
    now += 3_600_000;
    look(1);
    expect(shown().filter(([why]) => why === "no-board")).toHaveLength(6);
  });

  it("takes at most five in an hour together, also when someone taps every dart", () => {
    for (let visit = 0; visit < 120; visit++) {
      for (let i = 0; i < 3; i++) {
        board = null;
        tap();
        chooser.person(place!, now);
        look(60);
        board = seenAt();
        look(3);
      }
      next();
    }
    // Forty minutes.
    expect(taken.filter((c) => c.whole)).toHaveLength(5);
    now += 3_600_000;
    // And once for each time that it is gone, however often someone taps.
    board = null;
    for (let i = 0; i < 6; i++) {
      chooser.person(place!, now);
      look(50);
    }
    expect(taken.filter((c) => c.whole)).toHaveLength(6);
  });

  it("isn't too soon for someone who steps in front of the board after a tap", () => {
    look(5);
    chooser.person(place!, now);
    // The board isn't still, and then it is gone.
    for (let i = 0; i < 36; i++) {
      board = seenAt(960 + 20 * ((i + 1) % 2));
      look(1);
    }
    board = null;
    look(28);
    expect(taken.filter((c) => c.whole)).toEqual([]);
    look(5);
    expect(shown().at(-1)).toEqual(["person", 0, "whole"]);
  });

  it("takes nothing when it is back within ten seconds, as when darts are pulled", () => {
    look(5);
    dart(1);
    const before = taken.length;
    for (let i = 0; i < 5; i++) {
      board = null;
      look(90);
      board = seenAt();
      look(2, 1);
    }
    expect(taken.slice(before).filter((c) => c.whole)).toEqual([]);
  });

  it("starts counting when the game starts, not while people aim", () => {
    place = null;
    board = null;
    look(200);
    place = { game: "g1", turn: 0, darts: 0, segments: [] };
    look(99);
    expect(taken).toEqual([]);
    look(3);
    expect(taken).toHaveLength(1);
  });
});

describe("the square", () => {
  it("puts the double ring in the middle, at 58% of the side", () => {
    const square = boardSquare(seenAt(900, 500, 1.2), FRAME)!;
    expect(square.size).toBeCloseTo((2 * 170 * 1.2) / 0.58, 0);
    expect(square.x + square.size / 2).toBeCloseTo(900, 0);
    expect(square.y + square.size / 2).toBeCloseTo(500, 0);
  });

  it("stays inside the frame, and never asks for more pixels than the camera has", () => {
    for (const [x, y, scale] of [
      [200, 200, 1.5],
      [1800, 1000, 1.5],
      [960, 540, 3],
    ] as const) {
      const s = boardSquare(seenAt(x, y, scale), FRAME)!;
      expect(Math.min(s.x, s.y)).toBeGreaterThanOrEqual(0);
      expect(s.x + s.size).toBeLessThanOrEqual(FRAME.width + 1e-6);
      expect(s.y + s.size).toBeLessThanOrEqual(FRAME.height + 1e-6);
      expect(pictureSide(s)).toBeLessThanOrEqual(s.size);
    }
    expect(pictureSide(boardSquare(seenAt(1920, 1080, 5), { width: 3840, height: 2160 })!)).toBe(1080);
    expect(pictureSide(wholeSquare(FRAME))).toBe(1080);
  });

  it("keeps every point on the same spot of the board in the picture", () => {
    // Seen from the side, near the edge of a large frame, so that it is moved and made smaller.
    const h = homography(CALIBRATION_MM, [
      { x: 2900, y: 300 },
      { x: 2950, y: 2000 },
      { x: 2300, y: 1100 },
      { x: 3500, y: 1200 },
    ])!;
    const frame = { width: 3840, height: 2160 };
    const calibration = CALIBRATION_MM.map((p) => applyHomography(h, p));
    const square = boardSquare(calibration, frame)!;
    const tip = { x: 12, y: -103 };
    const inPicture = toPicture(applyHomography(h, tip), square);
    const toBoard = homography(
      calibration.map((p) => toPicture(p, square)),
      CALIBRATION_MM,
    )!;
    const back = applyHomography(toBoard, inPicture);
    expect(Math.hypot(back.x - tip.x, back.y - tip.y)).toBeLessThan(0.2);
    expect(inPicture.x).toBeGreaterThan(0);
    expect(inPicture.x).toBeLessThan(pictureSide(square));
  });

  it("measures how far the board moved in mm, whatever its size in the picture", () => {
    expect(boardShift(seenAt(963), seenAt())).toBeCloseTo(2);
    expect(boardShift(seenAt(503, 500, 0.5), seenAt(500, 500, 0.5))).toBeCloseTo(6);
    const line = CALIBRATION_MM.map(() => ({ x: 1, y: 1 }));
    expect(boardShift(seenAt(), line)).toBe(Infinity);
  });
});
