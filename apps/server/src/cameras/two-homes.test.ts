/**
 * One match from two homes: the cameras at a board only count for who throws there. Every dart here lands in a place of its
 * own, so that the score tells which one it is, who threw it and when. For more evenings (150 take over a minute):
 *
 *   EVENINGS=150 pnpm --filter @knurl/server exec vitest run two-homes --testTimeout=300000
 */
import { boardOf, dartsIn, gameState, type Dart } from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twoHomes, x01 } from "./two-homes-setup";

describe("the cameras at two boards", () => {
  it("count for who throws there, and nothing in the turn of the other home", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    expect(b.sees(0, -100)).toBe("late");
    expect(a.sees(0, -103)).toBe("changed");
    expect(b.sees(20, 20)).toBe("late");
    // That the other board is empty ends nothing here.
    expect(b.seesOut()).toBe("late");
    expect(g.turns()).toEqual(["T20"]);
    g.clock.now += 5000;
    expect(a.seesOut()).toBe("changed");
    expect(g.up()).toBe("Bob");
    expect(a.sees(0, 100)).toBe("late");
    expect(b.sees(0, -130)).toBe("changed");
    expect(g.turns()).toEqual(["T20", "S20"]);
  });

  it("only its own home hears that a camera keeps seeing something in the board", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    const [annsTv, bobsTv, nowhere] = [g.join("scoreboard", 1), g.join("scoreboard", 2), g.join("scoreboard")];
    const lists = ({ inbox }: typeof annsTv) => inbox.flatMap((m) => (m.type === "members" ? [m.members] : []));
    const camera = (d: typeof annsTv) =>
      lists(d)
        .at(-1)!
        .find((m) => m.role === "camera");
    const before = [bobsTv, nowhere, g.bob].map((d) => d.inbox.length);
    a.watches({ asksEmpty: true });
    for (const d of [annsTv, g.ann]) expect(camera(d)?.camera).toEqual({ status: "watching", asksEmpty: true });
    // Not even that something changed.
    expect([bobsTv, nowhere, g.bob].map((d) => d.inbox.length)).toEqual(before);
    expect(JSON.stringify([bobsTv.inbox, nowhere.inbox, g.bob.inbox])).not.toContain("asksEmpty");
    // It counts as before.
    expect(a.sees(0, -103)).toBe("changed");
    a.watches();
    expect(camera(annsTv)?.camera).toEqual({ status: "watching" });
  });

  it("a camera at one board doesn't wait for one at the other", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    b.sees(0, 100);
    a.sees(0, -100);
    b.watches();
    // With both at the same board this would be the takeout of a camera that is alone with its opinion.
    expect(a.seesOut()).toBe("changed");
    expect(g.up()).toBe("Bob");
  });

  it("two cameras at the same board still count one dart once", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, a2, b] = [g.camera(1, "a"), g.camera(1, "a2"), g.camera(2, "b")];
    expect(a.sees(0, -103)).toBe("changed");
    g.clock.now += 200;
    expect(a2.sees(2, -102)).toBe("merged");
    expect(g.turns()).toEqual(["T20"]);
    a.seesOut();
    expect(g.up()).toBe("Ann");
    a2.seesOut();
    expect(g.up()).toBe("Bob");
    expect(b.sees(0, -103)).toBe("changed");
  });

  it("says why to a simple detector, and takes nothing from one that hasn't got a board", () => {
    const g = twoHomes(x01([1, 2]));
    const [simple, nowhere] = [g.join("camera", 2), g.join("camera")];
    for (const c of [simple, nowhere]) {
      c.send({ type: "throw", source: "x", dart: { segment: "T20" } });
      expect(c.errors()).toMatchObject([{ code: "turn-closed", message: "The other board is up" }]);
    }
    g.ann.next();
    nowhere.send({ type: "throw", source: "x", dart: { segment: "T20" } });
    expect(g.turns()).toEqual(["", ""]);
    simple.send({ type: "throw", source: "x", dart: { segment: "T20" } });
    expect(g.turns()).toEqual(["", "T20"]);
  });

  it("old darts that only come out in the player's own next turn end nothing", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    for (const y of [-100, -130, 100]) {
      a.sees(0, y);
      g.clock.now += 3000;
    }
    g.ann.next();
    g.bob.next();
    expect(g.up()).toBe("Ann");
    // Somebody taps her first dart, and then takes the old ones out.
    g.ann.queue({ type: "throw", dart: { segment: "S5" } });
    a.newVisit();
    expect(a.seesOldOut()).toBe("late");
    expect([g.up(), g.turns()[2]]).toEqual(["Ann", "S5"]);
    // Her own darts of this turn do.
    a.sees(40, 40);
    expect(a.seesOut()).toBe("changed");
    expect(g.up()).toBe("Bob");
  });

  it("nor do those that were thrown while the other home was up", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    g.ann.next();
    expect(a.sees(0, 100)).toBe("late");
    g.bob.next();
    g.ann.queue({ type: "throw", dart: { segment: "S5" } });
    a.newVisit();
    expect(a.seesOldOut()).toBe("late");
    expect([g.up(), g.turns()[2]]).toEqual(["Ann", "S5"]);
    expect(a.sees(0, -100)).toBe("changed");
  });

  it("the camera sees the darts come out in Bob's turn, and counts again in Ann's next one", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    a.sees(0, -100);
    g.ann.next();
    b.sees(10, -100);
    expect(a.seesOut()).toBe("late");
    expect(g.up()).toBe("Bob");
    b.seesOut();
    expect(a.sees(0, -100)).toBe("changed");
    expect(g.turns()).toEqual(["T20", "T20", "T20"]);
  });

  it("a win that is taken back stops the cameras only where those darts are", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    a.sees(0, -166);
    expect(g.turns()).toEqual(["D20"]);
    a.seesOut();
    expect(g.up()).toBe("Bob");
    b.sees(0, 100);
    // It was a single: Ann goes on, and Bob's dart is still in his board.
    g.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" }, takes: 1 });
    expect([g.up(), g.turns()]).toEqual(["Ann", ["S20"]]);
    g.clock.now += 4000;
    expect(a.sees(0, 130)).toBe("changed");
    g.ann.next();
    expect(g.up()).toBe("Bob");
    expect(b.sees(50, 50)).toBe("late");
    b.seesOut();
    expect(b.sees(50, 50)).toBe("changed");
  });

  it("a camera that thought the darts were out ends nothing when it sees a new one: the next player is elsewhere", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, a2] = [g.camera(1, "a"), g.camera(1, "a2")];
    a.sees(0, -103);
    a2.sees(0, -103);
    expect(a.seesOut()).toBe("waits");
    g.clock.now += 1500;
    expect(a.sees(0, 100)).toBe("changed");
    expect([g.up(), g.turns()]).toEqual(["Ann", ["T20 T3"]]);
  });

  it("a camera at the other board is no reason to doubt what an offline one saw", () => {
    const g = twoHomes(x01([1, 2]));
    g.camera(2, "b");
    const a = g.camera(1, "a");
    const dart = { type: "throw", source: "m", dart: { segment: "T20", x: 0, y: -103 } };
    // Behind something that the server never got.
    const expected = { ...a.expected(), after: "gone" };
    expect(a.queue({ ...dart, view: { id: "a", visit: 1, dart: 1, seq: 1 } }, expected)).toBe("changed");
  });

  it("sees a dart again that never left, also when the other home has thrown since", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, a2] = [g.camera(1, "a"), g.camera(1, "a2")];
    a.sees(0, -103);
    a2.sees(0, -103);
    g.ann.next();
    g.bob.queue({ type: "throw", dart: { segment: "S1" } });
    a.seesOut();
    g.bob.next();
    g.clock.now += 500;
    a2.watches();
    // It was wrong about the empty board.
    expect(a.sees(0, -103)).toBe("late");
    expect(g.turns()).toEqual(["T20", "S1", ""]);
  });

  it("what the other home does in its turn says nothing about old darts here", () => {
    // Ann and Bob at one board, Cas and Dan at the other.
    const g = twoHomes(x01([1, 1, 2, 2]));
    const [a, a2] = [g.camera(1, "a"), g.camera(1, "a2")];
    g.ann.next();
    const darts: [number, number][] = [
      [0, -100],
      [40, 40],
      [-60, 20],
    ];
    for (const at of darts) {
      a.sees(...at);
      g.clock.now += 3000;
    }
    g.ann.next();
    g.bob.next();
    // The second camera sees Bob's darts only now, and that they come out. Nobody threw too early.
    for (const at of darts) expect(a2.sees(...at)).toBe("late");
    a2.seesOut();
    a.seesOut();
    g.bob.next();
    expect(g.up()).toBe("Ann");
    expect(a2.sees(80, 0)).toBe("changed");
  });

  it.each([true, false])("a win taken back later on, with the other home's darts out: %s", (isOut) => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    const b = g.camera(2, "b");
    for (const segment of ["S1", "S1", "D19"]) g.ann.queue({ type: "throw", dart: { segment } });
    g.ann.next();
    b.sees(0, 100);
    g.bob.next();
    if (isOut) b.seesOut();
    g.ann.queue({ type: "throw", dart: { segment: "S5" } });
    // Her first turn is complete without that win, and Bob's and her own later one are gone.
    g.ann.send({ type: "correct", turn: 0, index: 2, dart: { segment: "S19" }, takes: 2 });
    expect(g.turns()).toEqual(["S1 S1 S19"]);
    g.ann.next();
    expect(g.up()).toBe("Bob");
    // Another camera sees that dart for the first time. Is it still the old one?
    const b2 = g.camera(2, "b2");
    expect(b2.sees(0, 100)).toBe(isOut ? "changed" : "late");
  });

  it("a whole visit in the other home's turn leaves no doubt where only one person throws", () => {
    const seesVisit = (boards: number[], isLate: boolean) => {
      const g = twoHomes(x01(boards));
      const a = g.camera(1, "a");
      g.ann.next();
      const then = a.expected();
      if (isLate) g.bob.next();
      for (const at of [-100, 0, 100]) {
        expect(a.sees(at, 20, isLate ? then : undefined)).toBe("late");
        g.clock.now += 3000;
      }
      a.seesOut(isLate ? then : undefined);
      if (!isLate) g.bob.next();
      return a.sees(0, -103);
    };
    // Only Ann throws there, so the next dart is hers.
    expect(seesVisit([1, 2], false)).toBe("changed");
    // Cas or Ann can have thrown them, and then nobody knows who is next. Also when the camera says it later.
    expect(seesVisit([1, 2, 1], false)).toBe("late");
    expect(seesVisit([1, 2, 1], true)).toBe("late");
  });

  it("doesn't take a dart for one of the other home in the same place", () => {
    const g = twoHomes(x01([1, 2]));
    const [b, b2] = [g.camera(2, "b"), g.camera(2, "b2")];
    g.ann.queue({ type: "throw", dart: { segment: "T20", x: 0, y: -103 } });
    g.ann.next();
    for (const c of [b, b2]) c.sees(50, 50);
    // Back to Ann's turn, and on again.
    for (const home of [g.bob, g.ann]) home.send({ type: "undo" });
    expect(g.up()).toBe("Ann");
    g.ann.next();
    b.seesOut();
    expect(b.sees(0, -103)).toBe("changed");
    expect(g.turns()).toEqual(["T20", "T20"]);
  });

  it("remembers a fourth dart until the next turn there, whatever the other home does", () => {
    const g = twoHomes(x01([1, 2]));
    const [a, a2] = [g.camera(1, "a"), g.camera(1, "a2")];
    for (const at of [-120, -60, 0]) {
      for (const c of [a, a2]) c.watches();
      for (const c of [a, a2]) c.sees(at, 60);
      g.clock.now += 3000;
    }
    a.sees(60, 60);
    const fourth = [{ turn: 0, dart: { x: 60, y: 60 } }];
    expect(g.ann.state()).toMatchObject({ fourthDarts: fourth });
    expect(g.ann.state().fourthDart).toBeUndefined();
    g.ann.next();
    g.bob.queue({ type: "throw", dart: { segment: "S1" } });
    expect(g.ann.state()).toMatchObject({ fourthDarts: fourth });
    g.bob.next();
    expect(g.ann.state().fourthDarts).toBeUndefined();
  });

  it("the other home hears who threw, and nothing about the camera", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    a.watches({ pictures: true });
    a.sees(0, -103);
    expect(g.ann.state().cause!.by).toMatchObject({ role: "camera", board: 1, camera: { pictures: true } });
    const { by } = g.bob.state().cause!;
    expect(by).toEqual({ clientId: by.clientId, role: "camera", board: 1 });
  });

  it("each home has room for its own devices", () => {
    const g = twoHomes(x01([1, 2]));
    for (let i = 0; i < 15; i++) g.join("scoreboard", 1);
    expect(g.join("scoreboard", 2).state().game).not.toBeNull();
    const oneMore = () => g.join("scoreboard", 1);
    expect(oneMore().errors()).toMatchObject([{ message: "This room is full" }]);
  });

  it("no board uses up the messages of the other", () => {
    const g = twoHomes(x01([1, 2]), { roomBurst: 5, roomCommandsPerSecond: 1 });
    for (let i = 0; i < 9; i++) g.bob.send({ type: "undo" });
    expect(g.bob.errors().at(-1)).toMatchObject({ code: "rate-limited" });
    expect(g.ann.queue({ type: "throw", dart: { segment: "T20" } })).toBe("changed");
  });

  it("starts no game that doesn't say who throws where", () => {
    const g = twoHomes(x01([1, 2]));
    const { boards: _, ...without } = x01([1, 2]);
    g.bob.send({ type: "game.start", config: without, follows: g.bob.state().game!.id });
    expect(g.bob.errors()).toMatchObject([{ code: "invalid-config", message: "Reload this page to start a game" }]);
    expect(g.log().config.boards).toEqual([1, 2]);
  });
});

