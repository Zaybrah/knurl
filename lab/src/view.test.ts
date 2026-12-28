import { describe, expect, it } from "vitest";
import { judge } from "./judge";
import { NOTHING, sees, source, thrown, tip, turn } from "./made-up";
import type { Seen, Turn } from "./format";
import { resultOf, type SavedTurn } from "./result";
import {
  briefly,
  causesOf,
  cellOf,
  countOf,
  groupsOf,
  extraCell,
  mostOften,
  pairsOf,
  partName,
  turnName,
  turnSays,
} from "./view";

const V = { detector: "d", rules: "r" };
const NAMES = ["new", "old"];
const saved = (t: Turn, seen: Seen): SavedTurn => ({
  ...judge(t, t.pictures[0]!, seen),
  ...{ picture: "", board: null, seen },
});

const FIVE = source(...["1", "2", "3", "4", "5"].map((id) => turn(id, thrown("T20"), thrown("S5"))));
const both = [tip("T20"), tip("S5")];
const resultsOf = (...models: Seen[][]) =>
  models.map((looks, m) => resultOf(FIVE, `model ${m}`, new Map(looks.map((s, i) => [`hash of ${i + 1}`, s])), V));
// 1: both right. 2: only the old one. 3 and 5: only the new one. 4: both wrong.
const two = resultsOf(
  [sees(...both), sees(both[0]!), sees(...both), sees(both[0]!, tip("S5", 0.2)), sees(...both)],
  [sees(...both), sees(...both), sees(both[1]!), NOTHING, sees(...both, tip("S17"))],
);

describe("the list", () => {
  const list = (part: Parameters<typeof groupsOf>[2]["part"], cause: Parameters<typeof groupsOf>[2]["cause"]) =>
    groupsOf(two, NAMES, { part, cause }).map((g) => [g.title, g.pairs.map((p) => p.id).join()]);

  it("begins with the turns that tell the models apart", () => {
    expect(pairsOf(two).map((p) => p.part)).toEqual(["both", "second", "first", "neither", "first"]);
    expect(list(null, null)).toEqual([
      ["Only new was right", "3,5"],
      ["Only old was right", "2"],
      ["Both wrong", "4"],
    ]);
  });

  it("shows one part, one cause, or both", () => {
    expect(list("both", null)).toEqual([["Both right", "1"]]);
    expect(list("first", null)).toEqual([["Only new was right", "3,5"]]);
    // In either model.
    expect(list(null, "missed")).toEqual([
      ["Only new was right", "3"],
      ["Only old was right", "2"],
      ["Both wrong", "4"],
    ]);
    expect(list(null, "extra")).toEqual([["Only new was right", "5"]]);
    expect(list(null, "no-board")).toEqual([["Both wrong", "4"]]);
    expect(list(null, "missed-uncounted")).toEqual([["Both wrong", "4"]]);
    expect(list("second", "missed-unseen")).toEqual([["Only old was right", "2"]]);
    expect(list("second", "extra")).toEqual([]);
  });

  it("goes by the most frequent cause with one model", () => {
    const [one] = resultsOf([NOTHING, sees(...both, tip("S17")), sees(...both), sees(both[0]!), NOTHING]);
    expect(groupsOf([one!], ["new"], { part: null, cause: null }).map((g) => [g.title, g.pairs.length])).toEqual([
      ["Board not found", 2],
      ["Missed", 1],
      ["Isn't there", 1],
    ]);
    expect(partName("both", ["new"])).toBe("Right");
  });

  it("has every wrong turn once, also an empty board that the model didn't find", () => {
    const empty = source(turn("1"), turn("2"), turn("3", thrown("T20")));
    const looks = [NOTHING, sees(), sees(tip("T20"), tip("S3"))];
    const result = resultOf(empty, "m", new Map(looks.map((s, i) => [`hash of ${i + 1}`, s])), V);
    const inList = (results: (typeof result)[]) =>
      groupsOf(results, NAMES.slice(0, results.length), { part: null, cause: null })
        .flatMap((g) => g.pairs.map((p) => p.id))
        .sort();
    expect(inList([result])).toEqual(["1", "3"]);
    expect(inList([result, result])).toEqual(["1", "3"]);
    expect(turnSays([result.turns[0]!], ["new"])).toBe("new didn't find the board.");
    // Whatever goes wrong, and however it is combined.
    const seen = [
      NOTHING,
      sees(),
      sees(tip("T20")),
      sees(tip("T20", 0.2)),
      sees(tip("S3")),
      sees(tip("T20", 0.9, 0, 12)),
    ];
    const thrownIn = [[], [thrown("T20")], [thrown("T20", { hidden: true })], [thrown("T20"), thrown("S5")]];
    const all = source(...thrownIn.flatMap((t, i) => seen.map((_, j) => turn(`${i}-${j}`, ...t))));
    const each = new Map(all.turns.map((t) => [`hash of ${t.id}`, seen[Number(t.id.at(-1))]!]));
    const whole = resultOf(all, "m", each, V);
    expect(inList([whole])).toEqual(
      whole.turns
        .filter((t) => !t.right)
        .map((t) => t.id)
        .sort(),
    );
  });
});

