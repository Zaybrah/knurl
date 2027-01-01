/** What the pages say in the newer practice games. */
import {
  checkoutTargets,
  gameState,
  newGame,
  suggestCheckout,
  takeout,
  throwDart,
  type CheckoutsConfig,
  type DoublesDeal,
  type GameConfig,
  type GameLog,
  type ScoringConfig,
  type ScoringState,
  type Segment,
} from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { gameLabel, slotsFor } from "./format";
import {
  aimFor,
  gameResult,
  practiceLabel,
  practiceNote,
  practiceRow,
  practiceValue,
  remoteNote,
  scoreBox,
  secondLine,
  turnsOf,
  whyThisDouble,
  type PracticeState,
} from "./practice";
import {
  hasList,
  listHeads,
  listRows,
  listScore,
  listText,
  rematchText,
  weakestNow,
  type ListedState,
} from "./practiceList";

/** Darts, and "|" when they are taken out. */
const play = (log: GameLog, script: string) =>
  script
    .split(" ")
    .filter(Boolean)
    .reduce((l, t) => (t === "|" ? takeout(l) : throwDart(l, { segment: t as Segment })), log);
const game = (config: GameConfig, script = "") => play(newGame(config), script);
const at = (log: GameLog) => gameState(log) as PracticeState;
const end = (log: GameLog) => gameState(log) as ListedState;
const route = (v: number) => suggestCheckout(v, 3, "double")!.join(" ");
const MISSED = "MISS MISS MISS";
const up = (...players: string[]): GameConfig => ({ kind: "practice", game: "121", players });

describe("121", () => {
  it("says which number it is, which turn, and the highest", () => {
    let log = game(up("Ann", "Bob"));
    expect([practiceValue(at(log), 0), practiceNote(at(log), 0), practiceNote(at(log), 0, true)]).toEqual([
      ...[121, "Finishing 121 · turn 1 of 3 · number 1 of 10", "121 · turn 1 of 3 · 1 of 10"],
    ]);
    expect(practiceRow(at(log), 1)).toEqual({ value: "–", note: "Now 121 · 1 of 10" });
    expect(practiceLabel(at(log), 1)).toBe("Bob, no finish yet");
    log = play(log, route(121));
    expect([practiceValue(at(log), 0), practiceNote(at(log), 0)]).toEqual([0, "Made 121 · 122 next"]);
    expect(practiceLabel(at(log), 0)).toBe("Ann, 0 to finish, highest finish 121");
    log = play(log, "|");
    expect(practiceRow(at(log), 0)).toEqual({ value: 121, note: "Now 122 · 2 of 10" });
    // Three turns for a number: only after the last one it is over.
    log = play(log, `${MISSED} | ${MISSED}`);
    expect(practiceNote(at(log), 0)).toBe("Finishing 122 · turn 1 of 3 · number 2 of 10 · highest 121");
    expect(practiceNote(at(log), 0, true)).toBe("122 · turn 1 of 3 · 2 of 10 · best 121");
    log = play(log, `| ${MISSED} | ${MISSED} | ${MISSED} | T20 T20 S1`);
    // A bust in the last turn: that one is over as well.
    expect(practiceNote(at(log), 0)).toBe("Missed 122 · 121 next");
  });

  it("names no next number after the tenth, and the highest finish is the result", () => {
    const made = Array.from({ length: 10 }, (_, i) => route(121 + i));
    const alone = game(up("Ann"), made.join(" | "));
    expect(practiceNote(at(alone), 0)).toBe("Made 130");
    expect(gameResult(gameState(alone))).toEqual({ who: "Ann", what: "highest finish 130" });
    const two = game(up("Ann", "Bob"), made.map((r) => `${r} | ${r}`).join(" | "));
    expect(gameResult(gameState(two))).toEqual({ who: "Ann and Bob", what: "tie on 130" });
    const none = game(up("Ann", "Bob"), Array.from({ length: 60 }, () => MISSED).join(" | "));
    expect(gameResult(gameState(none))).toEqual({ who: "Ann and Bob", what: "made no finish" });
    expect(listText(end(none))).toBe("Ann none · Bob none. The list is on the scoreboard.");
    const some = game(up("Ann"), [route(121), ...Array.from({ length: 27 }, () => MISSED)].join(" | "));
    // In the order thrown: 121 made, then 122 down to 114.
    expect(listRows(end(some))[0]!.slice(0, 3)).toEqual([
      { name: "121", isMade: true, mark: "check", text: "1", said: "121, made in turn 1" },
      { name: "122", isMade: false, mark: "cross", text: "", said: "122, missed" },
      { name: "121", isMade: false, mark: "cross", text: "", said: "121, missed" },
    ]);
    expect(listText(end(some))).toBe("Made: 121. Missed: 122, 121, 120, 119, 118, 117, 116, 115, 114.");
    expect(rematchText(end(some))).toBe("Rematch to start at 121 again.");
    expect(rematchText(end(two))).toBe("In a rematch, Bob throws first.");
  });
});

