import type { CameraStatus, Member } from "@knurl/protocol";
import { expect, it } from "vitest";
import type { DetectorEvent } from "@knurl/protocol/detector";
import { cameraSays } from "./computersTurn";
import { gameState, newGame, takeout as endVisit, throwDart, type GameLog, type Segment } from "@knurl/rules";
import {
  countedAfter,
  countedIn,
  withoutOne,
  countingText,
  countsTurn,
  BEGIN_TOO,
  dartMissing,
  mayStillSee,
  missedVisit,
  NOTHING_COUNTED,
  peopleFinish,
  placeOf,
  stillThere,
  unasked,
  type Counted,
  type Place,
} from "./counting";

const dart: DetectorEvent = { type: "dart", dart: { segment: "S20" } };
const takeout: DetectorEvent = { type: "takeout" };
const starting: DetectorEvent = { type: "status", status: "starting" };
const lost: DetectorEvent = { type: "status", status: "no-board" };
const at = (turn: number, game = "g1"): Place => ({ game, turn });
const after = (...events: [Parameters<typeof countedAfter>[1], (Place | null)?][]): Counted =>
  events.reduce((c, [e, place]) => countedAfter(c, e, place), NOTHING_COUNTED);

const says = (o: Partial<Parameters<typeof countingText>[0]> = {}) =>
  countingText({
    ...{ status: "ready", waiting: false, settling: false, darts: 0, over: false, fourth: false, connected: true },
    ...{ counted: NOTHING_COUNTED, place: at(3), pulling: false, longWithout: false, missed: false, hint: null },
    ...{ maybeOut: false, doubtsTwenty: false, leftToPeople: false, anotherCounts: false, missing: false },
    notAdded: null,
    away: null,
    ...o,
  });
const STARTING = { status: "Starting", line: "Darts don't count yet. Tap them below.", unsure: true };

it("says whether darts count, and what to do when they don't", () => {
  expect(says()).toEqual({ status: "Counting darts" });
  expect(says({ status: "starting" })).toEqual(STARTING);
  const waiting = (darts: number, over = false) => {
    const { status, line, unsure } = says({ waiting: true, darts, over });
    expect(unsure).toBe(true);
    return [status, line];
  };
  expect(waiting(0)).toEqual(["Take old darts out", "Tap new ones below."]);
  // Someone who takes them out now loses the rest of the turn.
  for (const darts of [1, 2]) expect(waiting(darts)).toEqual(["Tap this turn", "The camera counts the next one."]);
  // The third dart, or a bust before it.
  for (const said of [waiting(3), waiting(3, true), waiting(1, true)])
    expect(said).toEqual(["Take the darts out", "Then the camera counts."]);
  // With an empty board nobody needs to see that question.
  expect(says({ waiting: true, settling: true })).toEqual(STARTING);
});

it("leaves the status to the camera's own problem, if it has one, and says that people can tap", () => {
  for (const status of ["no-board", "paused", "error", "unavailable"] as const) {
    expect(says({ status, waiting: true })).toEqual({ line: "Tap darts below." });
    expect(says({ status, over: true })).toEqual({});
  }
});

it("asks to press the status before anything else while it isn't sure where the 20 is", () => {
  const says20 = (o: Parameters<typeof says>[0]) => says({ doubtsTwenty: true, ...o });
  for (const status of ["starting", "ready"] as const)
    for (const waiting of [true, false])
      expect(says20({ status, waiting, fourth: true })).toEqual({
        status: "Check the 20",
        line: "Press here. Until then, tap your darts.",
      });
  for (const o of [{ over: true }, { connected: false }])
    expect(says20(o)).toEqual({ status: "Check the 20", line: "Press here." });
});

it("says that people finish a turn, before it asks or says anything else about the darts", () => {
  const left = (o: Parameters<typeof says>[0]) => says({ leftToPeople: true, ...o });
  const said = { status: "Finish this turn", line: "Tap the rest, then press Darts out.", unsure: true };
  for (const o of [{}, { darts: 3 }, { over: true }, { maybeOut: true, darts: 2 }, { fourth: true }, { missed: true }])
    expect(left(o)).toEqual(said);
  expect(left({ doubtsTwenty: true }).status).toBe("Check the 20");
  // Without a connection the board can't be tapped.
  expect(left({ connected: false })).toEqual({ status: "Not counting yet", unsure: true, line: undefined });
});

