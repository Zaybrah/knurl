/**
 * One match from two homes: the cameras at a board only count for who throws there. Every dart here lands in a place of its
 * own, so that the score tells which one it is, who threw it and when. For more evenings (150 take over a minute):
 *
 *   EVENINGS=150 pnpm --filter @knurl/server exec vitest run two-homes --testTimeout=300000
 */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { boardOf, dartsIn, gameState, segmentAt, type Dart } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";

type State = Extract<ServerMessage, { type: "state" }>;
type Config = Extract<ClientMessageInput, { type: "game.start" }>["config"];
const KEYS = ["", "key-of-board-one-1", "key-of-board-two-2"] as const;
const BOARDS = [
  { board: 1, name: "Ann's board" },
  { board: 2, name: "Bob's board" },
];
const x01 = (boards: number[], startScore = 9999): Config => ({
  ...{ kind: "x01", players: ["Ann", "Bob", "Cas", "Dan"].slice(0, boards.length), startScore, boards },
});

function setup(config: Config, options: ConstructorParameters<typeof Hub>[1] = {}) {
  const clock = { now: 1_000_000 };
  const store = new Store(":memory:");
  const matches = {
    boards: () => BOARDS,
    boardOf: (_room: string, key: string) => (key === KEYS[1] ? 1 : key === KEYS[2] ? 2 : undefined),
  };
  const hub = new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9, matches, ...options });
  const room = hub.createRoom();
  let ops = 0;
  const join = (role: "remote" | "camera" | "scoreboard", board?: 1 | 2) => {
    const inbox: ServerMessage[] = [];
    const s = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
    const send = (m: object) => s.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room, role, ...(board && { key: KEYS[board] }) });
    const state = () => inbox.filter((m): m is State => m.type === "state").at(-1)!;
    const expected = () => {
      const { id, summary, turns } = state().game!;
      return { game: id, turn: summary.turnIndex, darts: dartsIn(turns.at(-1)!) };
    };
    /** As the web app sends it. Returns the answer. */
    const queue = (m: object, expect = expected()) => {
      const op = `op${ops++}`;
      const from = inbox.length;
      send({ ...m, id: op, op, expect });
      const answer = inbox.slice(from).find((a) => a.type === "ack" || a.type === "error");
      return answer?.type === "ack" ? (answer.result ?? "waits") : answer?.type === "error" ? answer.code : "changed";
    };
    const errors = () => inbox.filter((m) => m.type === "error");
    return { inbox, send, state, expected, queue, errors, next: () => queue({ type: "takeout" }) };
  };
  const [ann, bob] = [join("remote", 1), join("remote", 2)];
  ann.send({ type: "game.start", config });
  const camera = (board: 1 | 2 | undefined, id: string) => {
    const c = join("camera", board);
    c.send({ type: "camera.status", status: "watching", view: id });
    let [visit, dart] = [1, 0];
    const view = () => ({ id, visit, seq: c.state().seq });
    return {
      ...c,
      watches: (more: object = {}) => c.send({ type: "camera.status", status: "watching", view: id, ...more }),
      /** `at`: the game when it saw that, when that isn't now. */
      sees: (x: number, y: number, at = c.expected()) =>
        c.queue(
          {
            ...{ type: "throw", source: "m", dart: { segment: segmentAt(x, y), x, y } },
            view: { ...view(), dart: ++dart },
          },
          at,
        ),
      seesOut: (at = c.expected()) => {
        const answer = c.queue({ type: "takeout", view: view() }, at);
        [visit, dart] = [visit + 1, 0];
        return answer;
      },
      /** Its next dart is of a new visit: what is in the board is old. */
      newVisit: () => void ([visit, dart] = [visit + 1, 0]),
      /** Only the old darts come out, of the visit before. */
      seesOldOut: () => c.queue({ type: "takeout", view: { ...view(), visit: visit - 1 } }),
    };
  };
  const log = () => store.currentGame(room)!.log;
  return {
    ...{ clock, hub, room, ann, bob, join, camera, log },
    turns: () =>
      log().turns.map((t) => (Array.isArray(t) ? t.flatMap((d) => (d.auto ? [] : [d.segment])).join(" ") : "total")),
    up: () => log().config.players[gameState(log()).currentPlayer],
  };
}