describe("checkouts", () => {
  const config = (over: Partial<CheckoutsConfig> = {}): CheckoutsConfig => ({
    ...{ kind: "practice", game: "checkouts", players: ["Ann"], range: "low", turns: 3, rounds: 3, seed: 7 },
    ...over,
  });

  it("says the turn when there are more, and lists the finishes from low to high", () => {
    const isFalling = ([a, b, c]: number[]) => a! > b! && b! > c!;
    const seed = Array.from({ length: 200 }, (_, i) => i).find((s) => isFalling(checkoutTargets(config({ seed: s }))))!;
    const all = checkoutTargets(config({ seed }));
    let log = game(config({ seed }), MISSED);
    expect(practiceNote(at(log), 0)).toBe("Finish 1 of 3 · turn 1 of 3 · 0 checked out");
    expect(practiceNote(at(log), 0, true)).toBe("1 of 3 · turn 1 of 3 · 0 out");
    log = play(log, `| ${route(all[0]!)}`);
    expect(practiceNote(at(log), 0)).toBe("Finish 1 of 3 · turn 2 of 3 · 1 checked out");
    log = play(log, `| ${route(all[1]!)} | ${MISSED} | ${MISSED} | ${MISSED}`);
    const cells = listRows(end(log))[0]!;
    expect(cells.map((c) => c.name)).toEqual([...all].sort((a, b) => a - b).map(String));
    expect(cells.find((c) => c.name === String(all[0]))).toMatchObject({
      text: "2",
      said: `${all[0]}, made in turn 2`,
    });
    expect(listScore(end(log), 0)).toEqual({ value: "2", of: "of 3" });
    expect(gameResult(gameState(log))).toEqual({ who: "Ann", what: "checked out 2 of 3" });
    expect(rematchText(end(log))).toBe("A rematch deals 3 new finishes.");
  });

  it("with one turn is as it was", () => {
    const one: GameConfig = { kind: "checkout", players: ["Ann", "Bob"], range: "low", rounds: 1, seed: 7 };
    const log = game(one, route(checkoutTargets(one)[0]!));
    expect(practiceNote(at(log), 0)).toBe("Finish 1 of 1 · 1 checked out");
    expect(listRows(end(log))[0]![0]).toMatchObject({ text: "", said: `${checkoutTargets(one)[0]}, made` });
    expect(rematchText(end(log))).toBe("A rematch deals 1 new finishes, and Bob throws first.");
  });

  it("is named by its finishes", () => {
    expect(gameLabel(config({ range: "all" }))).toBe("Checkouts · 2–170");
    expect(gameLabel(config({ range: "mid" }))).toBe("Checkouts · 61–100");
    expect([gameLabel(up("Ann")), gameLabel({ kind: "practice", game: "doubles", players: ["Ann"] })]).toEqual([
      ...["121", "Weakest doubles"],
    ]);
  });
});

const scoring = (kind: ScoringConfig["game"], ...players: string[]): GameConfig => ({
  kind: "practice",
  game: kind,
  players,
});
/** The large value, the lines on a TV, the line on a remote and the box of who is up. */
const shows = (log: GameLog) => {
  const s = gameState(log) as ScoringState;
  const p = s.currentPlayer;
  const lines = [practiceNote(s, p), secondLine(s, p)?.text ?? null, remoteNote(s, p)];
  return [practiceValue(s, p), ...lines, scoreBox(s, p).value];
};

describe("high score", () => {
  it("shows the score, this turn, and the average and best of the turns before it", () => {
    let log = game(scoring("high-score", "Ann", "Bob"));
    expect(shows(log)).toEqual([0, "Turn 1 of 10", null, "1 of 10", null]);
    expect(practiceRow(at(log), 1)).toEqual({ value: 0, note: "0 of 10 turns" });
    log = play(log, "T20 S20 S20 | MISS MISS MISS | S5");
    expect(shows(log)).toEqual([
      ...[105, "Turn 2 of 10 · average 100.0 · best turn 100", null, "2 of 10 · average 100.0 · best 100", 5],
    ]);
    expect(scoreBox(gameState(log) as ScoringState, 0).label).toBe("This turn");
    expect(practiceLabel(at(log), 0)).toBe("Ann, 105 points");
  });

  it("ends with the points, and keeps the picture of the darts", () => {
    const log = game(
      scoring("high-score", "Ann"),
      ["T20 S20 S20", ...Array.from({ length: 9 }, () => "S1 S1 S1")].join(" | "),
    );
    const s = gameState(log) as ScoringState;
    expect(gameResult(s)).toEqual({ who: "Ann", what: "scored 127" });
    expect(turnsOf(s, 0)).toEqual({ average: 12.7, best: 100, tons: 1 });
    expect(hasList(s)).toBe(false);
  });
});

