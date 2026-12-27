/** One match from two homes: what people in one home can do to the score, and what not, also when presses cross each other. */
import { fromSnapshot, type ClientMessageInput } from "@knurl/protocol";
import {
  ALL_SEGMENTS,
  boardOf,
  cricketTarget,
  dartsLostBy,
  gameState,
  type Dart,
  type GameLog,
  type Segment,
} from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twoHomes, x01 } from "./cameras/two-homes-setup";

type Home = ReturnType<typeof twoHomes>["ann"];
const T20 = { segment: "T20" } as const;
const tap = (home: Home, ...segments: Segment[]) =>
  segments.map((segment) => home.queue({ type: "throw", dart: { segment } }));
/** What the last thing that this device sent was refused with. */
const refusal = (home: Home, m: object) => {
  const from = home.inbox.length;
  home.send(m);
  const e = home.inbox.slice(from).find((a) => a.type === "error");
  return e?.type === "error" ? e.code : null;
};

describe("people in two homes", () => {
  it("only score for their own board", () => {
    const g = twoHomes(x01([1, 2]));
    const phone = g.join("camera", 2);
    for (const m of [
      { type: "throw", dart: T20 },
      { type: "visit", visit: { total: 60, darts: 3 } },
      { type: "takeout" },
    ])
      expect(refusal(g.bob, m)).toBe("turn-closed");
    // Also on the camera phone there.
    expect(refusal(phone, { type: "throw", dart: T20, source: "manual" })).toBe("turn-closed");
    expect(refusal(phone, { type: "takeout", source: "manual" })).toBe("turn-closed");
    expect(g.turns()).toEqual([""]);
    expect(tap(g.ann, "T20")).toEqual(["changed"]);
    g.ann.next();
    expect(tap(g.ann, "S1")).toEqual(["turn-closed"]);
    expect(refusal(phone, { type: "throw", dart: T20, source: "manual" })).toBeNull();
    expect(g.turns()).toEqual(["T20", "T20"]);
  });

  it("do nothing at all without a board", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S20");
    const guest = g.join("remote");
    const { id, config } = guest.state().game!;
    for (const m of [
      { type: "throw", dart: T20 },
      { type: "takeout" },
      { type: "undo" },
      { type: "correct", turn: 0, index: 0, dart: T20 },
      { type: "remove", turn: 0, index: 0 },
      { type: "game.abandon", follows: id },
      { type: "game.start", config, follows: id },
    ])
      expect(refusal(guest, m), m.type).toBe("forbidden");
    expect(g.turns()).toEqual(["S20"]);
  });

  it("take back their own turn as long as the other home has no dart in the score", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S20", "S5");
    // Bob has done nothing yet.
    expect(refusal(g.bob, { type: "undo" })).toBe("nothing-to-undo");
    g.ann.next();
    expect(refusal(g.bob, { type: "undo" })).toBe("nothing-to-undo");
    expect(refusal(g.ann, { type: "undo", seen: g.ann.expected() })).toBeNull();
    expect([g.up(), g.turns()]).toEqual(["Ann", ["S20 S5"]]);
    g.ann.next();
    const seen = g.ann.expected();
    tap(g.bob, "T20");
    // It crossed Bob's dart, and after that it isn't hers to take back.
    expect(refusal(g.ann, { type: "undo", seen })).toBe("game-moved");
    expect(refusal(g.ann, { type: "undo", seen: g.ann.expected() })).toBe("nothing-to-undo");
    expect(refusal(g.ann, { type: "undo" })).toBe("nothing-to-undo");
    expect(refusal(g.bob, { type: "undo" })).toBeNull();
    expect(g.turns()).toEqual(["S20 S5", ""]);
  });

  it("an undo that crosses the one of the other home doesn't take their own turn back", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S20");
    g.ann.next();
    tap(g.bob, "S1");
    // On her screen his dart is still there.
    const seen = g.ann.expected();
    expect(refusal(g.bob, { type: "undo" })).toBeNull();
    expect(refusal(g.ann, { type: "undo", seen })).toBe("game-moved");
    expect(g.up()).toBe("Bob");
    expect(refusal(g.ann, { type: "undo", seen: g.ann.expected() })).toBeNull();
    expect(g.up()).toBe("Ann");
  });

  it("after a leg only the home that won it takes the win back", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    tap(g.ann, "D20");
    expect(refusal(g.bob, { type: "undo" })).toBe("nothing-to-undo");
    expect(g.bob.next()).toBe("changed");
    expect(g.up()).toBe("Bob");
    expect(refusal(g.bob, { type: "undo" })).toBe("nothing-to-undo");
    expect(refusal(g.ann, { type: "undo" })).toBeNull();
    expect(gameState(g.log()).legWinner).toBe(0);
  });

  it("fix their own darts, also while the other home throws, and never theirs", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S20", "S5");
    g.ann.next();
    tap(g.bob, "S1");
    for (const type of ["correct", "remove"]) {
      expect(refusal(g.bob, { type, turn: 0, index: 1, dart: T20 }), type).toBe("no-such-dart");
      expect(refusal(g.ann, { type, turn: 1, index: 0, dart: T20 }), type).toBe("no-such-dart");
    }
    expect(refusal(g.ann, { type: "correct", turn: 0, index: 1, dart: T20 })).toBeNull();
    expect(g.turns()).toEqual(["S20 T20", "S1"]);
  });

  it("only take darts of the other home away after a question about exactly those", () => {
    const start = () => {
      const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
      tap(g.ann, "D20");
      g.ann.next();
      tap(g.bob, "S1", "S5");
      return g;
    };
    const fix = (more: object) => ({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" }, ...more });
    const g = start();
    // Nobody was asked, or about fewer: Bob has thrown since.
    for (const more of [{}, { takesNone: true }, { takes: 1 }, { takes: 3 }])
      expect(refusal(g.ann, fix(more)), JSON.stringify(more)).toBe("no-such-dart");
    expect(refusal(g.ann, { ...fix({}), type: "remove" })).toBe("no-such-dart");
    expect(g.turns()).toEqual(["D20", "S1 S5"]);
    expect(refusal(g.ann, fix({ takes: 2 }))).toBeNull();
    expect([g.up(), g.turns()]).toEqual(["Ann", ["S20"]]);
    const other = start();
    expect(refusal(other.ann, { type: "remove", turn: 0, index: 0, takes: 2 })).toBeNull();
    expect(other.turns()).toEqual(["MISS"]);
  });

  it("start one rematch when both press it, and end only the game on their screen", () => {
    const g = twoHomes(x01([1, 2]));
    const { id, config } = g.ann.state().game!;
    const rematch = { type: "game.start", config, follows: id };
    expect(refusal(g.ann, { type: "game.start", config })).toBe("game-moved");
    expect(refusal(g.ann, { type: "game.abandon" })).toBe("game-moved");
    expect(refusal(g.ann, rematch)).toBeNull();
    const next = g.ann.state().game!.id;
    expect(refusal(g.bob, rematch)).toBe("game-moved");
    expect(refusal(g.bob, { type: "game.abandon", follows: id })).toBe("game-moved");
    expect(g.bob.state().game!.id).toBe(next);
    expect(refusal(g.bob, { type: "game.abandon", follows: next })).toBeNull();
    expect(refusal(g.ann, { type: "game.start", config, follows: next })).toBe("game-moved");
    expect(refusal(g.ann, { type: "game.start", config, follows: null })).toBeNull();
  });

  it("start the next leg from both homes, once", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 3 });
    tap(g.ann, "D20");
    const then = g.bob.expected();
    expect(refusal(g.bob, { type: "takeout" })).toBe("game-moved");
    expect(g.ann.next()).toBe("changed");
    // Bob throws first in the second leg. His own press crossed hers, and may not end his turn.
    expect(g.bob.queue({ type: "takeout" }, then)).toBe("game-moved");
    expect([g.up(), g.turns()]).toEqual(["Bob", ["D20", ""]]);
  });

  it("with two people at one board everything goes between those two", () => {
    const g = twoHomes(x01([1, 1, 2]));
    tap(g.ann, "S20");
    g.ann.next();
    tap(g.ann, "S5");
    expect(refusal(g.ann, { type: "correct", turn: 0, index: 0, dart: T20 })).toBeNull();
    g.ann.next();
    expect(g.up()).toBe("Cas");
    expect(tap(g.ann, "S1")).toEqual(["turn-closed"]);
    expect(refusal(g.ann, { type: "undo" })).toBeNull();
    expect([g.up(), g.turns()]).toEqual(["Bob", ["T20", "S5"]]);
  });
});