describe("the causes", () => {
  it("have the most frequent one of the first model on top, and add up to all darts", () => {
    expect(causesOf(two)[0]).toBe("missed");
    expect(causesOf([two[1]!])[0]).toBe("no-board");
    for (const r of two) {
      const wrong = causesOf(two).reduce((n, c) => n + countOf(r, c), 0);
      expect(wrong + r.totals.darts.right).toBe(r.totals.darts.of);
      expect(countOf(r, "missed-unseen") + countOf(r, "missed-uncounted")).toBe(countOf(r, "missed"));
    }
    expect(two.map((r) => countOf(r, "extra"))).toEqual([0, 1]);
  });

  it("are only called most with enough of them", () => {
    const says = (missed: number, wrong: number, extra = 0) =>
      mostOften("new", {
        ...two[0]!.totals,
        causes: { missed, "wrong-segment": wrong, hidden: 0, "no-board": 0 },
        extra,
      });
    expect(says(3, 1, 2)).toBe("new misses darts most often: 3 of its 6 mistakes.");
    expect(says(1, 1, 4)).toBe("new sees darts that aren't there most often: 4 of its 6 mistakes.");
    for (const few of [says(4, 0), says(2, 2), says(0, 0)]) expect(few).toMatch(/^Too few mistakes/);
    expect(says(3, 3)).toBe("Two causes are just as frequent.");
    expect(says(2, 2, 2)).toBe("Three causes are just as frequent.");
  });
});