it("doesn't ask people to tap darts that another camera counts", () => {
  const said = { status: "Not counting yet", line: "Another camera counts.", unsure: true };
  // Only one that waits for an empty board may never begin. The turn that it left is over soon.
  for (const [why, more] of [
    [{ leftToPeople: true }, {}],
    [{ waiting: true }, { others: true }],
  ] as const)
    for (const o of [{}, { darts: 1 }, { darts: 3 }, { over: true }, { maybeOut: true }, { fourth: true }]) {
      const all = { ...said, ...more };
      expect(says({ ...why, ...o, anotherCounts: true })).toEqual(all);
      expect(says({ ...why, ...o, anotherCounts: true, connected: false })).toEqual({ ...all, line: undefined });
    }
  // After a while it asks. Not on the TV: the other one counts.
  expect(BEGIN_TOO).toMatchObject({ status: said.status, line: "Board empty? Press here.", isEmpty: true });
  expect(BEGIN_TOO.stuck).toBeUndefined();
  expect(says({ leftToPeople: true, anotherCounts: true, doubtsTwenty: true }).status).toBe("Check the 20");
  // A phone that counts itself says what it always does.
  expect(says({ anotherCounts: true })).toEqual({ status: "Counting darts" });
  expect(says({ anotherCounts: true, over: true })).toEqual({ status: "Take the darts out" });
});

it("says so in the room only when no other camera counts", () => {
  const moved = { clientId: "a", role: "camera" as const, camera: { status: "starting" as const, leavesTurn: 3 } };
  const other = (status: "watching" | "no-board" | "starting") => ({
    clientId: "b",
    ...{ role: "camera" as const, camera: { status } },
  });
  const tapping = { clientId: "c", role: "camera" as const };
  const tv = { clientId: "t", role: "scoreboard" as const, name: "TV" };
  const now = (m: Member) => m.camera?.status;
  const finish = (members: Member[], turn: number, shown: (m: Member) => CameraStatus | undefined = now) =>
    peopleFinish(members, shown, turn);
  expect(finish([moved, tapping, tv], 3)).toBe(true);
  // The next turn: the camera's word can come a moment later.
  expect(finish([moved], 4)).toBe(false);
  expect(finish([other("watching")], 3)).toBe(false);
  expect(finish([moved, other("watching")], 3)).toBe(false);
  expect(finish([moved, { ...tapping, name: "Garage rig" }], 3)).toBe(false);
  for (const status of ["no-board", "starting"] as const) expect(finish([moved, other(status)], 3)).toBe(true);
  // Somebody is in front of the board to take the darts out. That camera will see it, and end the turn.
  expect(finish([moved, other("no-board")], 3, (m) => (m === moved ? "starting" : "watching"))).toBe(false);
  // It asks whether the darts are out: it still counts.
  const asking = { ...other("watching"), camera: { status: "watching" as const, asksDartsOut: true } };
  expect(finish([moved, asking], 3)).toBe(false);
  // One that leaves this turn to people too, whatever else it says.
  const both = { ...moved, clientId: "b", camera: { status: "watching" as const, leavesTurn: 3 } };
  expect(finish([moved, both], 3)).toBe(true);
  expect(countsTurn([both], now, 3)).toBe(false);
  expect(countsTurn([both], now, 4)).toBe(true);
  expect(countsTurn([tapping, tv], now, 3)).toBe(false);
});

it("doesn't ask to tap when nothing can be added to the turn", () => {
  expect(says({ status: "starting", over: true }).line).toBe("Darts don't count yet.");
  expect(says({ waiting: true, settling: true, over: true }).line).toBe("Darts don't count yet.");
});