interface Thrown {
  player: number;
  /** The turn it is for, or -1 when it was thrown while another player was up. */
  turn: number;
  /** That turn was full already: the next one could begin before the last camera saw the dart. */
  mayBe?: number | undefined;
  board: 1 | 2;
}

/** Random evenings: with slow phones, darts that stay in the board, and people who throw while the other home is up. */
function evening(seed: number, boards: number[], camerasAt: [number, number]) {
  let a = seed * 7919;
  const random = () => (a = (a * 48271) % 2147483647) / 2147483647;
  const chance = (p: number) => random() < p;
  const g = twoHomes(x01(boards));
  /** `sawIn`: the turn in which it saw its last dart. */
  type Camera = ReturnType<typeof g.camera> & { inIt: number; isOld: boolean; sawIn: number };
  const homes = ([1, 2] as const).map((board, i) => ({
    board,
    remote: [g.ann, g.bob][i]!,
    cameras: Array.from({ length: camerasAt[i]! }, (_, n): Camera =>
      Object.assign(g.camera(board, `${board}-${n}`), { inIt: 0, isOld: false, sawIn: -1 }),
    ),
    darts: 0,
    /** The turn that began with a dart in it that was thrown a moment too early. Nobody takes that one out as an old one. */
    began: -1,
    inBoard: [] as { x: number; y: number }[],
    free: [] as { x: number; y: number }[],
  }));
  const thrown = new Map<string, Thrown>();
  const place = ({ x, y }: { x: number; y: number }) => `${x} ${y}`;
  /** Never within 25 mm of the ones before it, or where one was that every camera there saw come out. */
  const spots = Array.from({ length: 60 }, (_, i) => (i * 7) % 60).map((i) => ({
    x: (i % 10) * 26 - 117,
    y: Math.floor(i / 10) * 26 - 65,
  }));
  let n = 0;
  /** Darts of who was up that didn't count: the turn had ended, or nobody knew any more whose they were. */
  let refused = 0;
  const throwAt = (home: (typeof homes)[number], player: number, turn: number, mayBe?: number) => {
    const old = chance(0.15) && home.free.pop();
    const spot = spots[n % spots.length]!;
    const at = old
      ? { x: old.x, y: Math.round(old.y * 10 - 1) / 10 }
      : { x: spot.x + Math.floor(n / spots.length) / 10, y: spot.y };
    n++;
    home.darts++;
    home.inBoard.push(at);
    thrown.set(place(at), { player, turn, mayBe, board: home.board });
    for (const c of home.cameras) {
      if (!chance(0.96)) continue;
      c.inIt++;
      c.isOld = false;
      c.sawIn = gameState(g.log()).turnIndex;
      // On its way to the server while a full turn goes over.
      const seen = c.expected();
      if (mayBe !== undefined && chance(0.3)) g.clock.now += 2000;
      const answer = c.sees(at.x, at.y, seen);
      if (answer === "late" && turn >= 0) refused++;
      if (answer === "waits for its turn") c.sawIn++;
      if (home.cameras.length > 1) g.clock.now += 100;
    }
  };
  const takesOut = (home: (typeof homes)[number]) => {
    home.darts = 0;
    const sawAll = home.cameras.every((c) => c.inIt === home.inBoard.length);
    [home.free, home.inBoard] = [sawAll ? home.inBoard : [], []];
    for (const c of home.cameras) {
      // Only when it still holds them: its own page ends an old visit without a word.
      if (c.inIt > 0 && !c.isOld) c.seesOut();
      else if (c.isOld) c.seesOldOut();
      [c.inIt, c.isOld] = [0, false];
    }
  };
  /** Only those of a turn before. A camera that also holds a new one says nothing then. */
  const takesOldOut = (home: (typeof homes)[number]) => {
    for (const c of home.cameras) {
      if (!c.isOld) continue;
      c.seesOldOut();
      [c.inIt, c.isOld] = [0, false];
    }
  };
  let last = -1;
  /** Darts at the board that isn't up. A whole visit there makes it unsure who is next, and that has a test of its own. */
  let thrownEarly = 0;
  /** Further than now when somebody took a turn back. */
  let furthest = -1;
  const removed = new Set<string>();
  for (let step = 0; step < 260; step++) {
    const s = gameState(g.log());
    if (s.turnIndex > 150) break;
    const board = boardOf(s.log.config, s.currentPlayer);
    const [up, other] = board === 1 ? [homes[0]!, homes[1]!] : [homes[1]!, homes[0]!];
    if (s.turnIndex !== last) {
      last = s.turnIndex;
      furthest = Math.max(furthest, last);
      thrownEarly = 0;
      // As the page: when the turn is over, what its camera saw in it is old. Also at the board that isn't up.
      for (const c of homes.flatMap((h) => h.cameras))
        if (c.inIt > 0 && !c.isOld && c.sawIn < last) [c.isOld] = [true, c.newVisit()];
      if (dartsIn(s.log.turns[last]!) > 0) up.began = last;
    }
    // Who was up looks at the last turn again, or takes a dart out that wasn't one.
    const isNew = dartsIn(s.log.turns[s.turnIndex]!) === 0 && s.turnIndex > 0;
    if (isNew && boards[s.turns[s.turnIndex - 1]!.player] !== board && chance(0.05)) {
      const { darts } = s.turns[s.turnIndex - 1]!;
      const index = Math.floor(random() * darts.length);
      const dart: Dart = darts[index]!;
      if (chance(0.5)) other.remote.send({ type: "undo" });
      else {
        other.remote.send({ type: "remove", turn: s.turnIndex - 1, index });
        if (dart.x !== undefined && dart.y !== undefined) removed.add(place({ x: dart.x, y: dart.y }));
      }
      continue;
    }
    // Or takes back the last dart, just before the turn is over.
    if (s.turnClosed && chance(0.05)) {
      const last = s.turns[s.turnIndex]!.darts.at(-1) as Dart;
      up.remote.send({ type: "undo" });
      if (last.x !== undefined && last.y !== undefined) removed.add(place({ x: last.x, y: last.y }));
      continue;
    }
    if (chance(0.06) && thrownEarly < 2) {
      thrownEarly++;
      const waits = g.ann.state().held?.turn === s.turnIndex + 1;
      const isOver = s.turnClosed || furthest > s.turnIndex || waits;
      const isNext = boards[(s.currentPlayer + 1) % boards.length] === other.board;
      const mayBe = isOver && isNext ? s.turnIndex + 1 : undefined;
      throwAt(
        other,
        boards.findIndex((b) => b !== board),
        -1,
        mayBe,
      );
      // The other home can be up by now.
      if (gameState(g.log()).turnIndex !== s.turnIndex) continue;
    }
    if (chance(0.25) && other.darts > 0) takesOut(other);
    const isFull = s.turnClosed || up.darts >= 3;
    if (!isFull && chance(0.8)) {
      if (up.began !== s.turnIndex && chance(0.7)) takesOldOut(up);
      const before = dartsIn(g.log().turns[s.turnIndex]!);
      throwAt(up, s.currentPlayer, s.turnIndex);
      const now = gameState(g.log());
      // Nobody saw it: tapped in.
      if (now.turnIndex === s.turnIndex && dartsIn(now.log.turns[s.turnIndex]!) === before && !now.turnClosed)
        up.remote.queue({ type: "throw", dart: { segment: "S1" } });
    } else if (chance(0.6)) {
      takesOut(up);
      if (gameState(g.log()).turnIndex === s.turnIndex && !chance(0.3)) up.remote.next();
    } else up.remote.next();
    g.clock.now += 300 + Math.floor(random() * 4000);
    for (const c of homes.flatMap((h) => h.cameras)) c.watches();
  }
  /** Each dart of a camera in the score, and what it really was. */
  const wrong: string[] = [];
  const counted = new Set<string>();
  let right = 0;
  /** Thrown a moment too early, and counted in the turn it was for. */
  let early = 0;
  gameState(g.log()).turns.forEach((t, turn) => {
    for (const d of t.darts as readonly Dart[]) {
      if (d.x === undefined || d.y === undefined) continue;
      const key = place({ x: d.x, y: d.y });
      const real = thrown.get(key);
      if (!real) wrong.push(`${key} was never thrown`);
      else if (real.board !== boards[t.player]) wrong.push(`turn ${turn}: a dart of the other board`);
      else if (real.turn !== turn && real.mayBe !== turn) wrong.push(`turn ${turn}: a dart of turn ${real.turn}`);
      else if (counted.has(key)) wrong.push(`turn ${turn}: the same dart twice`);
      else if (removed.has(key)) wrong.push(`turn ${turn}: a dart that somebody took out`);
      else if (real.turn < 0) early++;
      else right++;
      counted.add(key);
    }
  });
  return { wrong, right, early, refused, turns: gameState(g.log()).turnIndex };
}

const EVENINGS = Number(process.env.EVENINGS ?? 8);
describe("random evenings from two homes", { timeout: 60_000 + EVENINGS * 1000 }, () => {
  // A turn goes over by itself.
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["one camera at each board", [1, 2], [1, 1]],
    ["two cameras at each board", [1, 2], [2, 2]],
    ["a camera in one home only", [1, 2], [0, 2]],
    ["two people at one board", [1, 2, 1], [1, 1]],
    ["two people after each other at one board", [1, 1, 2], [2, 1]],
  ] as const)("no dart counts for somebody else, for another turn or twice: %s", (_name, boards, cameras) => {
    let [right, early, turns, refused] = [0, 0, 0, 0];
    for (let seed = 1; seed <= EVENINGS; seed++) {
      const result = evening(seed, [...boards], [...cameras]);
      expect(result.wrong, `evening ${seed}`).toEqual([]);
      right += result.right;
      early += result.early;
      turns += result.turns;
      refused += result.refused;
    }
    // No turn ended too early either.
    expect(refused).toBe(0);
    // Otherwise this says nothing.
    expect(right / turns).toBeGreaterThan(0.5);
    expect(early).toBeGreaterThan(0);
  });
});
