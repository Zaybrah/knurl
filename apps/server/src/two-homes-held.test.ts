/** What comes in for a turn that hasn't begun, in a match between two homes: it counts when that turn begins. */
import { boardOf, dartsIn, gameState, type Dart, type Segment } from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twoHomes, x01 } from "./cameras/two-homes-setup";
import { FULL_TURN_MS } from "./hub";

type Game = ReturnType<typeof twoHomes>;
const WAITS = "waits for its turn";
const tap = (home: Game["ann"], ...segments: Segment[]) =>
  segments.map((segment) => home.queue({ type: "throw", dart: { segment } }));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a dart thrown a moment too early", () => {
  /** Ann's turn is full, and goes over in a moment. */
  const almostOver = (boards = [1, 2], start = 9999) => {
    const g = twoHomes({ ...x01(boards, start), legs: 2 });
    tap(g.ann, "S1", "S1", "S5");
    return g;
  };

  it("counts when his turn begins, and until then everybody knows of it", () => {
    const g = almostOver();
    const b = g.camera(2, "b");
    expect(b.sees(0, -103)).toBe(WAITS);
    expect([g.turns(), g.bob.state().held]).toEqual([["S1 S1 S5"], { turn: 1, darts: 1 }]);
    expect(g.join("scoreboard", 2).state().held).toEqual({ turn: 1, darts: 1 });
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 S1 S5", "T20"]]);
    expect(g.bob.state().held).toBeUndefined();
    // It never says that something waits for the turn that is on.
    for (const m of g.bob.inbox)
      if (m.type === "state" && m.held) expect(m.held.turn).toBeGreaterThan(m.game!.summary.turnIndex);
    expect(g.bob.state().cause).toMatchObject({ command: { type: "throw" }, by: { role: "camera", board: 2 } });
    expect(b.sees(0, 100)).toBe("changed");
  });

  it("counts once when two cameras saw it, and as the camera that saw it best says", () => {
    const g = almostOver();
    const [b, b2] = [g.camera(2, "b"), g.camera(2, "b2")];
    expect([b.sees(0, -103), b2.sees(2, -102)]).toEqual([WAITS, WAITS]);
    expect(g.bob.state().held).toEqual({ turn: 1, darts: 1 });
    g.clock.now += FULL_TURN_MS;
    expect(g.turns()).toEqual(["S1 S1 S5", "T20"]);
  });

  it("doesn't count when he takes it out before that", () => {
    const g = almostOver();
    const [b, b2] = [g.camera(2, "b"), g.camera(2, "b2")];
    for (const c of [b, b2]) c.sees(0, -103);
    expect(b.seesOut()).toBe("late");
    expect(g.bob.state().held).toBeUndefined();
    const late = [b, b2].map((c) => c.inbox.filter((m) => m.type === "ack" && m.result === "late").length);
    expect(late).toEqual([2, 1]);
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 S1 S5", ""]]);
    expect(b.sees(0, -103)).toBe("changed");
  });

  it("only when the turn of the other home is as good as over, and he is next", () => {
    const g = twoHomes(x01([1, 2]));
    const b = g.camera(2, "b");
    tap(g.ann, "S1", "S1");
    expect(b.sees(0, -103)).toBe("late");
    // Ann and Bob at one board, and Cas after them.
    const three = twoHomes(x01([1, 1, 2]));
    const c = three.camera(2, "c");
    tap(three.ann, "S1", "S1", "S5");
    expect(c.sees(0, -103)).toBe("late");
    // Not from Ann's own camera either: that is a fourth dart.
    const a = g.camera(1, "a");
    tap(g.ann, "S5");
    expect(a.sees(0, 100)).toBe("late");
  });

  it("not a dart of his last turn that comes in late, nor a tap", () => {
    const g = twoHomes(x01([2, 1]));
    const b = g.camera(2, "b");
    const then = b.expected();
    g.bob.next();
    tap(g.ann, "S1", "S1", "S5");
    expect(b.sees(0, -103, then)).toBe("late");
    const dart = { type: "throw", dart: { segment: "S20" }, source: "manual", view: { id: "b", visit: 1 } };
    expect(b.queue(dart)).toBe("turn-closed");
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), g.turns()]).toEqual(["Ann", ["", "S1 S1 S5", ""]]);
  });

  it("not Ann's own dart after she took her turn back, with the next player at her board", () => {
    const g = twoHomes(x01([1, 1, 2]));
    const [a, c] = [g.camera(1, "a"), g.camera(2, "c")];
    tap(g.ann, "S1");
    g.ann.next();
    g.ann.send({ type: "undo" });
    expect([g.up(), a.sees(0, -103)]).toEqual(["Ann", "changed"]);
    expect(c.sees(0, -103)).toBe("late");
    expect(g.turns()).toEqual(["S1 T20"]);
  });

  it("not when the win before it is taken back: that leg never was", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    tap(g.ann, "D20");
    g.ann.next();
    tap(g.bob, "S1", "S1", "S5");
    expect(a.sees(0, -103)).toBe(WAITS);
    g.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" }, takes: 3 });
    expect([g.up(), g.ann.state().held]).toEqual(["Ann", undefined]);
    // He hasn't been up in this leg yet.
    expect(b.sees(60, 60)).toBe("late");
    g.ann.next();
    g.bob.next();
    expect(g.turns()).toEqual(["S20", "", ""]);
  });

  it("a new one in the place of an old one that is out", () => {
    const g = twoHomes(x01([2, 1]));
    const b = g.camera(2, "b");
    b.sees(0, -103);
    b.seesOut();
    tap(g.ann, "S1", "S1", "S5");
    expect(b.sees(0, -103)).toBe(WAITS);
    g.clock.now += FULL_TURN_MS;
    expect(g.turns()).toEqual(["T20", "S1 S1 S5", "T20"]);
  });

  it("waits while Ann has taken her turn back, also when he couldn't know that yet", () => {
    const g = almostOver();
    const b = g.camera(2, "b");
    g.clock.now += FULL_TURN_MS;
    const then = b.expected();
    g.ann.send({ type: "undo" });
    expect(b.sees(0, -103, then)).toBe(WAITS);
    g.ann.send({ type: "undo" });
    // Her turn isn't full now, but it was his turn already.
    expect(b.sees(0, 100)).toBe(WAITS);
    g.clock.now += 60_000;
    expect([g.up(), g.bob.state().held]).toEqual(["Ann", { turn: 1, darts: 2 }]);
    tap(g.ann, "S20");
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 S1 S20", "T20 T3"]]);
  });

  it("also the next ones, when Ann takes her last dart back before her turn was over", () => {
    const g = almostOver();
    const b = g.camera(2, "b");
    expect(b.sees(0, -103)).toBe(WAITS);
    g.ann.send({ type: "undo" });
    expect(g.turns()).toEqual(["S1 S1"]);
    const others: [number, number][] = [
      [0, 100],
      [60, 60],
    ];
    for (const at of others) {
      g.clock.now += 1500;
      expect(b.sees(...at)).toBe(WAITS);
    }
    tap(g.ann, "S20");
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), g.turns()[1]!.split(" ")]).toEqual(["Bob", expect.arrayContaining(["T20", "T3"])]);
    expect(g.turns()[1]!.split(" ")).toHaveLength(3);
  });

  it("not when the leg was won after all", () => {
    const g = almostOver([1, 2], 42);
    const b = g.camera(2, "b");
    expect(b.sees(0, -103)).toBe(WAITS);
    g.ann.send({ type: "correct", turn: 0, index: 2, dart: { segment: "D20" } });
    expect(gameState(g.log()).legWinner).toBe(0);
    expect(g.bob.state().held).toBeUndefined();
    expect(b.inbox.filter((m) => m.type === "ack")).toMatchObject([{ result: "late" }]);
    g.ann.next();
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 S1 D20", ""]]);
  });

  it("nor in another game", () => {
    const g = almostOver();
    const b = g.camera(2, "b");
    b.sees(0, -103);
    g.ann.send({ type: "game.start", config: x01([2, 1]), follows: g.ann.state().game!.id });
    expect([g.turns(), g.bob.state().held]).toEqual([[""], undefined]);
  });

  it("an old dart that a second camera sees only now is no new one", () => {
    const g = twoHomes(x01([2, 1]));
    const [b, b2] = [g.camera(2, "b"), g.camera(2, "b2")];
    b.sees(0, -103);
    g.bob.next();
    tap(g.ann, "S1", "S1", "S5");
    expect(b2.sees(1, -103)).toBe("late");
    g.clock.now += FULL_TURN_MS;
    expect(g.turns()).toEqual(["T20", "S1 S1 S5", ""]);
  });

  it("with two people at a board, a whole visit that comes out again leaves nobody sure who is next", () => {
    const g = twoHomes(x01([1, 2, 1]));
    const a = g.camera(1, "a");
    g.ann.next();
    tap(g.bob, "S1", "S1", "S5");
    for (const x of [-100, 0, 100]) expect(a.sees(x, 20)).toBe(WAITS);
    a.seesOut();
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), a.sees(0, -103)]).toEqual(["Cas", "late"]);
  });
});