it("says something else when what should be out is still there after a while", () => {
  const says = (darts: number, over = false, connected = true) => stillThere({ darts, over, connected });
  const empty = { status: "Board empty?", unsure: true, isEmpty: true, stuck: true, always: true };
  expect(says(0)).toEqual({ ...empty, line: "If so, press here. If not, tap your darts." });
  // The board can't be tapped without a connection, but the camera can count again.
  expect(says(0, false, false)).toEqual({ ...empty, line: "If so, press here." });
  // It counted some of them, so not that the board is empty: a press would leave the turn on.
  for (const darts of [1, 2]) {
    expect(says(darts)).toEqual({ status: "Dart missing?", line: "Not in the score? Tap it below.", stuck: true });
    expect(says(darts, false, false)).toBeNull();
  }
  // Darts out ends the turn, and that is what has to happen.
  const out = { status: "Darts out?", line: "Press Darts out before the next throw.", unsure: true };
  for (const said of [says(3), says(3, true), says(1, true), says(0, true)]) expect(said).toEqual(out);
  expect(says(3, true, false)!.line).toBeUndefined();
});

it("has no line without a connection, because the board can't be tapped then", () => {
  const offline = [
    ...[{}, { status: "starting" }, { status: "no-board" }, { waiting: true }, { waiting: true, darts: 1 }],
    ...[{ waiting: true, over: true }, { counted: after([dart]) }, { longWithout: true }],
  ] as Parameters<typeof says>[0][];
  for (const o of offline) expect(says({ ...o, connected: false }).line).toBeUndefined();
  // The status is still right.
  expect(says({ waiting: true, connected: false }).status).toBe("Take old darts out");
});

it("remembers the darts it counted until the board is empty, and for which visit each was", () => {
  expect(after([dart], [dart, at(0)], [lost, at(0)], [dart, at(1)]).darts).toEqual([null, at(0), at(1)]);
  expect(after([dart, at(0)], [takeout, at(0)]).darts).toEqual([]);
  // It starts looking from scratch, and will see what is still there as new.
  expect(after([dart, at(0)], [starting]).darts).toEqual([]);
});

it("forgets them when a person ends the visit, until that is taken back", () => {
  const over = [[dart, at(0)], [dart, at(0)], ["over"]] as const;
  expect(after(...over.map((e) => [...e] as [(typeof e)[0], Place?])).darts).toEqual([]);
  expect(after([dart, at(0)], ["over"], ["over"], ["back"]).darts).toEqual([at(0)]);
  expect(after([dart, at(0)], ["over"], [dart, at(1)], ["back"]).darts).toEqual([at(1)]);
  expect(after([dart, at(0)], ["over"], [takeout, at(1)], ["back"]).darts).toEqual([]);
});

it("remembers in which game it counted, also when the darts are out", () => {
  expect(after([dart, at(0)], [takeout]).game).toBe("g1");
  expect(after([dart, at(0)], [takeout], [dart]).game).toBe("g1");
  expect(after([dart, at(0)], ["over"], ["back"], [starting]).game).toBe("g1");
  expect(after([dart]).game).toBeNull();
});

const BEFORE = { status: "Take all darts out", line: "Not counted? Tap below.", unsure: true, asks: true };

it("asks for the darts when the visit is complete", () => {
  expect(says({ counted: after([dart, at(3)]) })).toEqual({ status: "Counting darts" });
  expect(says({ over: true, counted: after([dart, at(3)]) })).toEqual({ status: "Take the darts out" });
});

it("asks for darts from before: at once in a new game, and after a moment in a new turn", () => {
  for (const pulling of [true, false]) {
    expect(says({ pulling, counted: after([dart]) })).toEqual(BEFORE);
    expect(says({ pulling, counted: after([dart, at(3, "g0")]) })).toEqual(BEFORE);
  }
  const last = after([dart, at(2)], [dart, at(3)]);
  expect(says({ pulling: true, counted: last })).toEqual({ status: "Counting darts" });
  expect(says({ pulling: false, counted: last })).toEqual(BEFORE);
  // The turn was undone: the darts are from this one again.
  expect(says({ place: at(2), counted: after([dart, at(2)]) })).toEqual({ status: "Counting darts" });
  // Also when it has been long without a dart: with these in the board there may never be one.
  expect(says({ longWithout: true, counted: after([dart]) })).toEqual(BEFORE);
});