describe("one turn", () => {
  const three = turn("1", thrown("T20"), thrown("S5"), thrown("S1", { hidden: true }));
  const right = saved(three, sees(tip("T20"), tip("S5"), tip("S1")));
  const says = (...tips: Parameters<typeof sees>) => turnSays([saved(three, sees(...tips)), right], NAMES);

  it("says what went wrong, and that first", () => {
    expect(turnSays([right, right], NAMES)).toBe("Both models got this turn right.");
    expect(turnSays([right], NAMES)).toBe("new got this turn right.");
    expect(says(tip("T20"), tip("S1"))).toBe("new missed dart 2. old got this turn right.");
    expect(says(tip("T20", 0.9, 0, 12), tip("S5"), tip("S1"))).toBe(
      "new took dart 1 for S20. old got this turn right.",
    );
    expect(says(tip("T20"), tip("S5"))).toBe("The tip of dart 3 can't be seen. old got this turn right.");
    expect(says(tip("T20"))).toBe("new got 2 darts wrong. old got this turn right.");
    // One that it missed, and one that isn't there.
    expect(says(tip("T20"), tip("S1"), tip("S17"))).toBe("new got 2 darts wrong. old got this turn right.");
    expect(turnSays([right, saved(three, NOTHING)], NAMES)).toBe("old didn't find the board. new got this turn right.");
    const one = turn("1", thrown("T20"));
    expect(turnSays([saved(one, sees(tip("T20"), tip("S3")))], NAMES)).toBe("new saw a dart that isn't there.");
    // The same for both is said once.
    const hidden = saved(three, sees(tip("T20"), tip("S5")));
    expect(turnSays([hidden, hidden], NAMES)).toBe("The tip of dart 3 can't be seen.");
    const both = (...tips: Parameters<typeof sees>) =>
      turnSays([saved(three, sees(...tips)), saved(three, sees(...tips))], NAMES);
    expect(both(tip("T20", 0.9, 0, 12), tip("S5"), tip("S1"))).toBe("Both models took dart 1 for S20.");
    expect(both(tip("T20"), tip("S1"))).toBe("Both models missed dart 2.");
    expect(both(tip("T20"))).toBe("Both models got 2 darts wrong.");
    expect(turnSays([saved(three, NOTHING), saved(three, NOTHING)], NAMES)).toBe("Neither model found the board.");
    const edge = turn("1", thrown("D20"));
    expect(turnSays([saved(edge, sees(tip("D20", 0.9, 0, -8)))], NAMES)).toBe("new took dart 1 for a miss.");
  });

  it("has a text for each dart in the table", () => {
    const text = (t: Turn, ...tips: Parameters<typeof sees>) => cellOf(saved(t, sees(...tips)), 0);
    const one = turn("1", thrown("T20"));
    expect(text(one, tip("T20"))).toEqual({ right: true, text: "T20" });
    expect(text(one, tip("T20", 0.9, 0, 12))).toEqual({ right: false, text: "S20 instead of T20, 12 mm off" });
    expect(text(one).text).toBe("Missed. Saw nothing there");
    expect(text(one, tip("T20", 0.21)).text).toBe("Missed. Too weak: 0.21");
    const doubtful = turn("1", thrown("T20", { or: ["S20"] }));
    expect(text(doubtful, tip("T20", 0.9, 0, 12))).toEqual({ right: true, text: "S20, or T20: too close to tell" });
    const hidden = turn("1", thrown("T20", { hidden: true }));
    expect(text(hidden).text).toBe("Tip hidden. Saw nothing there");
    // The page leaves out a weak one beside a surer one.
    const beside = turn("1", thrown("S6"), thrown("S6"));
    expect(cellOf(saved(beside, sees(tip("S6"), tip("S6", 0.6, 0, 8))), 1).text).toBe("Missed. The page left it out");
  });

  it("calls a miss a miss", () => {
    const miss = turn("1", thrown("MISS"));
    expect(cellOf(saved(miss, sees(tip("MISS"))), 0).text).toBe("Miss");
    expect(briefly(saved(miss, sees(tip("MISS"), tip("S3")))).map((c) => c.text)).toEqual(["Miss", "Isn't there: S3"]);
    expect(extraCell("MISS").text).toBe("Miss, outside the board. There is no dart");
    expect(extraCell("S3").text).toBe("S3, but there is no dart");
  });

  it("is one line in the list", () => {
    const line = (...tips: Parameters<typeof sees>) => briefly(saved(three, sees(...tips))).map((c) => c.text);
    expect(briefly(right)).toEqual([{ right: true, text: "Right" }]);
    expect(line(tip("T20", 0.9, 0, 12), tip("S3"))).toEqual(["S20 for T20", "Missed", "Tip hidden", "Isn't there: S3"]);
    expect(briefly(saved(three, NOTHING))).toEqual([{ right: false, text: "Board not found" }]);
  });
});

it("gives a photo its number, or else the name of its file", () => {
  expect(turnName("07")).toBe("Photo 7");
  expect(turnName("d1_03_IMG_9656.JPG")).toBe("d1_03_IMG_9656");
});
