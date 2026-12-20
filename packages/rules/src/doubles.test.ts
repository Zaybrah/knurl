import { describe, expect, it } from "vitest";
import { addDoubles, doubleAttempts } from "./doubles";
import { BOBS27_ROUNDS, gameState, newGame, takeout, throwDart, type GameConfig } from "./index";
import { play, x01 } from "./test-helpers";

describe("doubleAttempts", () => {
  it("counts X01 darts thrown on a one-double finish under double out", () => {
    // 101: T20 (41 left, no double finishes it), S1 (40: D20 is the target), then 40 left: D20 missed as S20
    // (20 left: D10), D10 hits and wins.
    const s = gameState(play(x01(["A", "B"], { startScore: 101 }), "T20 S1 S20 | MISS MISS MISS | D10"));
    expect(doubleAttempts(s)[0]).toEqual({ D20: { attempts: 1, hits: 0 }, D10: { attempts: 1, hits: 1 } });
    expect(doubleAttempts(s)[1]).toEqual({});
  });

  it("counts 50 as a bull finish and leaves odd scores and other out rules alone", () => {
    // 110: T20 leaves 50 (the bull), a miss, then the bull.
    const bull = gameState(play(x01(["A"], { startScore: 110 }), "T20 MISS DB"));
    expect(doubleAttempts(bull)[0]).toEqual({ DB: { attempts: 2, hits: 1 } });
    const straight = gameState(play(x01(["A"], { startScore: 101, outMode: "straight" }), "T20 S1 D20"));
    expect(doubleAttempts(straight)[0]).toEqual({});
  });

  it("skips darts filled in by a takeout", () => {
    // 100: T20 leaves 40; the takeout fills in two misses there, which weren't thrown at D20.
    const s = gameState(play(x01(["A", "B"], { startScore: 100 }), "T20 |"));
    expect(doubleAttempts(s)[0]).toEqual({});
    const thrown = gameState(play(x01(["A", "B"], { startScore: 100 }), "T20 MISS"));
    expect(doubleAttempts(thrown)[0]).toEqual({ D20: { attempts: 1, hits: 0 } });
  });

  it("counts every Bob's 27 dart at its round's double, round by round, past turns sat out", () => {
    const bobs: GameConfig = { kind: "bobs27", players: ["A", "B"] };
    // A misses D1..D5 and is out; B hits D1..D5 once each, then throws at D6 and D7 while A sits out.
    let log = newGame(bobs);
    for (let r = 1; r <= 5; r++) {
      log = takeout(throwDart(throwDart(throwDart(log, { segment: "MISS" }), { segment: "S1" }), { segment: "MISS" }));
      log = takeout(throwDart(log, { segment: `D${r}` as "D1" }));
    }
    log = takeout(throwDart(log, { segment: "D6" }));
    log = throwDart(log, { segment: "S7" });
    const [a, b] = doubleAttempts(gameState(log));
    expect(a).toEqual({
      D1: { attempts: 3, hits: 0 },
      D2: { attempts: 3, hits: 0 },
      D3: { attempts: 3, hits: 0 },
      D4: { attempts: 3, hits: 0 },
      D5: { attempts: 3, hits: 0 },
    });
    // B's takeouts filled in two misses each round; only the darts thrown count.
    expect(b!.D1).toEqual({ attempts: 1, hits: 1 });
    expect(b!.D6).toEqual({ attempts: 1, hits: 1 });
    expect(b!.D7).toEqual({ attempts: 1, hits: 0 });
    expect(Object.keys(b!)).toHaveLength(7);
    expect(BOBS27_ROUNDS).toBe(21);
  });

  it("counts Around the Clock darts only in Doubles, at the double of the number being played", () => {
    const doubles = gameState(play({ kind: "clock", players: ["A"], mode: "doubles" }, "S1 D1 D2"));
    expect(doubleAttempts(doubles)[0]).toEqual({ D1: { attempts: 2, hits: 1 }, D2: { attempts: 1, hits: 1 } });
    const any = gameState(play({ kind: "clock", players: ["A"], mode: "any" }, "S1 D2"));
    expect(doubleAttempts(any)[0]).toEqual({});
  });

  it("adds records", () => {
    expect(
      addDoubles({ D1: { attempts: 2, hits: 1 } }, { D1: { attempts: 1, hits: 1 }, DB: { attempts: 3, hits: 0 } }),
    ).toEqual({
      D1: { attempts: 3, hits: 2 },
      DB: { attempts: 3, hits: 0 },
    });
  });
});
