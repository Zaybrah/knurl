import { describe, expect, it } from "vitest";
import type { Seen, Source } from "./format";
import { NOTHING, picture, sees, source, thrown, tip, turn } from "./made-up";
import { compare, resultOf as made, textOf, type Versions } from "./result";
import { asKnown, inWords } from "./words";

const resultOf = (s: Source, model: string, seen: Map<string, Seen>, versions: Versions = V) =>
  made(s, model, seen, versions);

const all = source(
  turn("1", thrown("T20"), thrown("S5")),
  turn("2", thrown("T20", { or: ["S20"] })),
  turn("3", thrown("S3")),
  turn("4", thrown("S7", { hidden: true }), thrown("S9")),
);
const V = { detector: "d1", rules: "r1" };
const saw = (...seen: Seen[]) => new Map(seen.map((s, i) => [`hash of ${i + 1}`, s]));
const MIXED = saw(
  sees(tip("T20"), tip("S5")),
  sees(tip("T20", 0.9, 0, 12)),
  sees(tip("S3", 0.2), tip("S17")),
  sees(tip("S9")),
);

describe("a result", () => {
  it("counts turns, darts and causes", () => {
    const { totals } = resultOf(all, "a", MIXED);
    expect(totals).toMatchObject({
      turns: { right: 2, of: 4 },
      exactTurns: 1,
      darts: { right: 4, of: 6 },
      exactDarts: 3,
    });
    expect(totals.causes).toEqual({ "no-board": 0, hidden: 1, missed: 1, "wrong-segment": 0 });
    expect(totals.extra).toBe(1);
    expect(resultOf(all, "a", saw(NOTHING, NOTHING, NOTHING, NOTHING)).totals.causes["no-board"]).toBe(6);
  });

  it("is the same text for the same photos and model, whenever the model looked at which one", () => {
    const text = textOf(resultOf(all, "a", MIXED));
    expect(textOf(resultOf(all, "a", new Map([...MIXED].reverse())))).toBe(text);
    expect(textOf(resultOf(all, "b", MIXED))).not.toBe(text);
  });

  it("can be worked out again from what is saved in it", () => {
    const board = sees().calibration;
    const known = source({ ...turn("1", thrown("T20")), pictures: [picture("1", { shows: 1, board })] });
    const first = resultOf(known, "a", saw(sees(tip("T20"))));
    const saved = JSON.parse(textOf(first)) as typeof first;
    expect(saved.turns[0]!.board).toEqual(board);
    expect(resultOf(known, "a", saw(saved.turns[0]!.seen))).toEqual(first);
  });

  it("keeps turns without a usable picture apart", () => {
    const without = { ...turn("5", thrown("S1")), pictures: [picture("5", { shows: 0 })] };
    const { totals, withoutPicture } = resultOf(source(...all.turns, without), "a", MIXED);
    expect(withoutPicture).toEqual(["5"]);
    expect(totals.turns.of).toBe(4);
  });

  it("isn't there before the model has looked at every picture", () => {
    expect(() => resultOf(all, "a", new Map([...MIXED].slice(1)))).toThrow("1.jpg");
  });
});

describe("two models", () => {
  const right = saw(sees(tip("T20"), tip("S5")), sees(tip("T20")), sees(tip("S3")), sees(tip("S9")));
  const [mixed, better] = [resultOf(all, "a", MIXED), resultOf(all, "b", right)];

  it("are compared turn by turn", () => {
    expect(compare(better, mixed)).toEqual({
      ...{ both: ["1", "2"], onlyFirst: ["3"], onlySecond: [], neither: ["4"] },
      ...{ chance: 1, canBeChance: true },
    });
    expect(compare(mixed, better)).toMatchObject({ onlyFirst: [], onlySecond: ["3"] });
  });

  it("aren't compared on other photos", () => {
    const other = resultOf(source(...all.turns.slice(1)), "b", right);
    expect(() => compare(mixed, other)).toThrow("same photos");
  });

  it("aren't compared when the code changed in between", () => {
    for (const versions of [
      { ...V, detector: "d2" },
      { ...V, rules: "r2" },
    ]) {
      const later = resultOf(all, "b", right, versions);
      expect(later.versions).toEqual(versions);
      expect(() => compare(mixed, later)).toThrow("different versions");
    }
  });

  it("differ for certain from 6 turns against 0", () => {
    const against = (n: number) => {
      const photos = source(...Array.from({ length: n }, (_, i) => turn(String(i + 1), thrown("T20"))));
      const look = (s: Seen) => saw(...photos.turns.map(() => s));
      return compare(resultOf(photos, "a", look(sees(tip("T20")))), resultOf(photos, "b", look(sees()))).canBeChance;
    };
    expect([5, 6].map(against)).toEqual([true, false]);
  });
});

it("says whether a model still gives the known figures", () => {
  const { totals } = resultOf(all, "a", MIXED);
  const known = { darts: 4, extra: 1, turns: 2 };
  expect(asKnown(totals, known)).toBe("Yes");
  expect(asKnown(totals, undefined)).toBe("Not known");
  expect(asKnown(totals, { ...known, darts: 5 })).toBe(
    "No. It was 5 darts right, 1 that isn't there, and 2 turns right.",
  );
  expect(asKnown(totals, { ...known, extra: 2 })).toContain("2 that aren't there");
  expect(asKnown(totals, { ...known, turns: 1 })).toContain("1 turn right");
});

describe("in words", () => {
  const says = (counts: number[], canBeChance: boolean, boardIsKnown = false) => {
    const [both, onlyFirst, onlySecond, neither] = counts.map((n) => Array<string>(n).fill("")) as [
      ...[string[], string[], string[], string[]],
    ];
    return inWords({ both, onlyFirst, onlySecond, neither, canBeChance }, ["0.4.0", "0.3.0"], boardIsKnown);
  };

  it("says when a difference can be chance", () => {
    expect(says([9, 2, 0, 3], true)).toEqual({
      title: "0.4.0 got more turns right, but that can be chance",
      reason:
        "It got 2 turns right that 0.3.0 got wrong, and 0.3.0 got none that 0.4.0 got wrong. " +
        "With 14 turns, only a big difference is certain.",
    });
    expect(says([90, 1, 12, 0], false)).toEqual({
      title: "0.3.0 is better on these photos",
      reason: "It got 12 turns right that 0.4.0 got wrong, and 0.4.0 got 1 that 0.3.0 got wrong.",
    });
  });

  it("says when the models know the boards", () => {
    expect(says([90, 12, 1, 0], false, true).title).toBe("0.4.0 got more turns right, on boards it knows");
    expect(says([90, 2, 1, 7], true, true).title).toBe(
      "0.4.0 got more turns right, on boards it knows. That can be chance",
    );
  });

  it("says when there is no difference", () => {
    const title = "Both got the same number of turns right";
    expect(says([99, 0, 0, 1], true)).toEqual({ title, reason: "They got the same turns right." });
    expect(says([98, 1, 1, 0], true)).toEqual({ title, reason: "Each got 1 turn right that the other got wrong." });
  });
});