describe("halve it", () => {
  it("says what happens when nothing hits, and what happened", () => {
    let log = game(scoring("halve-it", "Ann", "Bob"), "S15 MISS");
    expect(practiceRow(at(log), 1)).toEqual({ value: 40, note: "Starts with 40" });
    expect(shows(log)).toEqual(["15", "Round 1 of 9", "+15 this round", "1 of 9 · +15", 55]);
    log = play(log, `MISS | ${MISSED} | MISS`);
    expect(practiceRow(at(log), 1)).toEqual({ value: 20, note: "Last round halved" });
    expect(shows(log)).toEqual([
      ...["16", "Round 2 of 9", "Nothing hit yet: 55 becomes 28", "2 of 9 · nothing yet: 55 becomes 28", 55],
    ]);
    log = play(log, "MISS MISS");
    expect(shows(log)).toEqual(["16", "Round 2 of 9", "55 became 28", "2 of 9 · 55 became 28", 28]);
    log = play(log, `| S16 MISS MISS | MISS`);
    expect(practiceRow(at(log), 1)).toEqual({ value: 36, note: "Last round +16" });
    expect(shows(log).slice(0, 4)).toEqual([
      ...["D", "Round 3 of 9 · any double", "Nothing hit yet: 28 becomes 14", "3 of 9 · nothing yet: 28 becomes 14"],
    ]);
    expect(practiceLabel(at(log), 0)).toBe("Ann, aim at any double, 28 points");
    log = play(log, "D16");
    expect(shows(log)[3]).toBe("3 of 9 · any double · +32");
  });

  it("ends with each round, and what was halved", () => {
    const script = ["S15", "MISS", "D1", "S17", "S18", "MISS", "S19", "S20", "DB"].map((d) => `${d} MISS MISS`);
    const log = game(scoring("halve-it", "Ann"), script.join(" | "));
    // 55, 28, 30, 47, 65, 33, 52, 72, 122.
    expect(gameResult(gameState(log))).toEqual({ who: "Ann", what: "scored 122" });
    expect(listHeads(end(log))!.map((h) => h.name)).toEqual(["15", "16", "D", "17", "18", "T", "19", "20", "Bull"]);
    expect(listRows(end(log))[0]!.map((c) => c.name)).toEqual([
      ...["+15", "½", "+2", "+17", "+18", "½", "+19", "+20", "+50"],
    ]);
    expect(listRows(end(log))[0]![5]!.said).toBe("any treble, halved");
    expect(listText(end(log))).toBe("Halved at: 16, any treble.");
    expect(rematchText(end(log))).toBe("Rematch to play the same game again.");
  });
});

describe("Shanghai", () => {
  it("says what is left for one, as long as the darts can still do it", () => {
    const from = (script: string) => shows(game(scoring("shanghai", "Ann", "Bob"), script)).slice(1, 4);
    expect(from("")).toEqual(["Round 1 of 7", null, "1 of 7"]);
    const two = "Shanghai: double and treble left";
    expect(from("S1")).toEqual(["Round 1 of 7 · +1 this round", two, `1 of 7 · ${two}`]);
    expect(from("S1 T1")).toEqual([
      "Round 1 of 7 · +4 this round",
      "Shanghai: double left",
      "1 of 7 · Shanghai: double left",
    ]);
    // Twice the same, or a miss.
    expect(from("S1 S1")).toEqual(["Round 1 of 7 · +2 this round", null, "1 of 7 · +2"]);
    expect(from("MISS S1")).toEqual(["Round 1 of 7 · +1 this round", null, "1 of 7 · +1"]);
    expect(practiceRow(at(game(scoring("shanghai", "Ann", "Bob"))), 1)).toEqual({ value: 0, note: "" });
    expect(practiceRow(at(game(scoring("shanghai", "Ann", "Bob"), `${MISSED} |`)), 0).note).toBe("Last round 0");
  });

  it("says in which round it was, and shows the rounds that weren't thrown", () => {
    const log = game(scoring("shanghai", "Ann", "Bob"), `${MISSED} | S1 MISS MISS | T2 S2 D2`);
    expect(gameResult(gameState(log))).toEqual({ who: "Ann", what: "wins with Shanghai in round 2" });
    const [ann, bob] = listRows(end(log));
    expect(ann!.slice(0, 3).map((c) => [c.name, c.text, c.said])).toEqual([
      ["0", "", "1, 0 points"],
      ["+12", "Shanghai", "2, 12 points, Shanghai"],
      ["–", "", "3, not thrown"],
    ]);
    expect(bob!.slice(0, 2).map((c) => c.name)).toEqual(["+1", "–"]);
    expect(listText(end(log))).toBe("Ann 12 · Bob 1. The list is on the scoreboard.");
    const alone = game(scoring("shanghai", "Ann"), `${MISSED} | T2 S2 D2`);
    expect(gameResult(gameState(alone))).toEqual({ who: "Ann", what: "Shanghai in round 2" });
    // Only of the rounds that were thrown.
    expect(listText(end(alone))).toBe("Nothing at: 1.");
    expect(listText(end(game(scoring("shanghai", "Ann"), "T1 S1 D1")))).toBe("Points in every round.");
  });
});

