/** What the remote says and allows in a match between two homes: Ann throws at board 1, and Bob at board 2. */
import { fromSnapshot, toSnapshot, type Member } from "@knurl/protocol";
import { correctDart, newGame, takeout, throwDart, windowState, type GameConfig, type Segment } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { lastVisitOf } from "./components/LastVisit";
import { commandFor, outcome } from "./fixDart";
import {
  onlyScreens,
  connectedLine,
  follows,
  isOwn,
  letInBy,
  otherHome,
  remoteElsewhere,
  tvElsewhere,
  tvHere,
  upNextElsewhere,
} from "./homes";
import { matchState } from "./turnState";
import { takenBack } from "./undo";

const config = (more: object = {}) =>
  ({
    ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double", legs: 2 },
    ...{ boards: [1, 2], ...more },
  }) as GameConfig;
/** "|" is a Next. */
function play(script: string, more?: object) {
  let log = newGame(config(more));
  for (const s of script.split(" ").filter(Boolean))
    log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
  const snapshot = toSnapshot("g", log);
  return { log, snapshot, game: windowState(fromSnapshot(snapshot)) };
}
const boards = [
  { board: 1, name: "Ann's board" },
  { board: 2, name: "Bob's board" },
];
const member = (role: Member["role"], board?: number) => ({ clientId: `${role}${board}`, role, board }) as Member;

it("knows the other home by its board, and whether anybody there can enter scores", () => {
  const at = (members: Member[], board: number | undefined = 1) => otherHome({ board, boards, members });
  expect(at([member("remote", 1)])).toEqual({ board: 2, name: "Bob's board", isThere: false, canEnter: false });
  expect(at([member("scoreboard", 2)])).toMatchObject({ isThere: true, canEnter: false });
  for (const role of ["remote", "camera"] as const) expect(at([member(role, 2)])).toMatchObject({ canEnter: true });
  // One that only watches is at no board.
  expect(at([member("remote")])).toMatchObject({ isThere: false });
  expect(at([], 2)).toMatchObject({ name: "Ann's board" });
  // Nobody has joined yet, so there is nothing to say about it.
  expect(otherHome({ board: 1, boards: [boards[0]!, { board: 2, name: "" }], members: [] })).toBeNull();
  expect(otherHome({ board: undefined, boards, members: [] })).toBeNull();
  expect(otherHome({ board: undefined, boards: null, members: [] })).toBeNull();
});

it("says who is up next at the other board, and nothing between two people here or after a leg", () => {
  expect(upNextElsewhere(play("T20 T20 T20").game, 1)).toBe("Bob");
  expect(upNextElsewhere(play("T20 T20 T20").game, 2)).toBeNull();
  expect(upNextElsewhere(play("T20", { players: ["Ann", "Cas", "Bob"], boards: [1, 1, 2] }).game, 1)).toBeNull();
  expect(upNextElsewhere(play("D20", { startScore: 40 }).game, 1)).toBeNull();
  // Seen from the board that isn't up, that is nothing about here.
  expect(upNextElsewhere(play("T20", { players: ["Ann", "Cas", "Bob"], boards: [1, 1, 2] }).game, 2)).toBeNull();
  expect(upNextElsewhere(play("T20", { boards: undefined }).game, undefined)).toBeNull();
});

