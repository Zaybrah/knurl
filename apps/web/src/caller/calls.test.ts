import {
  gameState,
  newGame,
  parseSegment,
  takeout,
  throwDart,
  undo,
  type GameConfig,
  type GameLog,
  type GameState,
} from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { callsFor } from "./calls";
import { english } from "./phrasebook";

const x01 = (startScore: number, legs = 1): GameConfig => ({
  kind: "x01",
  players: ["Ann", "Bob"],
  startScore,
  inMode: "straight",
  outMode: "double",
  legs,
});

/** Every state along a script ("|" is a takeout, "<" an undo), as the TV sees them one by one. */
function states(config: GameConfig, script: string): GameState[] {
  let log: GameLog = newGame(config);
  const out = [gameState(log)];
  for (const tok of script.split(/\s+/).filter(Boolean)) {
    log = tok === "|" ? takeout(log) : tok === "<" ? undo(log) : throwDart(log, { segment: parseSegment(tok) });
    out.push(gameState(log));
  }
  return out;
}

/** What the caller says at each step of a script. */
function calls(config: GameConfig, script: string, finishes = true): string[][] {
  const s = states(config, script);
  return s.slice(1).map((next, i) => callsFor(s[i]!, next, finishes, english));
}

describe("callsFor", () => {
  it("says nothing for a game it is just seeing", () => {
    expect(callsFor(null, states(x01(501), "T20 T20 T20").at(-1)!, true, english)).toEqual([]);
  });

  it("calls a visit once, when it ends: after the third dart, or at a takeout", () => {
    expect(calls(x01(501), "T20 T20 T20 | S1 S1 |")).toEqual([
      [],
      [],
      ["One hundred and eighty!"],
      [],
      [],
      [],
      ["Two"],
    ]);
  });

  it("calls a bust as no score, and a checkout as game shot, and the match only when it ends one", () => {
    expect(calls(x01(40), "T20").at(-1)).toEqual(["No score"]);
    expect(calls(x01(40), "D20").at(-1)).toEqual(["Game shot"]);
    // First to 2: Ann wins leg 1, Bob leg 2, Ann the match.
    const match = calls(x01(40, 2), "D20 | D20 | D20");
    expect(match[0]).toEqual(["Game shot"]);
    expect(match[2]).toEqual(["Game shot"]);
    expect(match[4]).toEqual(["Game shot, and the match"]);
  });

  it("says what a player requires when they start a visit on a finish, if finishes are on", () => {
    // Ann leaves 32; Bob misses; Ann starts her next visit on 32.
    const script = "T20 S9 | MISS MISS MISS |";
    expect(calls(x01(101), script).at(-1)).toEqual(["Ann, you require thirty-two"]);
    expect(calls(x01(101), script, false).at(-1)).toEqual([]);
    // Above 170 there is no finish to call.
    expect(calls(x01(501), "T20 | MISS MISS MISS |").at(-1)).toEqual([]);
    // A visit that ends with the takeout is called first.
    expect(calls(x01(101), "T20 S9 | MISS |").at(-1)).toEqual(["No score", "Ann, you require thirty-two"]);
  });

  it("calls a visit again when an undo reopens it and it ends differently", () => {
    expect(calls(x01(501), "T20 T20 T20 < T19")).toEqual([
      [],
      [],
      ["One hundred and eighty!"],
      [],
      ["One hundred and seventy-seven"],
    ]);
  });

  it("calls Cricket visits by their marks", () => {
    const cricket: GameConfig = { kind: "cricket", players: ["Ann", "Bob"], mode: "standard" };
    expect(calls(cricket, "T20 T19 S18").at(-1)).toEqual(["Seven marks"]);
    expect(calls(cricket, "T20 T19 S18 | S1 S2 S3").at(-1)).toEqual(["No score"]);
  });
});
