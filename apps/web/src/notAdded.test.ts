import { toSnapshot } from "@knurl/protocol";
import { enterVisit, newGame, takeout, throwDart, type GameConfig, type GameLog, type Segment } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { notAddedAfter, notAddedText, stillMissing, type NotAdded } from "./notAdded";
import { withPending, type QueuedCommand } from "./pending";

const at = (game: string, turn = 0, darts = 0) => ({ id: "a", op: "a", expect: { game, turn, darts } });
const dart = (segment: Segment, { waited = true, game = "g", turn = 0, darts = 0 } = {}) => ({
  command: { type: "throw", dart: { segment }, ...at(game, turn, darts) } as QueuedCommand,
  ...(waited && { waited: true as const }),
});
const next = { command: { type: "takeout", ...at("g") } as QueuedCommand, waited: true as const };

it("remembers the darts that waited for a connection and were refused, until the page has said it", () => {
  const first = notAddedAfter(null, [dart("T20", { turn: 4, darts: 1 })]);
  expect(first).toEqual({ game: "g", darts: [{ segment: "T20", turn: 4, nth: 2 }] });
  // The answers come one by one.
  const all = notAddedAfter(first, [next, dart("S5"), dart("MISS")])!;
  expect(all.darts.map((d) => d.segment)).toEqual(["T20", "S5", "MISS"]);
});

it("says nothing of a dart that somebody tapped just before, or of only a Next", () => {
  const before = notAddedAfter(null, [dart("T20")]);
  for (const refused of [[], [next], [dart("S5", { waited: false })]]) {
    expect(notAddedAfter(null, refused)).toBeNull();
    expect(notAddedAfter(before, refused)).toBe(before);
  }
});

it("keeps the darts of two games apart", () => {
  const before = notAddedAfter(null, [dart("T20")]);
  expect(notAddedAfter(before, [dart("S5", { game: "g2" })])).toEqual({
    game: "g2",
    darts: [{ segment: "S5", turn: 0, nth: 1 }],
  });
});

it("names up to three darts, and counts them when there are more", () => {
  expect(notAddedText(["T20"])).toMatchObject({ status: "Not added", line: "T20. Check the score." });
  expect(notAddedText(["T20", "MISS", "S5"]).line).toBe("T20, Miss, S5. Check the score.");
  expect(notAddedText(["T20", "S5", "S5", "S1"]).line).toBe("4 darts. Check the score.");
});