it("says after a long time that it has seen no dart, and what may help, until it counts one", () => {
  const line = (o: Parameters<typeof says>[0]) => says({ longWithout: true, ...o }).line;
  expect(line({})).toBe("No darts seen yet. Tap them below.");
  expect(line({ hint: "cut-off" })).toBe("Tap darts below, or aim the phone at the bull.");
  expect(line({ hint: "far" })).toBe("Tap darts below, or move the phone closer.");
  expect(line({ hint: "steep" })).toBe("Tap darts below, or move the phone to the front.");
  // Not about a phone that works, and not too soon.
  expect(says({ hint: "far" }).line).toBeUndefined();
  expect(line({ hint: "far", counted: after([dart, at(0)], [takeout]) })).toBeUndefined();
  // One in the game before says nothing about this one.
  expect(line({ counted: after([dart, at(0, "g0")], [takeout]) })).toBeDefined();
});

it("asks to check the darts when the cameras saw a fourth, if this one counts", () => {
  const fourth = { darts: 3, over: true, fourth: true };
  expect(says(fourth)).toEqual({ status: "Check the darts first", line: "Wrong one? Tap it." });
  expect(says({ ...fourth, connected: false })).toEqual({ status: "Check the darts first" });
  expect(says({ ...fourth, waiting: true }).status).toBe("Take the darts out");
  expect(says({ ...fourth, status: "no-board" }).status).toBeUndefined();
});

it("asks whether the board is empty only where it asked to take darts out", () => {
  const asks = (o: Parameters<typeof says>[0]) => says(o).asks === true;
  expect([0, 1, 2, 3].map((darts) => asks({ waiting: true, darts }))).toEqual([true, false, false, true]);
  // Then "Darts out" does it.
  expect(asks({ over: true })).toBe(false);
  expect(asks({ longWithout: true })).toBe(false);
});

it("counts a dart after the win for this turn, if another camera takes the win back", () => {
  const seen = after([dart, at(3)], [dart, placeOf({ game: { finished: true }, expect: at(3) })]);
  expect(placeOf({ game: { finished: false }, expect: at(3) })).toEqual(at(3));
  // The game goes on in the same turn.
  expect(says({ counted: seen, darts: 2 })).toEqual({ status: "Counting darts" });
  // While the game is over there is nothing to score it for. In the next one it is an old dart.
  expect(unasked(seen.darts)).toBe(1);
  expect(unasked(after([dart]).darts)).toBe(1);
  expect(unasked(after([dart, at(3)]).darts)).toBe(0);
  expect(says({ counted: seen, place: at(0, "g2") }).status).toBe("Take all darts out");
});