describe("the hint on the remote while the other home is up", () => {
  const other = { board: 2, name: "Bob's board", isThere: true, canEnter: true };
  const says = (more: Partial<Parameters<typeof remoteElsewhere>[0]> = {}) => hint(more).text;
  const hint = (more: Partial<Parameters<typeof remoteElsewhere>[0]>) =>
    remoteElsewhere({ game: play("T20 |").game, other, held: null, offline: null, fourth: false, ...more });

  it("says where they throw, and what waits here", () => {
    expect(says()).toBe("Bob is throwing at Bob's board.");
    expect(says({ held: { turn: 2, darts: 1 } })).toBe("Bob is throwing. Your dart counts when you're up.");
    expect(says({ held: { turn: 2, darts: 2 } })).toBe("Bob is throwing. Your 2 darts count when you're up.");
    for (const held of [
      { turn: 2, darts: 3 },
      { turn: 2, darts: 0, complete: true as const },
    ])
      expect(says({ held })).toBe("Bob is throwing. Your turn is already entered.");
    const { game } = play("|", { players: ["Ann", "Bartholomeus"] });
    expect(says({ game })).toBe("Bartholome… is throwing at Bob's board.");
  });

  it("asks about a false third dart first, and for the missing one once they have thrown", () => {
    expect(says({ fourth: true, offline: "short" })).toBe("The cameras saw a 4th dart. Tap a wrong one to fix it.");
    expect(says({ fourth: true, game: play("T20 | S1").game })).toBe(
      "Bob has thrown already. Give the wrong dart the score of the missing one.",
    );
  });

  it("says that they are away, or can't enter anything, and that this device has no board", () => {
    expect(says({ offline: "short" })).toBe("Bob's board is offline. The match waits, and no dart is lost.");
    expect(says({ offline: "long" })).toBe("Bob's board isn't back yet. Wait, or end the game under Game options.");
    expect(says({ other: { ...other, canEnter: false } })).toBe("Nobody can enter scores at Bob's board.");
    expect(says({ other: null, fourth: true })).toBe("Choose your board first.");
  });
});

it("the remote stands out only for what keeps the match waiting, or asks something", () => {
  const other = { board: 2, name: "Bob's board", isThere: true, canEnter: true };
  const isNews = (more: Partial<Parameters<typeof remoteElsewhere>[0]>) =>
    remoteElsewhere({ game: play("T20 |").game, other, held: null, offline: null, fourth: false, ...more }).isNews;
  const waits = [{ offline: "short" }, { offline: "long" }, { other: { ...other, canEnter: false } }] as const;
  for (const more of [...waits, { fourth: true }]) expect(isNews(more), JSON.stringify(more)).toBe(true);
  for (const more of [{}, { other: null }, { held: { turn: 2, darts: 1 } }, { held: { turn: 2, darts: 3 } }])
    expect(isNews(more), JSON.stringify(more)).toBe(false);
});

describe("what is of this home", () => {
  it("is the last visit at its own board, also while the other one throws", () => {
    const { game } = play("T20 | S1 | S5");
    expect(lastVisitOf(game, 1)?.turn).toBe(0);
    expect(lastVisitOf(game, 2)?.turn).toBe(1);
    expect(lastVisitOf(play("T20 | S1", { boards: undefined }).game, undefined)?.turn).toBe(0);
    expect([0, 1].map((player) => isOwn(game, { player }, 1))).toEqual([true, false]);
  });

  it("and Undo takes back only that: the own turn as long as the other home has no dart in the score", () => {
    const back = (script: string, board: number) => {
      const { game, snapshot } = play(script);
      return takenBack(game, false, snapshot.legs, board);
    };
    expect(back("T20 |", 1)).toEqual({ what: "next", player: 0 });
    expect(back("T20 | S1", 1)).toBeNull();
    expect(back("T20 | S1", 2)).toMatchObject({ what: "dart" });
    // Bob hasn't thrown: that turn before was Ann's.
    expect(back("T20 |", 2)).toBeNull();
    expect(back("T20 | S1 |", 1)).toBeNull();
    expect(back("T20 | S1 |", 2)).toEqual({ what: "next", player: 1 });
    // A total with its Next goes back in one press.
    const { game, snapshot } = play("T20 T20 T20 |");
    expect(takenBack(game, true, snapshot.legs, 2)).toBeNull();
  });
});

