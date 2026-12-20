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

  it("names and counts queued commands for the screen", () => {
    const q = queue("g").t("T20").t("S5").next().out;
    expect(listQueued(q)).toBe("T20, S5 and Next player");
    expect(countQueued(q)).toBe("2 darts and Next player");
    expect(countQueued(queue("g").t("T20").out)).toBe("1 dart");
    expect(listQueued(queue("g").next().next().out)).toBe("Next player 2×");
  });
});
