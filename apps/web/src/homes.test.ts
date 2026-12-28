/** What the remote says and allows in a match between two homes: Ann throws at board 1, and Bob at board 2. */
import { fromSnapshot, toSnapshot, type Member } from "@knurl/protocol";
import { newGame, takeout, throwDart, windowState, type GameConfig, type Segment } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { lastVisitOf } from "./components/LastVisit";
import { commandFor, outcome } from "./fixDart";
import { follows, isOwn, letInBy, otherHome, remoteElsewhere, upNextElsewhere } from "./homes";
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
  return { snapshot, game: windowState(fromSnapshot(snapshot)) };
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
  const says = (more: Partial<Parameters<typeof remoteElsewhere>[0]> = {}) =>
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
    // Somebody pressed Next, or another player has had a turn since.
    const early = play("T20 S6 |");
    expect(outcome(early.snapshot, early.game, at(0, 1), null)!.fixed.text).toContain("Dart 2 is a miss now.");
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
