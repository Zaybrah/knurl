import { fromSnapshot, toSnapshot } from "@knurl/protocol";
import {
  correctDart,
  gameState,
  newGame,
  removeDart,
  segmentCenter,
  takeout,
  throwDart,
  windowState,
  type Dart,
  type GameConfig,
  type Segment,
} from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { askFirst } from "./askFirst";
import {
  answersFor,
  canPutBack,
  changed,
  commandFor,
  dartsOf,
  onCamera,
  outcome,
  removed,
  missingDart,
  stillChosen,
  type PutBack,
} from "./fixDart";

const x01 = (startScore = 60): GameConfig => ({
  ...{ kind: "x01", players: ["Ann", "Bob"], startScore, inMode: "straight", outMode: "double", legs: 2 },
});
const high = x01(501);
/** "S20 D20 | S19" with "|" for a Next. */
function play(script: string, config = x01()) {
  let log = newGame(config);
  for (const s of script.split(" ").filter(Boolean))
    log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment, ...segmentCenter(s as Segment) });
  const snapshot = toSnapshot("g1", log);
  return { log, snapshot, game: windowState(fromSnapshot(snapshot)) };
}
type Played = ReturnType<typeof play>;
const at = (turn: number, index: number) => ({ game: "g1", turn, index });
const names = (g: Played, turn: number, index: number) =>
  answersFor(g.snapshot, g.game, at(turn, index)).map(
    ({ to, result }) => `${to ?? "none"}${result ? ` ${result}` : ""}`,
  );

describe("the answers", () => {
  it("are the likely ones, a miss and no dart, with what they do to the visit", () => {
    const [first, ...rest] = names(play("S20", high), 0, 0);
    expect(rest).toHaveLength(4);
    expect([first, ...rest].slice(3)).toEqual(["MISS", "none"]);
    // 60 left: T20 would win if it were a double.
    expect(names(play("S20"), 0, 0)).toContain("T20 Bust");
    // 50 left at the second dart.
    expect(names(play("S10 SB"), 0, 1)).toContain("DB Wins");
  });

  it('begin with the dart that has no place, without "No dart", once the other home has thrown', () => {
    const over = play("T20 S6 S11 |", high);
    expect(missingDart(over.game, 0, "S3")).toBeNull();
    for (const script of ["T20 S6 S11 | S1", "T20 S6 S11 | |"])
      expect(missingDart(play(script, high).game, 0, "S3"), script).toBe("S3");
    expect(missingDart(play("T20 S6 S11 | S1", high).game, null, "S3")).toBeNull();
    const g = play("T20 S6 S11 | S1", high);
    const row = (missing: Segment | null) => answersFor(g.snapshot, g.game, at(0, 2), missing).map(({ to }) => to);
    const usual = row(null);
    expect(usual.slice(-2)).toEqual(["MISS", null]);
    expect(row("S3")).toEqual(["S3", ...usual.slice(0, -1)]);
    // Never twice, and never more than fit.
    expect(row(usual[0]!)).toEqual(usual.slice(0, -1));
    expect(row("MISS")).toEqual(["MISS", ...usual.slice(0, -2)]);
  });

  it("say what the whole visit becomes, not only this dart", () => {
    // 61 left: with the 1 taken out, the treble after it is a bust all the same.
    expect(names(play("S1 T20", x01(61)), 0, 0)).toContain("none Bust");
    // 42 left and won: without the 2 it isn't.
    expect(names(play("S2 D20", x01(42)), 0, 0)).toContain("none");
  });

  it("leave out what makes no difference", () => {
    // It is a miss already. In the turn that is on, taking it out makes room for a dart.
    expect(names(play("MISS"), 0, 0)).toEqual(["D20", "none"]);
    const over = play("MISS S1 | S5");
    expect(names(over, 0, 0)).toEqual(["D20"]);
    // Nobody threw the third one: a Next filled it in.
    expect(over.game.turns[0]!.darts[2]).toMatchObject({ segment: "MISS", auto: true });
    expect(names(over, 0, 2)).toEqual([]);
    expect(names(over, 0, 1).slice(-2)).toEqual(["MISS", "none"]);
  });

  it("know the last visit of the leg before, as far as a page can", () => {
    const won = play("S20 D20 | S19");
    expect(names(won, 0, 1).slice(-2)).toEqual(["MISS", "none"]);
    expect(names(won, 0, 0)).toContain("T20 Bust");
  });
});