/** Both homes press everything, and what they press can arrive later than what the other one does. */
function evening(seed: number, kind: "x01" | "cricket", boards: number[]) {
  let a = seed * 104729;
  const random = () => (a = (a * 48271) % 2147483647) / 2147483647;
  const chance = (p: number) => random() < p;
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
  const config: Extract<ClientMessageInput, { type: "game.start" }>["config"] =
    kind === "x01"
      ? { ...x01(boards, pick([41, 101, 301])), legs: 3 }
      : { kind, players: ["Ann", "Bob", "Cas"].slice(0, boards.length), boards, legs: 3 };
  const g = twoHomes(config);
  const homes = [
    { board: 1, d: g.ann },
    { board: 2, d: g.bob },
  ];
  const likely: Segment[] = ["S20", "T20", "S5", "S1", "D20", "T19", "T18", "T17", "T16", "T15", "DB", "SB"];
  const dart = (): Dart => ({ segment: chance(0.8) ? pick(likely) : pick(ALL_SEGMENTS) });
  let late: { board: number; asked: number; what: string; send: () => void }[] = [];
  const count = { done: 0, taken: 0 };
  const wrong: string[] = [];

  /** The darts of one home, turn by turn, without the misses that a Next filled in. */
  const dartsOf = (log: GameLog, board: number) =>
    gameState(log).turns.map((t) =>
      boardOf(log.config, t.player) === board ? t.darts.flatMap((d) => (d.auto ? [] : [d.segment])).join(" ") : null,
    );
  const run = ({ board, asked, what, send }: (typeof late)[number]) => {
    const before = g.log();
    send();
    const after = g.log();
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    count.done++;
    if (what === "start") return;
    const other = 3 - board;
    const [was, is] = [dartsOf(before, other), dartsOf(after, other)];
    const lost = was.join(" ").split(" ").filter(Boolean).length - is.join(" ").split(" ").filter(Boolean).length;
    const kept = is.every((t, i) => t === null || (was[i] ?? "") === t || (was[i] ?? "").startsWith(t));
    if (!kept) wrong.push(`${what}: changed a dart of the other home`);
    if (lost > 0) {
      count.taken++;
      // Those of the own home that go as well were in the question too.
      if (asked < lost) wrong.push(`${what}: took ${lost} darts of the other home, and asked about ${asked}`);
    }
  };

  for (let step = 0; step < 220; step++) {
    const { board, d } = pick(homes);
    const { game } = d.state();
    const what = random();
    const s = game && gameState(g.log());
    let m: object;
    let asked = 0;
    let name: string;
    if (!game || game.summary.finished || what > 0.995) {
      const { boards: _, ...rest } = config;
      [name, m] = ["start", { type: "game.start", config: { ...rest, boards }, follows: game?.id ?? null }];
    } else if (what < 0.5) {
      // In Cricket nobody would ever win by chance.
      const needs = s?.kind === "cricket" && chance(0.8) && cricketTarget(s, s.currentPlayer, "standard");
      [name, m] = ["throw", { type: "throw", dart: needs ? { segment: needs } : dart() }];
    } else if (what < 0.66) [name, m] = ["next", { type: "takeout", ...(chance(0.8) && { expect: d.expected() }) }];
    else if (what < 0.8) [name, m] = ["undo", { type: "undo", ...(chance(0.8) && { seen: d.expected() }) }];
    else {
      const first = Math.max(0, game.firstTurn - 1);
      // Often the turn that won the last leg: that is where darts of the other home can go.
      const turn = chance(0.4) ? first : first + Math.floor(random() * (game.summary.turnIndex - first + 1));
      const darts = s!.turns[turn]?.darts ?? [];
      if (darts.length === 0) continue;
      const index = Math.floor(random() * darts.length);
      const to = chance(0.25) ? null : dart();
      let takes = 0;
      try {
        takes = dartsLostBy(fromSnapshot(game), turn, index, to).darts;
      } catch {
        // The server says so itself.
      }
      const says = takes === 0 ? { takesNone: true } : chance(0.7) ? { takes } : {};
      asked = "takes" in says ? takes : 0;
      name = to ? "correct" : "no dart";
      m = { type: to ? "correct" : "remove", turn, index, ...(to && { dart: to }), ...says };
      if (chance(0.8)) m = { ...m, was: { game: game.id, darts: darts.map((x) => x.segment) } };
    }
    const press = { board, asked, what: name, send: () => d.send(m) };
    if (chance(0.3)) late.push(press);
    else run(press);
    if (chance(0.4)) {
      for (const l of late) run(l);
      late = [];
    }
    const before = JSON.stringify([1, 2].map((b) => dartsOf(g.log(), b).join(" ").trim()));
    g.clock.now += Math.floor(random() * 3000);
    if (JSON.stringify([1, 2].map((b) => dartsOf(g.log(), b).join(" ").trim())) !== before)
      wrong.push("a dart changed by itself");
  }
  return { wrong, ...count };
}

describe("random evenings in which both homes press everything", () => {
  // A turn goes over by itself.
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const evenings = Number(process.env.EVENINGS ?? 25);
  it("nobody changes a dart of the other home unasked", { timeout: 60_000 + evenings * 1000 }, () => {
    const matches = [
      ["x01", [1, 2]],
      ["cricket", [1, 2]],
      ["x01", [1, 2, 1]],
      ["cricket", [2, 1, 1]],
    ] as const;
    let [done, taken] = [0, 0];
    for (const [kind, boards] of matches)
      for (let seed = 1; seed <= evenings; seed++) {
        const result = evening(seed, kind, [...boards]);
        expect(result.wrong, `${kind} ${boards.join()}, evening ${seed}`).toEqual([]);
        done += result.done;
        taken += result.taken;
      }
    // Otherwise this says nothing.
    expect(done).toBeGreaterThan(4000);
    expect(taken).toBeGreaterThan(0);
  });
});
