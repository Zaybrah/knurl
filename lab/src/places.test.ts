import { CALIBRATION_MM } from "@knurl/detector-onnx";
import { describe, expect, it } from "vitest";
import type { Picture, Seen, Turn } from "./format";
import { judge } from "./judge";
import { BOARD_POINTS, inPicture, NOTHING, sees, thrown, tip, turn } from "./made-up";
import { boardCrop, boardIn, closeUp, guessedBy, isInside, isWrong, marksOf, rowsOf, wiresOf } from "./places";
import type { SavedTurn } from "./result";

const saved = (t: Turn, seen: Seen, board: Picture["board"] = null): SavedTurn => ({
  ...judge(t, { ...t.pictures[0]!, board }, seen),
  ...{ picture: "", board, seen },
});
const one = turn("1", thrown("T20"));

describe("the board in a photo", () => {
  it("is the real one, or else what a model found", () => {
    const real = BOARD_POINTS.map((p) => ({ x: p.x + 1, y: p.y }));
    expect(boardIn([saved(one, sees(tip("T20")), real)])).toBe(real);
    expect(boardIn([saved(one, NOTHING), saved(one, sees(tip("T20")))])).toBe(BOARD_POINTS);
    expect(boardIn([saved(one, NOTHING)])).toBeNull();
    expect(boardCrop([saved(one, NOTHING)])).toBeNull();
  });

  it("is told apart when it is only what a model found", () => {
    const seen = saved(one, sees(tip("T20")));
    expect(guessedBy([seen, seen])).toBe(0);
    expect(guessedBy([saved(one, NOTHING), seen])).toBe(1);
    expect(guessedBy([saved(one, NOTHING)])).toBeNull();
    expect(guessedBy([saved(one, sees(), BOARD_POINTS)])).toBeNull();
  });

  it("fills the crop but for a fifth", () => {
    const crop = boardCrop([saved(one, sees())])!;
    // The ring is 340 mm, at 1.4 pixels for each.
    expect(crop.size).toBeCloseTo(1.2 * 340 * 1.4, 0);
    expect([crop.x + crop.size / 2, crop.y + crop.size / 2].map(Math.round)).toEqual([400, 400]);
    expect(isInside(crop, { x: 400, y: 400 })).toBe(true);
    expect(isInside(crop, { x: crop.x - 1, y: 400 })).toBe(false);
  });

  it("is close up in 60 mm around a dart", () => {
    const place = inPicture({ x: 50, y: -90 });
    const crop = closeUp([saved(one, sees())], place)!;
    expect(crop.size).toBeCloseTo(60 * 1.4, 5);
    expect(crop.x + crop.size / 2).toBeCloseTo(place.x, 5);
    expect(closeUp([saved(one, NOTHING)], place)).toBeNull();
  });

  it("has its wires where the points say", () => {
    const wires = wiresOf(BOARD_POINTS);
    expect(wires).toHaveLength(6 + 20);
    // The outer ring goes through the calibration points, and so do four of the spokes.
    const ends = wires.slice(6).map((w) => w[1]!);
    for (const p of CALIBRATION_MM.map(inPicture))
      expect(Math.min(...ends.map((e) => Math.hypot(e.x - p.x, e.y - p.y)))).toBeCloseTo(0, 5);
    expect(wires[0]![0]).toEqual(wires[0]!.at(-1));
  });
});

describe("the lines of the table", () => {
  it("are the thrown darts, and then what isn't there, once for both models", () => {
    const turns = [
      saved(one, sees(tip("T20"), tip("S3"), tip("S17", 0.8))),
      saved(one, sees(tip("T20"), tip("S17", 0.8, 5), tip("S11", 0.7))),
    ];
    const rows = rowsOf(turns);
    expect(rows).toEqual([{ dart: 0 }, { extra: [1, null] }, { extra: [2, 1] }, { extra: [null, 2] }]);
    expect(rows.map((r) => isWrong(turns, r))).toEqual([false, true, true, true]);
    expect(rowsOf([turns[1]!])).toEqual([{ dart: 0 }, { extra: [1] }, { extra: [2] }]);
  });
});

describe("the signs", () => {
  const marks = (...seen: Seen[]) => {
    const turns = seen.map((s) => saved(one, s));
    return marksOf(turns, rowsOf(turns));
  };

  it("are quiet for a dart that both have right", () => {
    expect(marks(sees(tip("T20")), sees(tip("T20"))).map((m) => [m.who, m.quiet, m.dashed])).toEqual([
      [0, true, false],
      [1, true, false],
      ["thrown", true, false],
    ]);
  });

  it("are loud for what is wrong, dashed for what wasn't counted, and nothing for what wasn't seen", () => {
    expect(marks(sees(tip("T20")), sees(tip("T20", 0.2))).map((m) => [m.who, m.quiet, m.dashed])).toEqual([
      [0, true, false],
      [1, false, true],
      ["thrown", false, false],
    ]);
    expect(marks(sees(), NOTHING).map((m) => m.who)).toEqual(["thrown"]);
    expect(marks(sees(tip("T20"), tip("S3")))[1]).toMatchObject({ who: 0, row: 1, quiet: false, dashed: false });
  });

  it("stand in the photo and on the board", () => {
    const mark = marks(sees(tip("T20"))).at(-1);
    expect(mark!.photo).toEqual(inPicture({ x: tip("T20").boardX, y: tip("T20").boardY }));
    expect(mark!.board.y).toBeCloseTo(tip("T20").boardY, 5);
    // With the place in mm, it stands in the photo where the board is.
    const inMm = turn("1", thrown("T20", { place: { mm: { x: 0, y: -100 } } }));
    const turns = [saved(inMm, sees())];
    expect(marksOf(turns, rowsOf(turns))[0]!.photo!.y).toBeCloseTo(400 - 140, 5);
    // Without a board nobody knows where on it that was: then the middle of the segment.
    const lost = [saved(one, NOTHING)];
    expect(marksOf(lost, rowsOf(lost))[0]).toMatchObject({
      dashed: true,
      board: { y: expect.closeTo(-102.4) as number },
    });
  });
});