describe("whether it is still the dart that somebody chose", () => {
  const chosen = { ref: at(0, 1), was: ["T20", "S5", "S5"] as Segment[] };
  const is = (script: string, id = "g1") => stillChosen(chosen, play(script, high).game, id);
  it("is when nothing changed, or only darts came after it", () => {
    expect(is("T20 S5 S5")).toBe("there");
    expect(stillChosen({ ref: at(0, 0), was: ["T20"] }, play("T20 S1", high).game, "g1")).toBe("there");
  });
  it("isn't when another dart can stand in its place", () => {
    // Somebody took one of the two S5 out.
    expect(is("T20 S5")).toBe("changed");
    expect(is("T20 S1 S5")).toBe("changed");
  });
  it("is gone with its place, its turn or its game", () => {
    expect(is("T20")).toBe("gone");
    expect(is("T20 S5 S5", "g2")).toBe("gone");
    expect(stillChosen(chosen, null, undefined)).toBe("gone");
    expect(stillChosen({ ref: at(4, 0), was: ["T20"] }, play("T20", high).game, "g1")).toBe("gone");
  });
});

describe("after a match", () => {
  const match = { ...x01(100), legs: 1 } as GameConfig;

  it("can be fixed, and then it goes on", () => {
    const g = play("T20 D20", match);
    expect(g.game.finished).toBe(true);
    expect(names(g, 0, 1).slice(-2)).toEqual(["MISS", "none"]);
    const { now, fixed } = outcome(g.snapshot, g.game, at(0, 1), { segment: "S20" })!;
    expect(now).toEqual(["T20", "S20"]);
    expect(fixed).toEqual({ text: "Dart 2 is S20 now. Is there another dart in the board? Tap it.", long: true });
  });

  it("can be undone, and that dart put back", () => {
    const g = play("T20 D20", match);
    const { text, putBack } = removed("g1", g.game.turns[0]!);
    expect(text).toBe("Removed D20");
    // As it was thrown, without what the game made of it.
    expect(putBack).toEqual({
      ...at(0, 1),
      ...{ dart: { segment: "D20", ...segmentCenter("D20") }, now: ["T20"], again: true },
    });
    const can = (script: string) => {
      const { snapshot, game } = play(script, match);
      return canPutBack(putBack!, snapshot, game);
    };
    expect([can("T20"), can("T20 S1")]).toEqual([true, false]);
  });
});

describe("on a camera phone", () => {
  it("is only for the turn that is on", () => {
    const chosen = { ref: at(0, 0), was: ["T20"] as Segment[] };
    const is = (script: string) => stillChosen(chosen, play(script, high).game, "g1", true);
    expect(is("T20 S5")).toBe("there");
    expect(is("S5")).toBe("changed");
    expect(is("T20 |")).toBe("gone");
    expect(stillChosen(chosen, play("T20 |", high).game, "g1")).toBe("there");
  });

  it("is never for a dart of the computer", () => {
    const { game } = play("T20 | T5", { ...high, computer: { player: 1, average: 40 } } as GameConfig);
    const at1 = { ref: at(1, 0), was: ["T5"] as Segment[] };
    expect(stillChosen(at1, game, "g1", true)).toBe("gone");
    expect(stillChosen(at1, play("T20 | T5", high).game, "g1", true)).toBe("there");
    // The cameras saw a fourth dart in the turn that is over, and the other home is up.
    const before = { ref: at(0, 0), was: ["T20"] } as const;
    const { game: later } = play("T20 | T5", high);
    expect(stillChosen(before, later, "g1", true)).toBe("gone");
    expect(stillChosen(before, later, "g1", true, 0)).toBe("there");
    expect(stillChosen(before, later, "g1", true, 1)).toBe("gone");
  });

  it("says what to do beside the picture", () => {
    const { snapshot } = play("S20 S20 S1");
    const question = askFirst(snapshot, at(0, 1), { segment: "D20" }, null, 0);
    expect(onCamera(at(0, 1), question, null)).toEqual({
      ...{ status: "Tap D20 again", line: "That's a win, and darts after it go.", asks: true },
    });
    expect(onCamera(at(0, 1), null, changed())?.status).toBe("Fix dart 2");
    expect(onCamera(at(0, 1), null, null, "S3")?.line).toBe("Press the score of the missing dart.");
    expect(onCamera(null, null, changed())).toEqual({ status: "Darts changed", line: "Tap the wrong one again." });
    // The score shows that already.
    expect(onCamera(null, null, { text: "Dart 2 is S5 now." })).toBeNull();
    expect(onCamera(null, null, null)).toBeNull();
  });
});