describe("the cameras at two boards", () => {
  it("count for who throws there, and nothing in the turn of the other home", () => {
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 2]));
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    b.sees(0, 100);
    a.sees(0, -100);
    b.watches();
    // With both at the same board this would be the takeout of a camera that is alone with its opinion.
    expect(a.seesOut()).toBe("changed");
    expect(g.up()).toBe("Bob");
  });

  it("two cameras at the same board still count one dart once", () => {
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 2]));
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
    const g = setup({ ...x01([1, 2], 40), legs: 2 });
    const [a, b] = [g.camera(1, "a"), g.camera(2, "b")];
    a.sees(0, -166);
    expect(g.turns()).toEqual(["D20"]);
    a.seesOut();
    expect(g.up()).toBe("Bob");
    b.sees(0, 100);
    // It was a single: Ann goes on, and Bob's dart is still in his board.
    g.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" } });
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
    const g = setup(x01([1, 2]));
    const [a, a2] = [g.camera(1, "a"), g.camera(1, "a2")];
    a.sees(0, -103);
    a2.sees(0, -103);
    expect(a.seesOut()).toBe("waits");
    g.clock.now += 1500;
    expect(a.sees(0, 100)).toBe("changed");
    expect([g.up(), g.turns()]).toEqual(["Ann", ["T20 T3"]]);
  });

  it("a camera at the other board is no reason to doubt what an offline one saw", () => {
    const g = setup(x01([1, 2]));
    g.camera(2, "b");
    const a = g.camera(1, "a");
    const dart = { type: "throw", source: "m", dart: { segment: "T20", x: 0, y: -103 } };
    // Behind something that the server never got.
    const expected = { ...a.expected(), after: "gone" };
    expect(a.queue({ ...dart, view: { id: "a", visit: 1, dart: 1, seq: 1 } }, expected)).toBe("changed");
  });

  it("sees a dart again that never left, also when the other home has thrown since", () => {
    const g = setup(x01([1, 2]));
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
    const g = setup(x01([1, 1, 2, 2]));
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
    const g = setup({ ...x01([1, 2], 40), legs: 2 });
    const b = g.camera(2, "b");
    for (const segment of ["S1", "S1", "D19"]) g.ann.queue({ type: "throw", dart: { segment } });
    g.ann.next();
    b.sees(0, 100);
    g.bob.next();
    if (isOut) b.seesOut();
    g.ann.queue({ type: "throw", dart: { segment: "S5" } });
    // Her first turn is complete without that win, and Bob's and her own later one are gone.
    g.ann.send({ type: "correct", turn: 0, index: 2, dart: { segment: "S19" } });
    expect(g.turns()).toEqual(["S1 S1 S19"]);
    g.ann.next();
    expect(g.up()).toBe("Bob");
    // Another camera sees that dart for the first time. Is it still the old one?
    const b2 = g.camera(2, "b2");
    expect(b2.sees(0, 100)).toBe(isOut ? "changed" : "late");
  });

  it("a whole visit in the other home's turn leaves no doubt where only one person throws", () => {
    const seesVisit = (boards: number[], isLate: boolean) => {
      const g = setup(x01(boards));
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
    const g = setup(x01([1, 2]));
    const [b, b2] = [g.camera(2, "b"), g.camera(2, "b2")];
    g.ann.queue({ type: "throw", dart: { segment: "T20", x: 0, y: -103 } });
    g.ann.next();
    for (const c of [b, b2]) c.sees(50, 50);
    // Back to Ann's turn, and on again.
    for (let i = 0; i < 2; i++) g.ann.send({ type: "undo" });
    expect(g.up()).toBe("Ann");
    g.ann.next();
    b.seesOut();
    expect(b.sees(0, -103)).toBe("changed");
    expect(g.turns()).toEqual(["T20", "T20"]);
  });

  it("remembers a fourth dart until the next one there, whatever the other home does", () => {
    const g = setup(x01([1, 2]));
    const [a, a2] = [g.camera(1, "a"), g.camera(1, "a2")];
    for (const at of [-120, -60, 0]) {
      for (const c of [a, a2]) c.watches();
      for (const c of [a, a2]) c.sees(at, 60);
      g.clock.now += 3000;
    }
    a.sees(60, 60);
    expect(g.ann.state().fourthDart).toBe(0);
    g.ann.next();
    g.bob.next();
    expect(g.ann.state().fourthDart).toBe(0);
    a.newVisit();
    a.sees(0, -103);
    expect(g.ann.state().fourthDart).toBeUndefined();
  });

  it("the other home hears who threw, and nothing about the camera", () => {
    const g = setup(x01([1, 2]));
    const a = g.camera(1, "a");
    a.watches({ pictures: true });
    a.sees(0, -103);
    expect(g.ann.state().cause!.by).toMatchObject({ role: "camera", board: 1, camera: { pictures: true } });
    const { by } = g.bob.state().cause!;
    expect(by).toEqual({ clientId: by.clientId, role: "camera", board: 1 });
  });

  it("each home has room for its own devices", () => {
    const g = setup(x01([1, 2]));
    for (let i = 0; i < 15; i++) g.join("scoreboard", 1);
    expect(g.join("scoreboard", 2).state().game).not.toBeNull();
    const oneMore = () => g.join("scoreboard", 1);
    expect(oneMore().errors()).toMatchObject([{ message: "This room is full" }]);
  });

  it("no board uses up the messages of the other", () => {
    const g = setup(x01([1, 2]), { roomBurst: 5, roomCommandsPerSecond: 1 });
    for (let i = 0; i < 9; i++) g.bob.send({ type: "undo" });
    expect(g.bob.errors().at(-1)).toMatchObject({ code: "rate-limited" });
    expect(g.ann.queue({ type: "throw", dart: { segment: "T20" } })).toBe("changed");
  });

  it("starts no game that doesn't say who throws where", () => {
    const g = setup(x01([1, 2]));
    const { boards: _, ...without } = x01([1, 2]);
    g.bob.send({ type: "game.start", config: without });
    expect(g.bob.errors()).toMatchObject([{ code: "invalid-config", message: "Reload this page to start a game" }]);
    expect(g.log().config.boards).toEqual([1, 2]);
  });
});

