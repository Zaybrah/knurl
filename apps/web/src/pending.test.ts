import { toSnapshot } from "@knurl/protocol";
import { newGame, takeout, throwDart, type GameConfig, type X01State } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { countQueued, expectFrom, listQueued, withPending, type QueuedCommand } from "./pending";

const x01 = (startScore = 501, legs = 1): GameConfig => ({
  kind: "x01",
  players: ["Ann", "Bob"],
  startScore,
  inMode: "straight",
  outMode: "double",
  legs,
});

let n = 0;
const queue = (snapshotId: string) => {
  const out: QueuedCommand[] = [];
  const at = () => ({ game: snapshotId, turn: 0, darts: 0 });
  return {
    out,
    t(segment: string) {
      out.push({ type: "throw", id: `o${++n}`, op: `o${n}`, dart: { segment: segment as "T20" }, expect: at() });
      return this;
    },
    v(total: number, darts = 3, bust = false) {
      const visit = bust ? { total: 0, darts, bust: true as const } : { total, darts };
      out.push({ type: "visit", id: `o${++n}`, op: `o${n}`, visit, expect: at() });
      return this;
    },
    next() {
      out.push({ type: "takeout", id: `o${++n}`, op: `o${n}`, expect: at() });
      return this;
    },
  };
};

describe("withPending", () => {
  it("shows queued darts and Nexts as the server will apply them, and marks them as waiting", () => {
    const log = throwDart(newGame(x01()), { segment: "T20" });
    const snap = toSnapshot("g1", log);
    const q = queue("g1").t("T20").t("T20").next().t("S5");
    const { game, waiting } = withPending(snap, q.out);
    const s = game as X01State;
    expect(s.remaining).toEqual([321, 496]);
    expect(s.turnIndex).toBe(1);
    expect(s.currentPlayer).toBe(1);
    expect(s.previousTurn?.darts.map((d) => d.segment)).toEqual(["T20", "T20", "T20"]);
    // The first T20 is the server's; the rest are waiting.
    expect([0, 1, 2].map((i) => waiting(0, i))).toEqual([false, true, true]);
    expect(waiting(1, 0)).toBe(true);
  });

  it("follows the rules: a queued dart that busts closes the visit, and a Next after a won leg starts the next", () => {
    const bust = withPending(toSnapshot("g2", newGame(x01(40))), queue("g2").t("T20").out).game;
    expect(bust.turnClosed).toBe(true);
    expect(bust.turns.at(-1)?.bust).toBe(true);
    const won = withPending(toSnapshot("g3", newGame(x01(40, 2))), queue("g3").t("D20").next().out).game;
    expect(won.leg).toBe(1);
    expect(won.legsWon).toEqual([1, 0]);
    expect(won.currentPlayer).toBe(1);
  });

  it("leaves out commands made for another game, and gives the next position to expect", () => {
    const log = takeout(newGame(x01()));
    const snap = toSnapshot("g4", log);
    const { game, waiting } = withPending(snap, queue("old-game").t("T20").out);
    expect(game.turns.at(-1)?.darts).toHaveLength(0);
    expect(waiting(1, 0)).toBe(false);
    expect(expectFrom("g4", withPending(snap, queue("g4").t("S1").out).game)).toEqual({
      game: "g4",
      turn: 1,
      darts: 1,
    });
  });

  it("shows queued visits entered as totals, and counts their darts in the next position", () => {
    const snap = toSnapshot("g5", newGame(x01()));
    const { game, waiting } = withPending(snap, queue("g5").v(100).next().v(0, 3, true).out);
    const s = game as X01State;
    expect(s.remaining).toEqual([401, 501]);
    expect(s.turns.map((t) => t.entered)).toEqual([
      { total: 100, darts: 3 },
      { total: 0, darts: 3, bust: true },
    ]);
    expect(waiting(0, 0)).toBe(true);
    expect(expectFrom("g5", game)).toEqual({ game: "g5", turn: 1, darts: 3 });
    // A dart queued after a visit, which the server would refuse, is left out.
    const after = withPending(snap, queue("g5").v(60).t("T20").out).game;
    expect(after.turns.at(-1)).toMatchObject({ darts: [], entered: { total: 60, darts: 3 } });
  });

  it("leaves out what changes nothing because the computer is up, and starts the next leg after it won one", () => {
    const config = { ...x01(40, 2), outMode: "straight", computer: { player: 1, average: 40 } } as GameConfig;
    const itsTurn = toSnapshot("g6", takeout(newGame(config)));
    const at = (snap: typeof itsTurn, q: QueuedCommand[]) => expectFrom("g6", withPending(snap, q).game);
    // A camera sees early darts, and sees them come out. Someone presses Darts out.
    expect(at(itsTurn, queue("g6").t("T20").next().v(60).out)).toEqual({ game: "g6", turn: 1, darts: 0 });
    // Also behind the takeout that makes it its turn.
    const anns = toSnapshot("g6", newGame(config));
    expect(at(anns, queue("g6").t("S5").next().t("T20").next().out)).toEqual({ game: "g6", turn: 1, darts: 0 });

    const won = toSnapshot("g6", throwDart(takeout(newGame(config)), { segment: "D20" }));
    expect(at(won, queue("g6").t("T20").out)).toEqual({ game: "g6", turn: 1, darts: 1 });
    expect(at(won, queue("g6").next().out)).toEqual({ game: "g6", turn: 2, darts: 0 });
    const seen = queue("g6")
      .next()
      .out.map((c) => ({ ...c, view: { id: "cam", visit: 1 } }) as QueuedCommand);
    expect(at(won, seen)).toEqual({ game: "g6", turn: 1, darts: 1 });
  });

  it("goes on with an unfinished turn when a camera saw the darts of an earlier one come out", () => {
    const out = (over?: true): QueuedCommand => ({
      ...{ type: "takeout", id: "out", op: "out", expect: { game: "g", turn: 0, darts: 2 } },
      view: { id: "c", visit: 1, ...(over && { over }) },
    });
    const turn = (darts: number, over?: true) => {
      let log = newGame(x01());
      for (let i = 0; i < darts; i++) log = throwDart(log, { segment: "S5" });
      return withPending(toSnapshot("g", log), [out(over)]).game.turnIndex;
    };
    expect([0, 1, 2, 3].map((n) => turn(n, true))).toEqual([0, 0, 0, 1]);
    expect([1, 2, 3].map((n) => turn(n))).toEqual([1, 1, 1]);
  });

  it("names and counts queued commands for the screen", () => {
    const q = queue("g").t("T20").t("S5").next().out;
    expect(listQueued(q)).toBe("T20, S5 and Next player");
    expect(countQueued(q)).toBe("2 darts and Next player");
    expect(countQueued(queue("g").t("T20").out)).toBe("1 dart");
    expect(listQueued(queue("g").next().next().out)).toBe("Next player 2×");
    const visits = queue("g").v(60).next().v(0, 3, true).out;
    expect(listQueued(visits)).toBe("visit of 60, Bust and Next player");
    expect(countQueued(visits)).toBe("2 visits and Next player");
    expect(countQueued(queue("g").t("S1").v(60).out)).toBe("1 dart, 1 visit");
  });
});