describe("what became of it", () => {
  const after = (script: string, turn: number, index: number, to: Segment | null, config = x01()) => {
    const g = play(script, config);
    const dart: Dart | null = to && { segment: to };
    const result = outcome(g.snapshot, g.game, at(turn, index), dart)!;
    // What it waits for is what the server makes of it.
    const real = dart ? correctDart(g.log, turn, index, dart) : removeDart(g.log, turn, index);
    const names = gameState(real).turns[turn]!.darts.map((d) => d.segment);
    expect(names.slice(0, result.now.length)).toEqual(result.now);
    return { ...result.fixed, game: windowState(fromSnapshot(toSnapshot("g1", real))) };
  };

  it("names the dart, and offers to put it back", () => {
    const fixed = after("S20 S5", 0, 0, "T20", high);
    expect(fixed.text).toBe("Dart 1 is T20 now.");
    const dart = { segment: "S20", ...segmentCenter("S20") };
    expect(fixed.putBack).toEqual({ ...at(0, 0), dart, now: ["T20", "S5"], again: false });
    expect(after("S20 S5", 0, 1, "MISS", high).text).toBe("Dart 2 is a miss now.");
    expect(after("S20 S5", 0, 0, null, high)).toMatchObject({
      ...{ text: "Dart 1 is gone.", putBack: { again: true, now: ["S5"] } },
    });
    // That turn is over, so it can't be thrown again there.
    expect(after("S20 S5 | S1", 0, 0, null, high)).toMatchObject({
      ...{ text: "Dart 1 is a miss now.", putBack: { again: false, dart: { segment: "S20" } } },
    });
  });

  it("asks for a dart that landed while the turn was over", () => {
    const ASK = " Is there another dart in the board? Tap it.";
    for (const [script, index, to] of [
      ["T20", 0, "S20"],
      ["S20 D20", 1, "S20"],
    ] as const) {
      const { text, long, putBack } = after(script, 0, index, to);
      expect([text, long, putBack]).toEqual([`Dart ${index + 1} is S20 now.${ASK}`, true, undefined]);
    }
    expect(after("S20 D20", 0, 1, null).text).toBe(`Dart 2 is gone.${ASK}`);
    // With three darts there is no room for another, and it can stay over.
    expect(after("S1 S1 T20", 0, 2, "S20").text).toBe("Dart 3 is S20 now.");
    expect(after("T20", 0, 0, "T19", x01(40)).text).toBe("Dart 1 is T19 now.");
    // The last leg goes on with that visit, and what is in the board now is of another turn.
    expect(after("S20 D20 | S19", 0, 1, "S20").text).toBe("Dart 2 is S20 now.");
    // It was only complete.
    expect(after("S1 S1 S1", 0, 1, null).text).toBe("Dart 2 is gone.");
  });

  it("asks for one too when a finish in 121 or Checkouts was none", () => {
    const up: GameConfig = { kind: "practice", game: "121", players: ["Ann"] };
    const ASK = " Is there another dart in the board? Tap it.";
    // 40 left: the double ended the visit, and the darts after it weren't counted.
    const made = "T20 S1 S20 | D20";
    expect(after(made, 1, 0, "S20", up)).toMatchObject({ text: `Dart 1 is S20 now.${ASK}`, long: true });
    expect(after(made, 1, 0, null, up).text).toBe(`Dart 1 is gone.${ASK}`);
    // Still a finish, over all the same, or the darts are out already.
    expect(after("T20 S1 S20 | S20 D10", 1, 0, "D10", up).text).toBe("Dart 1 is D10 now.");
    expect(after(made, 1, 0, "T20", up).text).toBe("Dart 1 is T20 now.");
    expect(after(`${made} |`, 1, 0, "S20", up).text).toBe("Dart 1 is S20 now.");
    expect(after("T20 S1 S20 | S20 D10", 1, 0, "S18", up).text).toBe(`Dart 1 is S18 now.${ASK}`);
    // With three there is no room for another.
    expect(after("T20 S1 S20 | S10 S10 D10", 1, 2, "S10", up).text).toBe("Dart 3 is S10 now.");
  });

  it("doesn't offer to put back what took other darts with it", () => {
    expect(after("S20 S5 S1", 0, 1, "D20")).not.toHaveProperty("putBack");
    expect(after("S20 D20 | S19", 0, 1, "S20")).not.toHaveProperty("putBack");
  });

  it("can only be put back while the visit is as it was left", () => {
    const { putBack, game } = after("S20 S5", 0, 0, "T20", high) as { putBack: PutBack; game: Played["game"] };
    const can = (script: string, back = putBack, id = "g1") => {
      const { snapshot, game } = play(script, high);
      return canPutBack(back, { ...snapshot, id }, game);
    };
    expect(canPutBack(putBack, play("T20 S5", high).snapshot, game)).toBe(true);
    // Later darts, and the next turn, don't matter for a correction.
    expect([can("T20 S5 S1"), can("T20 S5 S1 | S20")]).toEqual([true, true]);
    expect([can("T20"), can("S20 S5"), can("T20 S5", putBack, "g2")]).toEqual([false, false, false]);
    // One that has to be thrown again needs its turn, with room in it and nothing else thrown.
    const gone = after("S20 S5", 0, 0, null, high).putBack!;
    expect(can("S5", gone)).toBe(true);
    for (const script of ["S5 S1", "S5 |", "S5 S1 S1"]) expect(can(script, gone), script).toBe(false);
    const full = { ...gone, now: ["S5", "S1", "S1"] as Segment[] };
    expect(can("S5 S1 S1", full)).toBe(false);
  });

  it("is not put back once that would take away a dart that was thrown since", () => {
    const can = (back: PutBack, script: string, config = x01()) => {
      const { snapshot, game } = play(script, config);
      return canPutBack(back, snapshot, game);
    };
    // The D20 had won the leg, and the next one had begun. Then it goes on, and Ann throws.
    const won = after("S20 D20 |", 0, 1, "S20").putBack!;
    expect(can(won, "S20 S20")).toBe(true);
    expect(can(won, "S20 S20 S3")).toBe(false);
    expect(can(won, "S20 S20 S3 | S1")).toBe(false);
    // The same for a bust.
    const bust = after("S20 T20 |", 0, 1, "S1").putBack!;
    expect(can(bust, "S20 S1 |")).toBe(true);
    expect(can(bust, "S20 S1 S1 |")).toBe(false);
    // One that ends nothing takes nothing.
    const usual = after("S20 S5", 0, 1, "S1", high).putBack!;
    expect(can(usual, "S20 S1 S3 | S20", high)).toBe(true);
  });

  it("says nothing about a dart that the server doesn't have yet", () => {
    const g = play("S20");
    const shown = play("S20 S5");
    expect(outcome(g.snapshot, shown.game, at(0, 1), { segment: "S1" })).toBeNull();
    expect(answersFor(g.snapshot, shown.game, at(0, 1)).every((a) => a.result === null)).toBe(true);
    expect(dartsOf(null, 0)).toEqual([]);
  });
});