describe("weakest doubles", () => {
  const deal = (known: boolean): DoublesDeal => ({
    doubles: ["D7", "DB", "D7", "D1", "D2", "D3", "D4", "D5", "D6", "D8"],
    weakest: known ? [{ double: "D7", darts: 14, hits: 2 }] : [],
  });
  const doubles = (...players: string[]): GameConfig => ({
    ...{ kind: "practice", game: "doubles", players },
    deals: players.map(() => deal(true)),
  });

  it("shows the double, how far it is, and why it is this one", () => {
    let log = game(doubles("Ann", "Bob"), "D7 MISS D7");
    expect([aimFor(at(log), 0), practiceValue(at(log), 0), practiceNote(at(log), 0)]).toEqual([
      ...["D7", "D7", "Round 1 of 10 · 2 hit"],
    ]);
    expect(slotsFor(gameState(log).turns[0], "doubles").map((s) => s!.note)).toEqual(["Hit", "–", "Hit"]);
    const why = (l: GameLog) => {
      const s = at(l);
      if (s.kind !== "doubles") throw new Error("another game");
      return [whyThisDouble(s, s.currentPlayer), remoteNote(s, s.currentPlayer)];
    };
    expect(why(log)).toEqual([
      "Probably one of your weakest: 2 of 14 hit before this game",
      "1 of 10 · 2 hit · before: 2 of 14",
    ]);
    log = play(log, `| ${MISSED} |`);
    expect(practiceValue(at(log), 0)).toBe("Bull");
    expect(practiceLabel(at(log), 0)).toBe("Ann, aim at Bull, 2 of 3 darts hit");
    expect(why(log)).toEqual(["One of the other doubles, at random", "2 of 10 · 2 hit · at random"]);
    expect(practiceRow(at(log), 1)).toEqual({ value: 0, note: "of 3 darts" });
    const unknown: GameConfig = { kind: "practice", game: "doubles", players: ["Ann"], deals: [deal(false)] };
    expect(why(game(unknown))[0]).toBe("At random, until Knurl knows your doubles better");
  });

  it("ends with what hit, each double once, and without a winner for more people", () => {
    const alone = game(doubles("Ann"), ["D7 MISS MISS", ...Array.from({ length: 9 }, () => MISSED)].join(" | "));
    expect(gameResult(gameState(alone))).toEqual({ who: "Ann", what: "hit 1 of 30" });
    const cells = listRows(end(alone))[0]!;
    expect(cells.map((c) => c.name)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "Bull"]);
    expect(cells[6]).toEqual({ name: "D7", isMade: true, mark: null, text: "1 of 6", said: "D7, 1 of 6 darts" });
    expect(listText(end(alone))).toBe("Hit: D7. Not hit: D1, D2, D3, D4, D5, D6, D8, Bull.");
    expect(weakestNow(end(alone))).toBe("D7 was 2 of 14 before this game. Now it's 3 of 20.");
    expect(rematchText(end(alone))).toBe("A rematch picks your doubles again, with these darts included.");
    const two = game(doubles("Ann", "Bob"), Array.from({ length: 20 }, () => MISSED).join(" | "));
    expect(gameResult(gameState(two))).toEqual({ who: "Weakest doubles", what: "10 rounds done" });
    expect(listText(end(two))).toBe("Ann 0 of 30 · Bob 0 of 30. The list is on the scoreboard.");
    expect(weakestNow(end(two))).toBeNull();
    expect(rematchText(end(two))).toMatch(/included, and Bob throws first\.$/);
  });
});