/** A game in which people entered these visits. An empty one was skipped. */
const played = (...visits: Segment[][]) =>
  gameState(
    visits.reduce<GameLog>(
      (log, darts) => endVisit(darts.reduce((l, segment) => throwDart(l, { segment }), log)),
      newGame({ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double" }),
    ),
  );

it("knows when a visit was entered by hand and the camera counted nothing in it", () => {
  const missed = (counted: Counted, ...visits: Segment[][]) => missedVisit("g1", played(...visits), counted);
  const once = after([dart, at(0)], [takeout, at(0)]);
  expect(missed(once, ["S20"])).toBe(false);
  expect(missed(once, ["S20"], ["S5"])).toBe(true);
  // It counted only misses there, or one of the darts.
  expect(missed(after([dart, at(0)], [{ type: "dart", dart: { segment: "MISS" } }, at(1)]), ["S20"], ["MISS"])).toBe(
    false,
  );
  // Someone pressed Next without a dart. Three misses that were tapped are darts.
  expect(missed(once, ["S20"], [])).toBe(false);
  expect(missed(once, ["S20"], ["MISS", "MISS", "MISS"])).toBe(true);
  // Not about the visit that goes on: people may be faster than the camera.
  const going = gameState(throwDart(played(["S20"]).log, { segment: "S5" }));
  expect(missedVisit("g1", going, once)).toBe(false);
  // It stays until the camera counts a dart again, also over a visit that was skipped.
  expect(missed(once, ["S20"], ["S5"], [])).toBe(true);
  expect(missed(after([dart, at(0)], ["over"], [dart, at(3)]), ["S20"], ["S5"], [])).toBe(false);
  // Not about a game in which it counted nothing yet, or while it waited for an empty board.
  expect(missed(NOTHING_COUNTED, ["S20"], ["S5"])).toBe(false);
  expect(missed(after([dart, at(0, "g0")]), ["S20"], ["S5"])).toBe(false);
  expect(missed(after([dart, at(0)], [starting], ["counts", at(2)]), ["S20"], ["S5"])).toBe(false);
});

it("asks for the darts it missed at once, or for a better place", () => {
  const line = (o: Parameters<typeof says>[0]) =>
    says({ missed: true, counted: after([dart, at(0)]), pulling: true, ...o }).line;
  expect(line({})).toBe("No darts seen lately. Tap them below.");
  expect(line({ hint: "far" })).toBe("Tap darts below, or move the phone closer.");
  expect(line({ over: true })).toBeUndefined();
});

it("asks nobody to tap without a connection, also not in the status", () => {
  const some = [
    ...[{}, { darts: 1 }, { darts: 2 }, { darts: 3 }, { over: true }].flatMap((o) => [
      { ...o, waiting: true },
      { ...o, waiting: true, settling: true },
      { ...o, missed: true, longWithout: true },
    ]),
    ...(["starting", "no-board", "paused", "error", "unavailable"] as const).map((status) => ({ status })),
  ];
  for (const o of some) expect(JSON.stringify(says({ ...o, connected: false }))).not.toMatch(/tap/i);
  expect(says({ waiting: true, darts: 1, connected: false }).status).toBe("Not counting yet");
});

it("asks whether the darts are out, before anything else that isn't a problem", () => {
  const open = { status: "Darts out?", line: "Then press Darts out. If not, throw on." };
  const full = { status: "Darts out?", line: "Press Darts out before the next throw." };
  const maybeOut = true;
  for (const o of [{ darts: 1 }, { darts: 2 }, { darts: 1, fourth: true }, { darts: 1, missed: true }])
    expect(says({ maybeOut, ...o })).toEqual(open);
  // The next throw is another player's.
  for (const o of [{ darts: 3 }, { darts: 1, over: true }, { darts: 3, over: true, fourth: true }])
    expect(says({ maybeOut, ...o })).toEqual(full);
  // Then it doesn't count, or can't see: that goes first.
  expect(says({ maybeOut, waiting: true }).status).toBe("Take old darts out");
  expect(says({ maybeOut, status: "no-board", darts: 1 })).toEqual({ line: "Tap darts below." });
});

it("remembers that the camera doesn't know whether its darts are out, until it sees more or the visit ends", () => {
  const unsure = (is: boolean): DetectorEvent => ({ type: "unsure", unsure: is });
  const asks = after([dart, at(0)], [unsure(true)]);
  expect(asks).toMatchObject({ unsure: true, darts: [at(0)] });
  for (const e of [unsure(false), dart, takeout, starting, "over"] as const)
    expect(countedAfter(asks, e, at(0)).unsure ?? false).toBe(false);
  expect(countedAfter(asks, lost).unsure).toBe(true);
});

it("knows when another camera may still see the darts", () => {
  expect(mayStillSee({ camera: { status: "watching" } })).toBe(true);
  expect(mayStillSee({ camera: { status: "watching", asksDartsOut: true } })).toBe(false);
  expect(mayStillSee({ camera: { status: "no-board" } })).toBe(false);
  // A phone on which people only tap.
  expect(mayStillSee({})).toBe(false);
});

it("knows for how long the darts were out of sight when the doubt began, and forgets it when that is over", () => {
  const asks = countedAfter(NOTHING_COUNTED, { type: "unsure", unsure: true, goneFor: 2300 });
  expect(asks).toMatchObject({ unsure: true, goneFor: 2300 });
  expect(countedAfter(asks, { type: "unsure", unsure: false }).goneFor).toBeUndefined();
  expect(countedAfter(asks, "over").goneFor).toBeUndefined();
});

it("asks to look for a dart that it left out, after what comes first", () => {
  const MISSING = { status: "Dart missing?", line: "Not in the score? Tap it below." };
  const missing = (o: Parameters<typeof says>[0] = {}) => says({ missing: true, ...o });
  expect(missing({ notAdded: ["S5"] }).status).toBe("Not added");
  expect(missing()).toEqual(MISSING);
  // Before that it has seen nothing for a while, and also when it counted the next dart.
  expect(missing({ missed: true, longWithout: true, darts: 2 })).toEqual(MISSING);
  expect(missing({ maybeOut: true }).status).toBe("Darts out?");
  expect(missing({ darts: 3, fourth: true }).status).toBe("Check the darts first");
  expect(missing({ darts: 3 }).status).toBe("Counting darts");
  expect(missing({ darts: 3, over: true }).status).toBe("Take the darts out");
  expect(missing({ leftToPeople: true }).status).toBe("Finish this turn");
  // Then the board can't be tapped.
  expect(missing({ connected: false })).toEqual({ status: "Counting darts", line: undefined });
});

it("knows whether people have to look for a dart, unless another camera can have counted it", () => {
  const camera = (clientId: string, more: object) => ({
    clientId,
    role: "camera" as const,
    camera: { status: "watching" as const, ...more },
  });
  const misses = camera("a", { missesDart: 3 });
  const says = (turn: number, ...others: Parameters<typeof dartMissing>[0]) =>
    dartMissing([misses, ...others], (m) => m.camera?.status, turn, 0);
  expect(says(3)).toBe(true);
  expect(says(4)).toBe(false);
  expect(says(3, camera("b", {}))).toBe(false);
  // The other one left out a dart as well, doesn't see the board, or only taps.
  expect(says(3, camera("b", { missesDart: 3 }))).toBe(true);
  expect(says(3, camera("b", { status: "no-board" }))).toBe(true);
  expect(says(3, { clientId: "b", role: "camera" })).toBe(true);
  expect(dartMissing([camera("b", {})], (m) => m.camera?.status, 3, 1)).toBe(false);

  // Something that should be out takes the place of a dart. Before the first one perhaps nobody has thrown.
  const asks = camera("a", { asksEmpty: true });
  const missing = (darts: number, ...members: Parameters<typeof dartMissing>[0]) =>
    dartMissing(members, (m) => m.camera?.status, 3, darts);
  expect([0, 1, 2, 3].map((darts) => missing(darts, asks))).toEqual([false, true, true, false]);
  expect(missing(1, asks, camera("b", {}))).toBe(false);
  expect(missing(1, asks, camera("b", { asksEmpty: true }))).toBe(true);
  // One that counts nothing: people tap the whole turn.
  expect(missing(1, camera("a", { asksEmpty: true, status: "starting" }))).toBe(false);
});

it("moves what it counted to the turn that begins, when that dart was thrown a moment too early", () => {
  const early = after([dart, { game: "g", turn: 1 }]);
  expect(countedIn(early, 2)).toEqual({ ...early, darts: [{ game: "g", turn: 2 }], upTo: { game: "g", turn: 2 } });
  expect(countedIn(after([dart]), 2).darts).toEqual([null]);
});

it("forgets what was never a dart, unless another camera counted that one", () => {
  const place = (turn: number, game = "g") => ({ game, turn });
  const counted: Counted = { ...NOTHING_COUNTED, darts: [null, place(1), place(2), place(2, "f"), place(2), place(2)] };
  const darts = (left: number) => withoutOne(counted, place(2), left).darts;
  expect(darts(2)).toEqual([null, place(1), place(2), place(2, "f"), place(2)]);
  expect(darts(0)).toEqual([null, place(1), place(2, "f")]);
  expect(darts(3)).toEqual(counted.darts);
});

it("says to wait while the computer throws, and what to do after a leg that it won", () => {
  const throws = { status: "Wait to throw", line: "The computer throws. Darts don't count now.", unsure: true };
  const won = { status: "Leg over", line: "Press Next leg to go on.", unsure: true };
  expect(says({ away: cameraSays("throws", 2) })).toEqual(throws);
  expect(says({ away: cameraSays("won", 2), over: true })).toEqual(won);
  expect(says({ away: cameraSays("waits", 2) })).toEqual({
    ...{ status: "Take the darts out", line: "The computer waits.", unsure: true },
  });
  // No other question about darts goes before it, also with its own three darts in the score.
  const all = { waiting: true, leftToPeople: true, maybeOut: true, fourth: true, missing: true, missed: true };
  const old = { counted: after([dart, at(1)]), longWithout: true, anotherCounts: true, darts: 3, over: true };
  expect(says({ away: cameraSays("throws", 2), ...all, ...old })).toEqual(throws);
  expect(says({ away: cameraSays("throws", 2), waiting: true, settling: true })).toEqual(throws);
  // There is nothing to tap now.
  expect(says({ away: cameraSays("throws", 2), connected: false })).toEqual({ ...throws, line: undefined });
});

it("lets a question about the board and a problem with the camera go before the computer's turn", () => {
  expect(says({ away: cameraSays("throws", 2), doubtsTwenty: true })).toEqual({
    status: "Check the 20",
    line: "Press here.",
  });
  expect(says({ away: cameraSays("won", 2), status: "no-board" })).toEqual({ line: "Press Next leg to go on." });
  expect(says({ away: cameraSays("throws", 2), status: "paused" })).toEqual({
    line: "The computer throws. Darts don't count now.",
  });
  expect(says({ away: cameraSays("waits", 2), status: "error" })).toEqual({ line: "The computer waits." });
  expect(says({ away: cameraSays("throws", 2), status: "starting" })).toMatchObject({
    status: "Starting",
    unsure: true,
  });
});

it("doesn't take the computer's darts for some that the camera missed", () => {
  const start = newGame({
    ...{ kind: "x01", players: ["Ann", "Computer"], startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
    computer: { player: 1, average: 40 },
  });
  const game = (hers: Segment[]) => {
    let log: GameLog = endVisit(throwDart(start, { segment: "S20" }));
    log = endVisit(throwDart(log, { segment: "S5" }));
    for (const segment of hers) log = throwDart(log, { segment });
    return gameState(hers.length ? endVisit(log) : log);
  };
  const once = after([dart, at(0)], [takeout, at(0)]);
  expect(missedVisit("g1", game([]), once)).toBe(false);
  // Her own that were tapped in, also with a turn of the computer after them.
  expect(missedVisit("g1", game(["S1"]), once)).toBe(true);
});

it("says which darts weren't added, after what makes the camera not count or what is in the board", () => {
  const refused = (o: Parameters<typeof says>[0] = {}) => says({ notAdded: ["T20", "S5"], ...o });
  // The camera goes on counting.
  expect(refused({ longWithout: true, missed: true })).toEqual({
    status: "Not added",
    line: "T20, S5. Check the score.",
    always: true,
  });
  const first = {
    "Check the 20": { doubtsTwenty: true },
    Starting: { status: "starting" },
    "Finish this turn": { leftToPeople: true },
    "Take old darts out": { waiting: true },
    "Darts out?": { maybeOut: true, darts: 1 },
    "Check the darts first": { fourth: true, darts: 3 },
    "Take the darts out": { over: true, darts: 3 },
    "Take all darts out": { counted: after([dart, at(2)]) },
  } as const;
  for (const [status, o] of Object.entries(first)) expect(refused(o).status).toBe(status);
  // These have a status of their own above the line.
  for (const status of ["no-board", "paused", "error", "unavailable"] as const)
    expect(refused({ status })).toEqual({ line: "Tap darts below." });
  expect(refused({ connected: false }).status).toBe("Counting darts");
});