describe("fixing a dart", () => {
  const at = (turn: number, index: number) => ({ game: "g", turn, index });
  it("gives the turn back when it was never a dart and nobody has thrown since", () => {
    const says = (script: string, more?: object) => {
      const { game, snapshot } = play(script, more);
      return outcome(snapshot, game, at(0, 2), null);
    };
    expect(says("T20 S6 S11 |")).toMatchObject({
      now: ["T20", "S6"],
      fixed: { text: "Dart 3 is gone. You're up again." },
    });
    expect(says("T20 S6 S11 | S1")).toMatchObject({ fixed: { text: "Dart 3 is a miss now." } });
    // A bust went over as well, but without another dart it still is one.
    const bust = play("S5 T20 |", { startScore: 40 });
    const without = (index: number) => outcome(bust.snapshot, bust.game, at(0, index), null)!.fixed.text;
    expect([without(1), without(0)]).toEqual(["Dart 2 is gone. You're up again.", "Dart 1 is a miss now."]);
    // Another score can take the bust away as well, but a turn with three darts stays full.
    const scored = (script: string, index: number, segment: Segment) => {
      const { snapshot, game } = play(script, { startScore: 40 });
      return outcome(snapshot, game, at(0, index), { segment })!;
    };
    expect(scored("S5 T20 |", 1, "S20")).toEqual({
      ...{ now: ["S5", "S20"], fixed: { text: "Dart 2 is S20 now. You're up again." } },
    });
    expect(scored("S5 T20 |", 1, "MISS").fixed.text).toBe("Dart 2 is a miss now. You're up again.");
    for (const [script, index, segment] of [
      ["S5 S5 T20 |", 2, "S20"],
      ["S5 T20 |", 1, "T19"],
      ["S20 T20 |", 1, "D10"],
      ["S5 T20 | S1", 1, "S20"],
    ] as const)
      expect(scored(script, index, segment).fixed.text, script).not.toContain("up again");
    // Somebody pressed Next, or another player has had a turn since.
    const early = play("T20 S6 |");
    expect(outcome(early.snapshot, early.game, at(0, 1), null)!.fixed.text).toContain("Dart 2 is a miss now.");
    // Then the last of the misses that it filled in got a score: that makes the turn a full one.
    const filled = correctDart(play("T20 |").log, 0, 2, { segment: "S5" });
    const seen = toSnapshot("g", filled);
    const fixes = (to: Segment | null) =>
      outcome(seen, windowState(fromSnapshot(seen)), at(0, 2), to && { segment: to })!.fixed.text;
    expect([fixes(null), fixes("S1")]).toEqual(["Dart 3 is gone. You're up again.", "Dart 3 is S1 now."]);
    const three = { players: ["Ann", "Bob", "Cas"], boards: [1, 2, 2] };
    expect(says("T20 S6 S11 | S1 |", three)).toMatchObject({ fixed: { text: "Dart 3 is a miss now." } });
    // With one board, or between two people here, somebody pressed Next.
    expect(says("T20 S6 S11 |", { boards: undefined })).toMatchObject({ fixed: { text: "Dart 3 is a miss now." } });
    expect(says("T20 S6 S11 |", { boards: [1, 1] })).toMatchObject({ fixed: { text: "Dart 3 is a miss now." } });
  });

  it("says how many darts go with it, because the other home can have thrown one more", () => {
    const { snapshot } = play("D20 | S1 S5", { startScore: 40 });
    const send = (to: Segment) => commandFor(snapshot, { ref: at(0, 0), was: ["D20"] }, { segment: to });
    expect(send("S20")).toMatchObject({ takes: 2 });
    expect(send("S20")).not.toHaveProperty("takesNone");
    const one = play("D20 | S1 S5", { startScore: 40, boards: undefined }).snapshot;
    expect(commandFor(one, { ref: at(0, 0), was: ["D20"] }, { segment: "S20" })).not.toHaveProperty("takes");
  });
});

it("says which game a press goes with, only between two homes", () => {
  const { snapshot } = play("");
  expect(follows(boards, snapshot)).toEqual({ follows: "g" });
  expect(follows(boards, null)).toEqual({ follows: null });
  expect(follows(null, snapshot)).toEqual({});
});