describe("compared with the score", () => {
  const x01: GameConfig = {
    ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "straight", legs: 2 },
  };
  /** As the page has it. Each turn as "S5 S1", or a total as a number. Every turn but the last one is over. */
  const after = (turns: (string | number)[], config: GameConfig = x01) =>
    withPending(
      toSnapshot(
        "g",
        turns.reduce<GameLog>((log, turn, i) => {
          const begun = i > 0 ? takeout(log) : log;
          if (typeof turn === "number") return enterVisit(begun, { total: turn, darts: 3 });
          return turn
            .split(" ")
            .filter(Boolean)
            .reduce((l, segment) => throwDart(l, { segment: segment as Segment }), begun);
        }, newGame(config)),
      ),
      [],
    ).game;
  /** What the camera saw in a turn without a connection, after `before` darts that were in the score already. */
  const saw = (darts: string, turn = 0, before = 0): NotAdded["darts"] =>
    darts.split(" ").map((s, i) => ({ segment: s as Segment, turn, nth: before + i + 1 }));
  const missing = (darts: NotAdded["darts"], turns: (string | number)[], config?: GameConfig) =>
    stillMissing({ game: "g", darts }, after(turns, config));

  it("says nothing when people entered as many darts as the camera saw", () => {
    expect(missing(saw("T20 S5"), ["", ""])).toEqual(["T20", "S5"]);
    expect(missing(saw("T20 S5"), ["S1", ""])).toEqual(["T20", "S5"]);
    // Also other ones: they were looking at the board.
    expect(missing(saw("T20 S5"), ["S1 S5", ""])).toBeNull();
    expect(missing(saw("T20 S5 S1"), ["T20 S5 S1", ""])).toBeNull();
    // The camera saw one that wasn't there.
    expect(missing(saw("T20 S5 S1 S1"), ["T20 S5 S1", ""])).toBeNull();
    // Somebody still adds it.
    expect(missing(saw("T20 S5", 1), ["", "T20"])).toEqual(["T20", "S5"]);
    expect(missing(saw("T20 S5", 1), ["", "T20 S5"])).toBeNull();
  });

  it("also counts the darts that were in the score before the connection went", () => {
    expect(missing(saw("S5 S1", 0, 1), ["T20 S5", ""])).toEqual(["S5", "S1"]);
    expect(missing(saw("S5 S1", 0, 1), ["T20 S5 S1", ""])).toBeNull();
  });

  it("doesn't look for a miss in a turn that is over, because a Next filled it in", () => {
    expect(missing(saw("T20 S5 MISS"), ["T20 S5", ""])).toBeNull();
    expect(missing(saw("MISS"), ["", ""])).toBeNull();
    expect(missing(saw("MISS", 0, 1), ["T20", ""])).toBeNull();
    // Also one that somebody tapped, before the connection went or since.
    expect(missing(saw("T20 MISS"), ["MISS T20", ""])).toBeNull();
    expect(missing(saw("T20", 0, 1), ["MISS T20", ""])).toBeNull();
    expect(missing(saw("T20", 0, 1), ["MISS", ""])).toEqual(["T20"]);
    // It names only the darts that people have to add.
    expect(missing(saw("T20 MISS S5"), ["T20", ""])).toEqual(["T20", "S5"]);
    expect(missing(saw("T20 S5 MISS"), ["MISS MISS", ""])).toEqual(["T20", "S5"]);
    // In a turn that is on, the next throw would take its place.
    expect(missing(saw("T20 MISS"), ["T20"])).toEqual(["T20", "MISS"]);
    // Long ago, or in a turn that hasn't begun.
    expect(missing(saw("MISS"), ["", "", "", ""])).toBeNull();
    expect(missing(saw("MISS", 5), [""])).toEqual(["MISS"]);
  });

  it("takes a total, a bust and a win for complete, in a turn that is over and in one that is on", () => {
    const low = { ...x01, startScore: 40 };
    for (const [turns, config] of [
      [[60], x01],
      [["T20"], low],
      [["D20"], low],
    ] as const)
      for (const more of [[], [""]]) expect(missing(saw("T20 S5 S1"), [...turns, ...more], config)).toBeNull();
  });

  it("names only the darts of the turns that lack some", () => {
    const darts = [...saw("T20 S5"), ...saw("T19 S3", 1), ...saw("S18", 2)];
    expect(missing(darts, ["T20 S5", "T19", "S18", ""])).toEqual(["T19", "S3"]);
    expect(missing(darts, ["", "T19 S3", "", ""])).toEqual(["T20", "S5", "S18"]);
  });

  it("does say it when that turn can't be seen any more, or hasn't begun", () => {
    const low = { ...x01, startScore: 40 };
    const turns = ["S1", "S1", "S19 D10", ""];
    expect(missing(saw("S1"), turns, low)).toEqual(["S1"]);
    expect(missing(saw("S1", 9), turns, low)).toEqual(["S1"]);
    // In the first turn of a leg the last one of the leg before is still there: that one was won.
    expect(missing(saw("S1 S1 S1", 2), turns, low)).toBeNull();
    expect(missing(saw("S1 S1 S1", 2), [...turns, ""], low)).toEqual(["S1", "S1", "S1"]);
  });

  it("looks in the turn after the computer's for darts that the camera saw in that one", () => {
    const withComputer: GameConfig = {
      ...x01,
      players: ["Ann", "Computer 40"],
      computer: { player: 1, average: 40 },
    };
    const darts = saw("T20 S5", 1, 2);
    expect(missing(darts, ["S1 S1 S1", "S5 S5 S5"], withComputer)).toEqual(["T20", "S5"]);
    expect(missing(darts, ["S1 S1 S1", "S5 S5 S5", "T20"], withComputer)).toEqual(["T20", "S5"]);
    expect(missing(darts, ["S1 S1 S1", "S5 S5 S5", "T20 S5"], withComputer)).toBeNull();
  });
});