describe("what an answer sends", () => {
  const chosen = (g: Played, turn: number, index: number) => ({ ref: at(turn, index), was: dartsOf(g.game, turn) });

  it("says so when nobody was asked, for every answer: a dart can be on its way", () => {
    const g = play("S20 D20 |");
    const won = chosen(g, 0, 1);
    const same = { turn: 0, index: 1, was: { game: "g1", darts: ["S20", "D20"] }, takesNone: true };
    expect(commandFor(g.snapshot, won, null)).toEqual({ type: "remove", ...same });
    const dart = { segment: "S20" } as const;
    expect(commandFor(g.snapshot, won, dart, { source: "manual" })).toEqual({
      ...{ type: "correct", ...same, dart, source: "manual" },
    });
  });

  it("doesn't after the question: then those darts may go", () => {
    const g = play("S20 D20 | S5");
    const won = chosen(g, 0, 1);
    for (const to of [null, { segment: "S20" } as const]) {
      expect(askFirst(g.snapshot, at(0, 1), to, null, 0)).not.toBeNull();
      expect(commandFor(g.snapshot, won, to)).not.toHaveProperty("takesNone");
    }
    // One that takes nothing away isn't asked about.
    expect(commandFor(g.snapshot, won, { segment: "D20" })).toHaveProperty("takesNone", true);
  });
});