it("knows that the other home let this device in, as long as nobody here said that it is theirs", () => {
  const at = (members: Member[]) => letInBy({ clientId: "remote2", boards, members });
  expect(at([member("remote", 1), { ...member("remote", 2), guest: true }])).toBe("Ann's board");
  expect(at([member("remote", 2)])).toBeNull();
  // Only about itself.
  expect(at([member("remote", 2), { ...member("camera", 2), guest: true }])).toBeNull();
  expect(letInBy({ clientId: "remote2", boards: null, members: [member("remote", 2)] })).toBeNull();
});

describe("the TV", () => {
  const other = { board: 2, name: "Bob's board", isThere: true, canEnter: true };
  const away = (more: object = {}) => tvElsewhere({ other, offline: false, fourth: false, dartsLeft: false, ...more });

  it("says where they throw, or first what people have to do here", () => {
    expect(away()).toEqual({ text: "At Bob's board", is: "away" });
    expect(away({ dartsLeft: true, offline: true })).toEqual({ text: "Take your darts out", is: null });
    expect(away({ fourth: true, dartsLeft: true })).toEqual({ text: "Check the darts first", is: null });
    expect(away({ offline: true })).toEqual({ text: "The other board is offline", is: "ink" });
    expect(away({ other: { ...other, canEnter: false } })).toEqual({
      text: "Nobody can enter scores at Bob's board",
      is: "ink",
    });
  });

  it("says that somebody here is up, and who is next as the turn goes over", () => {
    const here = (script: string, waits: number | null = null, more?: object) =>
      tvHere(play(script, more).game, 1, waits);
    expect(here("")).toEqual({ text: "You're up", is: null });
    expect(here("T20")).toBeNull();
    expect(here("T20 T20 T20")).toEqual({ text: "Next: Bob", is: "next" });
    expect(here("T20 T20 T20", 0)).toEqual({ text: "Press Next when it's right", is: null });
    // Between two people here everything is as usual, and so is a leg that is won or a room for one home.
    expect(here("T20 T20 T20", null, { boards: [1, 1] })).toBeNull();
    expect(here("D20", null, { startScore: 40 })).toBeNull();
    // That was about another turn.
    expect(here("T20 T20 T20", 7)).toEqual({ text: "Next: Bob", is: "next" });
    expect(here("", null, { boards: undefined })).toBeNull();
  });

  it("goes before what a camera asks only when the turn goes over by itself", () => {
    const { game } = play("T20 T20 T20");
    const asks = "Darts out? Press Next";
    const next = { text: "Next: Bob", is: "next" } as const;
    const looks = { text: "Press Next when it's right", is: null };
    expect(matchState(game, asks, null, next)).toEqual(next);
    expect(matchState(game, null, null, looks)).toEqual(looks);
    expect(matchState(game, asks, null, looks).text).toBe(asks);
  });
  it("names what is connected at the other home in the lobby", () => {
    expect(connectedLine([], 2)).toBe("Not connected");
    expect(connectedLine([member("remote", 1), member("camera", 2)], 2)).toBe("Camera connected");
    const all = [member("camera", 2), member("remote", 2), member("remote", 2), member("scoreboard", 2)];
    expect(connectedLine(all, 2)).toBe("TV, remote and camera connected");
    expect(connectedLine(all.slice(0, 2), 2)).toBe("Remote and camera connected");
  });
});

it("knows a board where only screens are, so that nobody can enter scores there", () => {
  const at = (role: "remote" | "camera" | "scoreboard", board?: number) => ({
    ...{ clientId: `${role}${board}`, role },
    ...(board !== undefined && { board }),
  });
  expect(onlyScreens([at("scoreboard", 2), at("remote", 1)], 2)).toBe(true);
  expect(onlyScreens([at("scoreboard", 2), at("camera", 2)], 2)).toBe(false);
  // Nobody at all is something else, and a phone without a board doesn't help them.
  expect(onlyScreens([at("remote", 1)], 2)).toBe(false);
  expect(onlyScreens([at("scoreboard", 2), at("remote")], 2)).toBe(true);
});