describe("a home that was offline while the other one took its turn back", () => {
  /** Ann's phone still shows her turn, number 2. Bob has taken his back. */
  const away = (options: Parameters<typeof twoHomes>[1] = {}) => {
    const g = twoHomes(x01([1, 2]), options);
    g.ann.next();
    tap(g.bob, "S1");
    g.bob.next();
    expect(g.up()).toBe("Ann");
    const { game, turn } = g.ann.expected();
    g.bob.send({ type: "undo" });
    expect(g.up()).toBe("Bob");
    return { ...g, at: (darts: number) => ({ game, turn, darts }) };
  };
  const throws = (g: ReturnType<typeof away>) =>
    (["S20", "S5", "T1"] as const).map((segment, i) => g.ann.queue({ type: "throw", dart: { segment } }, g.at(i)));

  it("keeps the whole turn, and its Next, until it begins", () => {
    const g = away();
    expect(throws(g)).toEqual([WAITS, WAITS, WAITS]);
    expect(g.join("remote", 1).state().held).toEqual({ turn: 2, darts: 3 });
    expect(g.ann.queue({ type: "takeout" }, g.at(3))).toBe(WAITS);
    expect(g.ann.state().held).toEqual({ turn: 2, darts: 3, complete: true });
    expect(g.turns()).toEqual(["", "S1"]);
    tap(g.bob, "S5");
    g.bob.next();
    expect([g.up(), g.turns()]).toEqual(["Bob", ["", "S1 S5", "S20 S5 T1", ""]]);
    expect(g.ann.errors()).toEqual([]);
  });

  it("without its Next that turn goes on", () => {
    const g = away();
    g.ann.queue({ type: "throw", dart: { segment: "S20" } }, g.at(0));
    g.bob.next();
    expect([g.up(), g.turns()]).toEqual(["Ann", ["", "S1", "S20"]]);
    expect(g.ann.next()).toBe("changed");
  });

  it("what she tapped stays when a camera sees that the board is empty", () => {
    const g = away();
    expect(throws(g)).toEqual([WAITS, WAITS, WAITS]);
    g.camera(1, "a").seesOut();
    g.bob.next();
    expect(g.turns()).toEqual(["", "S1", "S20 S5 T1"]);
  });

  it("of two phones the first one counts, and the other one hears that its dart doesn't", () => {
    const g = away();
    const other = g.join("remote", 1);
    g.ann.queue({ type: "throw", dart: { segment: "S20" } }, g.at(0));
    g.ann.queue({ type: "takeout" }, g.at(1));
    expect(other.queue({ type: "throw", dart: { segment: "S5" } }, g.at(0))).toBe(WAITS);
    g.bob.next();
    expect([g.up(), g.turns()]).toEqual(["Bob", ["", "S1", "S20", ""]]);
    expect(other.errors()).toMatchObject([{ code: "game-moved" }]);
    expect(g.ann.errors()).toEqual([]);
  });

  it("is counted against the limits when it comes in, and not again", () => {
    // Her phone says hello, starts the game, presses Next and sends these four.
    const g = away({ burst: 7, messagesPerSecond: 1e-6, roomBurst: 6, roomCommandsPerSecond: 1e-6 });
    expect(throws(g)).toEqual([WAITS, WAITS, WAITS]);
    expect(g.ann.queue({ type: "takeout" }, g.at(3))).toBe(WAITS);
    g.bob.next();
    expect(g.turns()).toEqual(["", "S1", "S20 S5 T1", ""]);
  });

  it("a camera at the other board says nothing about it", () => {
    // Cas, at Ann's board, was up when his camera lost its connection. Then Bob and Ann took their turns back.
    const g = twoHomes(x01([1, 2, 1]));
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    g.ann.next();
    g.bob.next();
    const at = a.expected();
    g.bob.send({ type: "undo" });
    g.ann.send({ type: "undo" });
    expect([g.up(), a.sees(0, -103, at)]).toEqual(["Ann", WAITS]);
    b.seesOut();
    g.ann.next();
    g.bob.next();
    expect(g.turns()).toEqual(["", "", "T20"]);
  });

  it("also a total", () => {
    const g = away();
    expect(g.ann.queue({ type: "visit", visit: { total: 60, darts: 3 } }, g.at(0))).toBe(WAITS);
    expect(g.ann.state().held).toEqual({ turn: 2, darts: 0, complete: true });
    g.bob.next();
    expect(g.turns()).toEqual(["", "S1", "total"]);
  });

  it.each([true, false])("a turn that a camera saw stays when the darts come out, with its Next: %s", (hasNext) => {
    const g = away();
    const a = g.camera(1, "a");
    for (const [i, y] of [-103, 100, 130].entries()) {
      expect(a.sees(0, y, g.at(i))).toBe(WAITS);
      g.clock.now += 3000;
    }
    if (hasNext) {
      expect(a.seesOut(g.at(3))).toBe(WAITS);
      // Another camera sees it when they are back.
      g.camera(1, "a2").seesOut();
    } else a.seesOut();
    g.bob.next();
    expect([g.up(), g.turns()]).toEqual(hasNext ? ["Bob", ["", "S1", "T20 T3 S3", ""]] : ["Ann", ["", "S1", ""]]);
  });

  it("old darts that come out just then are no Next", () => {
    const g = away();
    const a = g.camera(1, "a");
    expect(a.seesOut(g.at(0))).toBe("late");
    expect(g.ann.state().held).toBeUndefined();
    g.bob.next();
    expect([g.up(), g.turns()]).toEqual(["Ann", ["", "S1", ""]]);
  });

  it("a server that has just started also knows that his turn had begun", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S1");
    g.ann.next();
    g.restart();
    const [ann, b] = [g.join("remote", 1), g.camera(2, "b")];
    ann.send({ type: "undo" });
    expect(b.sees(0, -103)).toBe(WAITS);
    ann.next();
    expect(g.turns()).toEqual(["S1", "T20"]);
  });

  it("what she sends twice counts once, and what she sends after a restart too", () => {
    const g = away();
    const dart = { type: "throw", id: "x", op: "x", dart: { segment: "S20" }, expect: g.at(0) };
    g.ann.send(dart);
    const again = g.join("remote", 1);
    again.send(dart);
    g.ann.leave();
    expect(again.state().held).toEqual({ turn: 2, darts: 1 });
    g.bob.next();
    expect(g.turns()).toEqual(["", "S1", "S20"]);
    // Nothing of a phone that is gone: it still has it.
    const other = away();
    other.ann.send({ ...dart, expect: other.at(0) });
    other.ann.leave();
    expect(other.bob.state().held).toBeUndefined();
    other.bob.next();
    expect(other.turns()).toEqual(["", "S1", ""]);
    const back = other.join("remote", 1);
    back.send({ ...dart, expect: other.at(0) });
    expect(other.turns()).toEqual(["", "S1", "S20"]);
  });

  it("what a phone sends again on the same connection is still waiting, and is said once", () => {
    const g = away();
    const queue = (["S20", "S5", "T1"] as const).map((segment, i) => ({
      ...{ type: "throw", id: `q${i}`, op: `q${i}`, dart: { segment } },
      expect: { ...g.at(i), ...(i > 0 && { after: `q${i - 1}` }) },
    }));
    const next = { type: "takeout", id: "q3", op: "q3", expect: { ...g.at(3), after: "q2" } };
    // As the page after "slow down": the whole queue, three times.
    for (let i = 0; i < 3; i++) for (const m of [...queue, next]) g.ann.send(m);
    expect(g.ann.errors()).toEqual([]);
    expect(g.ann.state().held).toEqual({ turn: 2, darts: 3, complete: true });
    g.bob.next();
    expect([g.up(), g.turns()]).toEqual(["Bob", ["", "S1", "S20 S5 T1", ""]]);
    expect(g.ann.errors()).toEqual([]);
  });

  it("not for a turn in a leg that never was", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    tap(g.ann, "D20");
    g.ann.next();
    const at = g.bob.expected();
    g.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" } });
    expect(g.up()).toBe("Ann");
    // Bob was offline, and threw first in the second leg.
    expect(g.bob.queue({ type: "throw", dart: { segment: "S20" } }, at)).toBe("game-moved");
    g.ann.next();
    expect(g.turns()).toEqual(["S20", ""]);
  });

  it("not for the turn of somebody at the other board, nor for one that is further away than a round", () => {
    const g = away();
    const { game } = g.at(0);
    expect(g.bob.queue({ type: "throw", dart: { segment: "S20" } }, g.at(0))).toBe("game-moved");
    expect(g.ann.queue({ type: "throw", dart: { segment: "S20" } }, { game, turn: 4, darts: 0 })).toBe("game-moved");
  });

  it("nor more than a turn can have", () => {
    const g = away();
    const answers = Array.from({ length: 10 }, (_, i) =>
      g.ann.queue({ type: "throw", dart: { segment: "S20" } }, g.at(Math.min(i, 3))),
    );
    expect(answers.filter((x) => x === WAITS)).toHaveLength(8);
    g.bob.next();
    expect(g.turns()).toEqual(["", "S1", "S20 S20 S20"]);
  });
});