interface Thrown {
  player: number;
  /** The turn it is for, or -1 when it was thrown while another player was up. */
  turn: number;
  board: 1 | 2;
}

/** Random evenings: with slow phones, darts that stay in the board, and people who throw while the other home is up. */
function evening(seed: number, boards: number[], camerasAt: [number, number]) {
  let a = seed * 7919;
  const random = () => (a = (a * 48271) % 2147483647) / 2147483647;
  const chance = (p: number) => random() < p;
  const g = setup(x01(boards));
  type Camera = ReturnType<typeof g.camera> & { inIt: number; isOld: boolean };
  const homes = ([1, 2] as const).map((board, i) => ({
    board,
    remote: [g.ann, g.bob][i]!,
    cameras: Array.from({ length: camerasAt[i]! }, (_, n): Camera =>
      Object.assign(g.camera(board, `${board}-${n}`), { inIt: 0, isOld: false }),
    ),
    darts: 0,
  }));
  const thrown = new Map<string, Thrown>();
  const place = ({ x, y }: { x: number; y: number }) => `${x} ${y}`;
  /** Never within 25 mm of the ones before it. */
  const spots = Array.from({ length: 60 }, (_, i) => (i * 7) % 60).map((i) => ({
    x: (i % 10) * 26 - 117,
    y: Math.floor(i / 10) * 26 - 65,
  }));
  let n = 0;
  /** Darts of who was up that didn't count: the turn had ended, or nobody knew any more whose they were. */
  let refused = 0;
  const throwAt = (home: (typeof homes)[number], player: number, turn: number) => {
    const spot = spots[n % spots.length]!;
    const at = { x: spot.x + Math.floor(n / spots.length) / 10, y: spot.y };
    n++;
    home.darts++;
    thrown.set(place(at), { player, turn, board: home.board });
    for (const c of home.cameras) {
      if (!chance(0.96)) continue;
      c.inIt++;
      c.isOld = false;
      if (c.sees(at.x, at.y) === "late" && turn >= 0) refused++;
      if (home.cameras.length > 1) g.clock.now += 100;
    }
  };
  const takesOut = (home: (typeof homes)[number]) => {
    home.darts = 0;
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
  for (let step = 0; step < 260; step++) {
    const s = gameState(g.log());
    if (s.turnIndex > 150) break;
    const board = boardOf(s.log.config, s.currentPlayer);
    const [up, other] = board === 1 ? [homes[0]!, homes[1]!] : [homes[1]!, homes[0]!];
    if (s.turnIndex !== last) {
      last = s.turnIndex;
      // What is in this board now is old, for the cameras that know it.
      for (const c of up.cameras) if (c.inIt > 0 && !c.isOld) [c.isOld] = [true, c.newVisit()];
    }
    if (chance(0.06))
      throwAt(
        other,
        boards.findIndex((b) => b !== board),
        -1,
      );
    if (chance(0.25) && other.darts > 0) takesOut(other);
    const isFull = s.turnClosed || up.darts >= 3;
    if (!isFull && chance(0.8)) {
      if (chance(0.7)) takesOldOut(up);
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
  gameState(g.log()).turns.forEach((t, turn) => {
    for (const d of t.darts as readonly Dart[]) {
      if (d.x === undefined || d.y === undefined) continue;
      const key = place({ x: d.x, y: d.y });
      const real = thrown.get(key);
      if (!real) wrong.push(`${key} was never thrown`);
      else if (real.board !== boards[t.player]) wrong.push(`turn ${turn}: a dart of the other board`);
      else if (real.turn !== turn) wrong.push(`turn ${turn}: a dart of turn ${real.turn}`);
      else if (counted.has(key)) wrong.push(`turn ${turn}: the same dart twice`);
      else right++;
      counted.add(key);
    }
  });
  return { wrong, right, refused, turns: gameState(g.log()).turnIndex };
}

describe("random evenings from two homes", { timeout: 60_000 }, () => {
  it.each([
    ["one camera at each board", [1, 2], [1, 1]],
    ["two cameras at each board", [1, 2], [2, 2]],
    ["a camera in one home only", [1, 2], [0, 2]],
    ["two people at one board", [1, 2, 1], [1, 1]],
    ["two people after each other at one board", [1, 1, 2], [2, 1]],
  ] as const)("no dart counts for somebody else, for another turn or twice: %s", (_name, boards, cameras) => {
    let [right, turns, refused] = [0, 0, 0];
    for (let seed = 1; seed <= Number(process.env.EVENINGS ?? 8); seed++) {
      const result = evening(seed, [...boards], [...cameras]);
      expect(result.wrong, `evening ${seed}`).toEqual([]);
      right += result.right;
      turns += result.turns;
      refused += result.refused;
    }
    // No turn ended too early either.
    expect(refused).toBe(0);
    // Otherwise this says nothing.
    expect(right / turns).toBeGreaterThan(0.5);
  });
});