interface Entry {
  op: string;
  m: Record<string, unknown> & { expect: { game: string; turn: number; darts: number; after?: string } };
}

/**
 * Two homes that tap their darts and go offline all the time, as the page does it: it keeps what wasn't answered, goes on
 * as if that counted, and sends it again. Each dart lands in a place of its own, so the score tells for which turn it was.
 */
function evening(seed: number, boards: number[]) {
  let a = seed * 15485863;
  const random = () => (a = (a * 48271) % 2147483647) / 2147483647;
  const chance = (p: number) => random() < p;
  const g = twoHomes(x01(boards));
  const homes = [g.ann, g.bob].map((device, i) => ({
    ...{ board: i + 1, device, read: device.inbox.length, isOnline: true },
    queue: [] as Entry[],
  }));
  type Home = (typeof homes)[number];
  /** Of each dart: the turn on the screen where it was tapped. */
  const meant = new Map<string, number>();
  /** Where the page says that it wasn't added, or that somebody took it back. */
  const gone = new Set<string>();
  let [ops, spot, offline] = [0, 0, 0];
  const place = ({ x, y }: { x?: unknown; y?: unknown }) => `${String(x)} ${String(y)}`;
  const inScore = () =>
    new Set(gameState(g.log()).turns.flatMap((t) => t.darts.flatMap((d) => (d.x === undefined ? [] : [place(d)]))));

  /** As useRoom: what the server answered leaves the queue, and with a refused one everything behind it. */
  const reads = (home: Home) => {
    const news = home.device.inbox.slice(home.read);
    home.read = home.device.inbox.length;
    for (const m of news) {
      const done = new Set<string>();
      if (m.type === "ack") done.add(m.op);
      if (m.type === "state") {
        for (const op of m.applied ?? []) done.add(op);
        const cause = m.cause?.command;
        if (cause && "op" in cause && cause.op) done.add(cause.op);
      }
      home.queue = home.queue.filter((e) => !done.has(e.op));
      const refused = m.type === "error" ? home.queue.findIndex((e) => e.op === m.id) : -1;
      if (refused < 0) continue;
      for (const { m: c } of home.queue.slice(refused)) if (c["dart"]) gone.add(place(c["dart"]));
      home.queue = home.queue.slice(0, refused);
    }
  };
  const sends = (home: Home, e: Entry) => home.device.send({ ...e.m, id: e.op, op: e.op });
  const connect = (home: Home) => {
    home.device = g.join("remote", home.board as 1 | 2);
    [home.read, home.isOnline] = [0, true];
    reads(home);
    for (const e of [...home.queue]) sends(home, e);
  };
  /** What is on its screen: the last that it heard, and what it has tapped since. */
  const screen = (home: Home) => {
    const { game } = home.device.state();
    let { turnIndex: turn } = game!.summary;
    let darts = dartsIn(game!.turns.at(-1)!);
    for (const { m } of home.queue) {
      if (m.expect.turn < turn) continue;
      if (m["type"] === "takeout") [turn, darts] = [turn + 1, 0];
      else if (m.expect.turn > turn) [turn, darts] = [m.expect.turn, 1];
      else darts++;
    }
    return { game: game!.id, turn, darts, isUp: boards[turn % boards.length] === home.board };
  };
  const taps = (home: Home, m: Record<string, unknown>) => {
    const { game, turn, darts } = screen(home);
    const after = home.queue.at(-1)?.op;
    const e: Entry = { op: `e${ops++}`, m: { ...m, expect: { game, turn, darts, ...(after && { after }) } } };
    home.queue.push(e);
    if (home.isOnline) sends(home, e);
  };

  const wrong: string[] = [];
  const check = (what: string) => {
    const seen = new Set<string>();
    gameState(g.log()).turns.forEach((t, turn) => {
      for (const d of t.darts as readonly Dart[]) {
        if (d.x === undefined) continue;
        const key = place(d);
        if (meant.get(key) !== turn) wrong.push(`${what}: turn ${turn} has a dart of turn ${meant.get(key)}`);
        if (seen.has(key)) wrong.push(`${what}: a dart counts twice`);
        if (gone.has(key)) wrong.push(`${what}: a dart counts that wasn't added, or was taken back`);
        seen.add(key);
      }
    });
  };

  let held = 0;
  for (let step = 0; step < 200 && wrong.length === 0; step++) {
    const home = homes[random() < 0.5 ? 0 : 1]!;
    const { turn, darts, isUp } = screen(home);
    const what = random();
    if (what < 0.12 && home.isOnline) {
      home.device.leave();
      home.isOnline = false;
      offline++;
    } else if (!home.isOnline && what < 0.35) connect(home);
    // As the page after "slow down": everything that has no answer yet, on the same connection.
    else if (home.isOnline && home.queue.length > 0 && what < 0.3)
      for (let again = 1 + Math.floor(random() * 3); again > 0; again--)
        for (const e of [...home.queue]) sends(home, e);
    else if (isUp && darts < 3 && what < 0.8) {
      const dart = { segment: "S1", x: (spot % 200) - 100, y: Math.floor(spot / 200) };
      spot++;
      meant.set(place(dart), turn);
      taps(home, { type: "throw", dart });
    } else if (isUp && (darts === 3 || what > 0.9)) taps(home, { type: "takeout" });
    // The page has no Undo for something that is still on its way.
    else if (!isUp && home.isOnline && home.queue.length === 0 && darts === 0 && turn > 0 && what > 0.7) {
      const before = inScore();
      home.device.send({ type: "undo", seen: home.device.expected() });
      if (chance(0.5)) home.device.send({ type: "undo", seen: home.device.expected() });
      const now = inScore();
      for (const key of before) if (!now.has(key)) gone.add(key);
    }
    for (const h of homes) if (h.isOnline) reads(h);
    if (homes.some((h) => h.isOnline && h.device.state().held)) held++;
    g.clock.now += Math.floor(random() * 1500);
    for (const h of homes) if (h.isOnline) reads(h);
    check(`step ${step}`);
  }
  // Everybody is back, and both homes press Next until nothing waits any more.
  for (const home of homes) if (!home.isOnline) connect(home);
  for (let i = 0; i < 8; i++) {
    for (const h of homes) reads(h);
    const up = homes.find((h) => h.board === boardOf(g.log().config, gameState(g.log()).currentPlayer))!;
    up.device.next();
  }
  for (const h of homes) reads(h);
  check("at the end");
  const counted = inScore();
  for (const key of meant.keys()) if (!counted.has(key) && !gone.has(key)) wrong.push(`${key} is gone without a word`);
  if (homes.some((h) => h.queue.length > 0)) wrong.push("something never got an answer");
  return { wrong, right: counted.size, refused: gone.size, held, offline };
}

const EVENINGS = Number(process.env.EVENINGS ?? 25);
describe("random evenings with homes that are offline and turns that are taken back", () => {
  it.each([[[1, 2]], [[1, 2, 1]], [[1, 2, 2]]])(
    "every dart counts in the turn it was for, or the phone says that it doesn't: %j",
    { timeout: 60_000 + EVENINGS * 1000 },
    (boards) => {
      let [right, held] = [0, 0];
      for (let seed = 1; seed <= EVENINGS; seed++) {
        const result = evening(seed, boards);
        expect(result.wrong, `evening ${seed}`).toEqual([]);
        right += result.right;
        held += result.held;
      }
      // Otherwise this says nothing.
      expect(right).toBeGreaterThan(20 * EVENINGS);
      expect(held).toBeGreaterThan(0);
    },
  );
});

describe("a dart that comes in just after the turn of the other home", () => {
  /** Ann has thrown her second turn. `darts`: how many. Bob has had one turn, and his camera saw his dart. */
  const start = (darts = 3, boards = [1, 2]) => {
    const g = twoHomes(x01(boards));
    const b = g.camera(2, "b");
    const anns = (n: number) => {
      for (let i = 0; i < n; i++) g.ann.queue({ type: "throw", dart: { segment: "S1" } });
    };
    anns(3);
    g.clock.now += FULL_TURN_MS;
    b.sees(40, 40);
    g.bob.next();
    b.newVisit();
    if (boards[2] === 2) g.bob.next();
    anns(darts);
    return { ...g, b };
  };

  it("counts in the turn that has begun, and so do the ones after it", () => {
    const g = start();
    const then = g.b.expected();
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), g.b.sees(0, 100, then), g.b.sees(0, -100)]).toEqual(["Bob", "changed", "changed"]);
    expect(g.turns()).toEqual(["S1 S1 S1", "S2", "S1 S1 S1", "T3 T20"]);
  });

  it("waits too where one of the last visit was, when that came out and the other home takes its turn back", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    const s1 = { type: "throw", dart: { segment: "S1" } };
    a.sees(0, 0);
    for (let i = 0; i < 2; i++) g.ann.queue(s1);
    g.clock.now += FULL_TURN_MS;
    a.seesOut();
    for (let i = 0; i < 3; i++) g.bob.queue(s1);
    g.clock.now += FULL_TURN_MS;
    g.bob.send({ type: "undo" });
    expect([g.up(), a.sees(0, 0)]).toEqual(["Bob", "waits for its turn"]);
    g.bob.next();
    expect(g.turns().at(-1)).toBe("DB");
  });

  it("counts once when two cameras saw it, and one of them was in time", () => {
    const g = start();
    const c = g.camera(2, "c");
    const then = c.expected();
    expect(g.b.sees(0, 100)).toBe("waits for its turn");
    g.clock.now += FULL_TURN_MS;
    expect(c.sees(0.5, 100, then)).toBe("merged");
    expect(g.turns().at(-1)).toBe("T3");
  });

  it("but not when it was thrown in the middle of that turn, or more than one turn ago", () => {
    const g = start(2);
    const then = g.b.expected();
    g.ann.queue({ type: "throw", dart: { segment: "S1" } });
    g.clock.now += FULL_TURN_MS;
    expect([g.b.sees(0, 100, then), g.turns().at(-1)]).toEqual(["late", ""]);

    const next = start(1);
    const early = next.b.expected();
    next.ann.next();
    expect([next.b.sees(0, 100, early), next.turns().at(-1)]).toEqual(["late", ""]);

    const long = start(3, [1, 2, 2]);
    const ago = long.b.expected();
    long.clock.now += FULL_TURN_MS;
    long.bob.next();
    expect([long.up(), long.b.sees(0, 100, ago), long.turns().at(-1)]).toEqual(["Cas", "late", ""]);
  });

  it("nor after a dart that won the leg: somebody starts the next one", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    const b = g.camera(2, "b");
    for (const segment of ["S1", "S1", "D19"]) g.ann.queue({ type: "throw", dart: { segment } });
    const then = b.expected();
    expect([then.darts, g.ann.next(), g.up()]).toEqual([3, "changed", "Bob"]);
    expect([b.sees(0, 100, then), g.turns().at(-1)]).toEqual(["late", ""]);
  });

  it("nor an old one that is still in the board, one of the board that was up, or one that somebody taps", () => {
    const old = start();
    const then = old.b.expected();
    old.clock.now += FULL_TURN_MS;
    expect([old.b.sees(40, 40, then), old.turns().at(-1)]).toEqual(["late", ""]);

    const g = start();
    const a = g.camera(1, "a");
    const was = a.expected();
    g.clock.now += FULL_TURN_MS;
    expect([a.sees(0, 100, was), g.turns().at(-1)]).toEqual(["late", ""]);
    const tap = { type: "throw", dart: { segment: "S5" }, source: "manual" };
    expect([g.b.queue(tap, was), g.bob.queue(tap, was), g.turns().at(-1)]).toEqual(["game-moved", "game-moved", ""]);
  });
});
