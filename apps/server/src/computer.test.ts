/** The computer as an opponent: the server throws for it, and nothing else ever counts in its turn. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import {
  computerStep,
  dartsIn,
  gameState,
  generatorFor,
  isComputer,
  maxTurnsPerLeg,
  segmentAt,
  segmentCenter,
  type GameLog,
  type Segment,
} from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPUTER_MS, Hub, type HubOptions } from "./hub";
import { Store } from "./store";

type State = Extract<ServerMessage, { type: "state" }>;
type Config = Extract<ClientMessageInput, { type: "game.start" }>["config"];

/** For the long random tests: they take 1 to 2 seconds, and more on a computer that is busy. */
const BUSY = { timeout: 20_000 };

const { first, between, last, dartsOut } = COMPUTER_MS;
const ITS_TURN = first + 2 * between + last;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Ann against the computer. */
const game = (more: object = {}): Config => ({
  ...{ kind: "x01", players: ["Ann", "Computer 40"], startScore: 501, computer: { player: 1, average: 40 } },
  ...more,
});

/** `name`: the same one gives the same darts of the computer in every run. */
function setup(config: Config | null = game(), options: HubOptions = {}, name = "g") {
  const store = new Store(":memory:");
  let [clients, games] = [0, 0];
  const ids = { client: () => `c${clients++}`, game: () => `${name}${games++}` };
  const newHub = () => new Hub(store, { burst: 1e9, roomBurst: 1e9, ids, ...options });
  const room = newHub().createRoom();
  const server = { hub: newHub() };
  let ops = 0;
  const rejoins: (() => void)[] = [];
  const join = (role: "remote" | "scoreboard" | "camera", at = server) => {
    const inbox: ServerMessage[] = [];
    const open = () => {
      const s = at.hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
      s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role }));
      return s;
    };
    let session = open();
    // Closing it after the new server is there: the old one has no part in the game any more.
    rejoins.push(() => {
      session.close();
      session = open();
    });
    const state = () => inbox.filter((m): m is State => m.type === "state").at(-1)!;
    const send = (m: ClientMessageInput) => session.message(JSON.stringify(m));
    /** As the web app sends it. Returns the answer. */
    const queue = (m: { type: "throw" | "visit" | "takeout"; [more: string]: unknown }, expected = expectNow()) => {
      const op = `op${ops++}`;
      const from = inbox.length;
      send({ ...m, id: op, op, expect: expected } as ClientMessageInput);
      const answer = inbox.slice(from).find((a) => a.type === "ack" || a.type === "error");
      return answer?.type === "ack"
        ? (answer.result ?? "acked")
        : answer?.type === "error"
          ? `${answer.code}: ${answer.message}`
          : "changed";
    };
    const expectNow = () => {
      const { id, summary, turns } = state().game!;
      return { game: id, turn: summary.turnIndex, darts: dartsIn(turns.at(-1)!) };
    };
    return { inbox, state, send, queue, expectNow, leave: () => session.close(), rejoin: () => (session = open()) };
  };
  const phone = join("remote");
  if (config) phone.send({ type: "game.start", config });
  const log = () => store.getGame(phone.state().game!.id)!.log;
  return {
    store,
    server,
    room,
    join,
    phone,
    log,
    tap: (...segments: Segment[]) => segments.map((segment) => phone.queue({ type: "throw", dart: { segment } })),
    next: () => phone.queue({ type: "takeout" }),
    /** Each turn's darts, without the misses that Next filled in. */
    turns: () =>
      gameState(log()).turns.map((t) => t.darts.flatMap((d) => (d.auto ? [] : [d.segment as string])).join(" ")),
    player: () => phone.state().game!.summary.currentPlayer,
    /** Only what is in the database is left, and everyone reconnects. */
    restart: () => {
      server.hub = newHub();
      for (const rejoin of rejoins) rejoin();
    },
    newHub,
    camera: (id: string) => {
      const c = join("camera");
      let visit = 0;
      let dart = 0;
      const view = () => ({ id, visit, seq: c.state().seq });
      const watching = (more: object = {}) => c.send({ type: "camera.status", status: "watching", view: id, ...more });
      watching();
      /** What it saw while it was offline, and how far that brings the game as the phone knows it. */
      let saved: (() => string)[] | null = null;
      let ahead = { turns: 0, darts: 0 };
      const expectNow = () => {
        const now = c.expectNow();
        const darts = Math.min(3, ahead.turns ? ahead.darts : now.darts + ahead.darts);
        return { ...now, turn: now.turn + ahead.turns, darts };
      };
      const report = (m: Parameters<typeof c.queue>[0], expected: ReturnType<typeof expectNow>) => {
        if (!saved) return c.queue(m, expected);
        saved.push(() => c.queue(m, expected));
        ahead = m.type === "takeout" ? { turns: ahead.turns + 1, darts: 0 } : { ...ahead, darts: ahead.darts + 1 };
        return "saved";
      };
      return {
        ...c,
        watching: (more: object = {}) => void (saved ?? watching(more)),
        sees: (x: number, y: number, expected = expectNow()) =>
          report(
            {
              ...{ type: "throw", source: "knurl-onnx", dart: { segment: segmentAt(x, y), x, y, confidence: 0.9 } },
              view: { ...view(), dart: ++dart },
            },
            expected,
          ),
        seesOut: (expected = expectNow()) => {
          const answer = report({ type: "takeout", view: view() }, expected);
          visit++;
          dart = 0;
          return answer;
        },
        goOffline: () => {
          c.leave();
          saved = [];
        },
        /** Returns the answers to what it had saved. */
        comeBack: () => {
          c.rejoin();
          const waiting = saved ?? [];
          saved = null;
          ahead = { turns: 0, darts: 0 };
          watching();
          return waiting.map((send) => send());
        },
        /** Darts out, pressed on this phone. */
        pressOut: () => c.queue({ type: "takeout", source: "manual" }),
      };
    },
  };
}

const T20 = [0, -102] as const;
const S20 = [0, -130] as const;
const S5 = [-45, -125] as const;

/** Every dart of the computer in this game is the one that it throws at that moment, and nobody else's. */
function expectOwnDarts(id: string, { config, turns }: GameLog) {
  gameState({ config, turns }).turns.forEach((t, i) => {
    if (!isComputer(config, t.player)) return;
    t.darts.forEach((d, k) => {
      const before = gameState({ config, turns: [...turns.slice(0, i), (turns[i] as object[]).slice(0, k) as never] });
      const step = computerStep(before, id);
      expect(step, `turn ${i}, dart ${k}`).toMatchObject({ segment: d.segment });
    });
  });
}

describe("the computer's turn", () => {
  it("is played by the server at a pace that people can follow, and then the next player is up", () => {
    const g = setup();
    g.tap("T20", "S20", "S5");
    vi.advanceTimersByTime(60_000);
    // Ann's darts are still hers to change until somebody ends her turn.
    expect(g.player()).toBe(0);
    g.next();
    const thrown = () => dartsIn(g.phone.state().game!.turns.at(-1)!);
    const seen: [number, number][] = [];
    for (let ms = 0; ms <= ITS_TURN; ms += 100) {
      if (seen.at(-1)?.[1] !== thrown()) seen.push([ms, thrown()]);
      vi.advanceTimersByTime(100);
    }
    expect(seen).toEqual([
      [0, 0],
      [first, 1],
      [first + between, 2],
      [first + 2 * between, 3],
      [ITS_TURN, 0],
    ]);
    expect(g.player()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toHaveLength(3);
    expectOwnDarts(g.phone.state().game!.id, g.log());
  });

  it("ends at once after a bust", () => {
    // From 2 left it sooner or later hits something else.
    const g = setup(game({ startScore: 2, computer: { player: 1, average: 20 } }));
    for (let i = 0; i < 40; i++) {
      g.next();
      vi.advanceTimersByTime(ITS_TURN);
      const turn = gameState(g.log()).turns.at(-2)!;
      if (gameState(g.log()).finished || !turn.bust || turn.darts.length === 3) continue;
      expect(g.player()).toBe(0);
      return;
    }
    throw new Error("it never bust early");
  });

  it("begins by itself when it throws first, and in a rematch", () => {
    const g = setup(game({ players: ["Computer 40", "Ann"], computer: { player: 0, average: 40 } }));
    vi.advanceTimersByTime(first);
    expect(g.turns()[0]).not.toBe("");
    g.phone.send({
      type: "game.start",
      config: game({ players: ["Computer 60", "Bob"], computer: { player: 0, average: 60 } }),
    });
    expect(g.turns()).toEqual([""]);
    vi.advanceTimersByTime(first - 1);
    expect(g.turns()).toEqual([""]);
    vi.advanceTimersByTime(1);
    expect(g.turns()[0]).not.toBe("");
  });

  it("has no more than one timer, whoever joins, leaves or says something", () => {
    const g = setup();
    g.next();
    for (let i = 0; i < 20; i++) {
      const c = g.join("scoreboard");
      vi.advanceTimersByTime(first / 20);
      c.leave();
    }
    expect(dartsIn(g.phone.state().game!.turns.at(-1)!)).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("doesn't happen in a game without a computer, whatever the names are", () => {
    const g = setup(game({ computer: undefined }));
    g.next();
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toEqual(["", ""]);
  });

  it("stops with the game", () => {
    const g = setup();
    g.next();
    vi.advanceTimersByTime(first);
    const { id } = g.phone.state().game!;
    g.phone.send({ type: "game.abandon" });
    vi.advanceTimersByTime(60_000);
    expect(g.phone.state().game).toBeNull();
    expect(dartsIn(g.store.getGame(id)!.log.turns.at(-1)!)).toBe(1);
    expect(g.store.getGame(id)!.status).toBe("abandoned");
  });
});

describe("in the computer's turn", () => {
  it("nobody can throw for it, enter a total or end its turn", () => {
    const g = setup();
    g.next();
    const refused = "turn-closed: The computer is throwing";
    for (const wait of [0, first, between, between]) {
      vi.advanceTimersByTime(wait);
      const before = g.turns();
      expect(g.tap("T20")).toEqual([refused]);
      expect(g.phone.queue({ type: "visit", visit: { total: 60, darts: 3 } })).toBe(refused);
      expect(g.next()).toBe(refused);
      expect(g.turns()).toEqual(before);
    }
    // Also a client that doesn't say where it is.
    g.phone.send({ type: "throw", dart: { segment: "T20" } });
    g.phone.send({ type: "takeout" });
    vi.advanceTimersByTime(last);
    expect(g.player()).toBe(0);
    expectOwnDarts(g.phone.state().game!.id, g.log());
  });

  it("a Next that comes twice doesn't end the turn of the person after it", () => {
    const g = setup();
    g.next();
    vi.advanceTimersByTime(ITS_TURN - 1);
    const late = g.phone.expectNow();
    vi.advanceTimersByTime(1);
    expect(g.player()).toBe(0);
    expect(g.phone.queue({ type: "takeout" }, late)).toMatch("game-moved");
    expect(g.player()).toBe(0);
  });

  it("no camera counts, with or without a view, and what it sees next is for the next player", () => {
    const g = setup();
    const c = g.camera("a");
    const rig = g.join("camera");
    c.sees(...T20);
    expect(c.seesOut()).toBe("changed");
    expect(g.player()).toBe(1);
    // Ann throws too early.
    expect(c.sees(...S20)).toBe("late");
    expect(rig.queue({ type: "throw", dart: { segment: "S20" }, source: "rig" })).toBe("late");
    expect(rig.queue({ type: "takeout" })).toBe("late");
    vi.advanceTimersByTime(first);
    expect(c.sees(...S5)).toBe("late");
    expect(c.seesOut()).toBe("late");
    expect(rig.queue({ type: "takeout" })).toBe("late");
    vi.advanceTimersByTime(ITS_TURN - first);
    expect(g.player()).toBe(0);
    expect(c.sees(...S5)).toBe("changed");
    expect(g.turns().at(-1)).toBe("S5");
    expect(g.turns()[0]).toBe("T20");
    expectOwnDarts(g.phone.state().game!.id, g.log());
  });

  it("two cameras don't get stuck in its turn", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    b.sees(...T20);
    a.seesOut();
    b.seesOut();
    expect(g.player()).toBe(1);
    // Too early, and both see it.
    a.sees(...S20);
    b.sees(...S20);
    vi.advanceTimersByTime(ITS_TURN);
    a.watching();
    b.watching();
    expect(g.turns().at(-1)).toBe("");
    a.sees(...S5);
    b.sees(...S5);
    expect(g.turns().at(-1)).toBe("S5");
  });

  it("nobody is asked whether its darts are out", () => {
    const g = setup();
    const c = g.camera("a");
    g.next();
    vi.advanceTimersByTime(first);
    c.watching({ asksDartsOut: true, seq: c.state().seq });
    expect(g.phone.state().dartsOut).toBeUndefined();
  });
});

describe("before the computer's turn", () => {
  /** Ann threw, a camera saw it, and somebody presses Next with the darts still in the board. */
  const withDartsIn = () => {
    const g = setup();
    const c = g.camera("a");
    c.sees(...T20);
    c.sees(...S5);
    g.next();
    return { ...g, c };
  };
  /** The camera goes on saying that it sees the board. */
  const wait = (c: { watching(): void }, ms: number) => {
    for (let left = ms; left > 0; left -= 500) {
      vi.advanceTimersByTime(Math.min(500, left));
      c.watching();
    }
  };

  it("it waits until the camera has seen the darts come out", () => {
    const { c, phone, turns, player } = withDartsIn();
    expect(phone.state().waitsForDarts).toBe(1);
    wait(c, 6000);
    expect(turns()).toEqual(["T20 S5", ""]);
    expect(c.seesOut()).toBe("late");
    expect(phone.state().waitsForDarts).toBeUndefined();
    vi.advanceTimersByTime(first - 1);
    expect(turns()[1]).toBe("");
    vi.advanceTimersByTime(1);
    expect(turns()[1]).not.toBe("");
    expect(player()).toBe(1);
  });

  it("it waits no longer than 10 seconds", () => {
    const { c, phone, turns } = withDartsIn();
    wait(c, dartsOut);
    expect(phone.state().waitsForDarts).toBeUndefined();
    expect(turns()[1]).toBe("");
    vi.advanceTimersByTime(first);
    expect(turns()[1]).not.toBe("");
  });

  it.each(["Next on the remote", "Darts out on the camera phone"])("%s says that they are out", (button) => {
    const g = withDartsIn();
    wait(g.c, 3000);
    expect(button.startsWith("Next") ? g.next() : g.c.pressOut()).toBe("acked");
    expect(g.phone.state().waitsForDarts).toBeUndefined();
    expect(g.turns()).toEqual(["T20 S5", ""]);
    wait(g.c, first);
    expect(g.turns()[1]).not.toBe("");
    expect(g.turns()).toHaveLength(2);
  });

  it("the first Next twice doesn't say that", () => {
    const g = setup();
    const c = g.camera("a");
    c.sees(...T20);
    const then = g.phone.expectNow();
    g.next();
    expect(g.phone.queue({ type: "takeout" }, then)).toMatch("game-moved");
    expect(g.phone.state().waitsForDarts).toBe(1);
  });

  it.each([
    [
      "loses the board",
      (c: ReturnType<ReturnType<typeof setup>["camera"]>) =>
        c.send({ type: "camera.status", status: "no-board", view: "a" }),
    ],
    [
      "doubts whether they are out",
      (c: ReturnType<ReturnType<typeof setup>["camera"]>) => c.watching({ doubtsDartsOut: true }),
    ],
    ["leaves", (c: ReturnType<ReturnType<typeof setup>["camera"]>) => c.leave()],
    [
      "starts from scratch",
      (c: ReturnType<ReturnType<typeof setup>["camera"]>) =>
        c.send({ type: "camera.status", status: "watching", view: "z" }),
    ],
  ])("it doesn't wait for a camera that %s", (_what, happens) => {
    const { c, phone, turns } = withDartsIn();
    happens(c);
    expect(phone.state().waitsForDarts).toBeUndefined();
    vi.advanceTimersByTime(first);
    expect(turns()[1]).not.toBe("");
  });

  it("one camera that saw them come out is enough", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const [x, y] of [T20, S20, S5]) {
      a.sees(x, y);
      b.sees(x, y);
      vi.advanceTimersByTime(1500);
    }
    for (const c of [a, b]) c.watching();
    g.next();
    expect(g.phone.state().waitsForDarts).toBe(1);
    a.seesOut();
    expect(g.phone.state().waitsForDarts).toBeUndefined();
  });

  it("it doesn't wait for a camera that counted nothing in that turn", () => {
    const g = setup();
    g.camera("a");
    g.tap("T20");
    g.next();
    expect(g.phone.state().waitsForDarts).toBeUndefined();
  });
});

describe("going on", () => {
  it.each([0, 1, 2, 3])("after a restart of the server with %d darts thrown, without throwing one twice", (thrown) => {
    const whole = setup();
    const id = whole.phone.state().game!.id;
    whole.next();
    if (thrown > 0) vi.advanceTimersByTime(first + (thrown - 1) * between);
    expect(dartsIn(whole.log().turns.at(-1)!)).toBe(thrown);
    const before = whole.turns()[1]!;
    whole.restart();
    vi.advanceTimersByTime(ITS_TURN);
    vi.advanceTimersByTime(ITS_TURN);
    expect(whole.turns()).toHaveLength(3);
    expect(whole.turns()[1]!.startsWith(before)).toBe(true);
    expect(dartsIn(whole.log().turns[1]!)).toBe(3);
    expectOwnDarts(id, whole.log());
  });

  it("stops when nobody is there, and goes on when somebody comes back", () => {
    const g = setup();
    g.next();
    vi.advanceTimersByTime(first);
    g.phone.leave();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(dartsIn(g.log().turns.at(-1)!)).toBe(1);
    g.phone.rejoin();
    vi.advanceTimersByTime(first + between);
    expect(dartsIn(g.log().turns.at(-1)!)).toBeGreaterThan(1);
  });

  it.each([
    ["before its first dart", 0],
    ["between its darts", first + between],
    ["after its last dart", first + 2 * between],
    ["when its turn is over", ITS_TURN],
  ])("after an undo %s: back to the person, and then the same darts again", (_when, ms) => {
    const other = setup();
    other.tap("T20", "S20", "S5");
    const g = other;
    g.next();
    vi.advanceTimersByTime(ITS_TURN);
    const [, darts] = g.turns();
    g.phone.send({ type: "undo" });
    expect(g.turns()).toEqual(["T20 S20 S5"]);
    g.next();
    vi.advanceTimersByTime(ms);
    g.phone.send({ type: "undo" });
    expect(g.turns()).toEqual(["T20 S20 S5"]);
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toEqual(["T20 S20 S5"]);
    g.next();
    vi.advanceTimersByTime(ITS_TURN);
    expect(g.turns()).toEqual(["T20 S20 S5", darts, ""]);
  });

  it("not when a correction in its turn makes that the person won", () => {
    const g = setup(game({ startScore: 40, legs: 2 }));
    g.tap("S1", "S1", "S1");
    g.next();
    vi.advanceTimersByTime(first);
    g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "D20" } });
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toEqual(["D20"]);
    // The next leg is its to start.
    g.next();
    expect(g.player()).toBe(1);
    vi.advanceTimersByTime(first);
    expect(g.turns()[1]).not.toBe("");
  });

  it("not when a correction in its turn takes back the win before it: a camera counts the person's next dart at once", () => {
    const g = setup(game({ startScore: 60, legs: 2 }));
    const c = g.camera("a");
    c.sees(...S20);
    c.sees(0, -165);
    expect(c.seesOut()).toBe("changed");
    // The computer starts the next leg.
    vi.advanceTimersByTime(first + between);
    c.watching();
    expect(g.phone.state().game!.summary).toMatchObject({ leg: 1, currentPlayer: 1 });
    g.phone.send({ type: "correct", turn: 0, index: 1, dart: { segment: "S5" } });
    expect(g.turns()).toEqual(["S20 S5"]);
    // Its darts were never in the board.
    expect(c.sees(...S5)).toBe("changed");
    expect(g.turns()).toEqual(["S20 S5 S5"]);
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toHaveLength(1);
  });

  it("goes on when a correction in its turn changes only the score, at the same pace", () => {
    const g = setup();
    g.tap("S1", "S1", "S1");
    g.next();
    vi.advanceTimersByTime(first - 100);
    g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" } });
    vi.advanceTimersByTime(100);
    expect(dartsIn(g.log().turns[1]!)).toBe(1);
  });
});

describe("a leg that the computer won", () => {
  /** It needs a double, and plays on until it wins. */
  const won = (more: object = {}) => {
    const g = setup(game({ startScore: 2, legs: 2, computer: { player: 1, average: 100 }, ...more }));
    const c = g.camera("a");
    for (let i = 0; i < 100 && gameState(g.log()).legWinner === null; i++) {
      if (g.player() === 0) g.next();
      vi.advanceTimersByTime(500);
    }
    expect(gameState(g.log()).legWinner).toBe(1);
    return { ...g, c };
  };

  it("waits for a person", () => {
    const g = won();
    const turns = g.turns().length;
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toHaveLength(turns);
    expect(g.c.seesOut()).toBe("late");
    expect(g.c.sees(...T20)).toBe("late");
    expect(g.turns()).toHaveLength(turns);
  });

  it.each(["the remote", "the camera phone"])("the next one starts from %s, and the computer throws first", (where) => {
    const g = won();
    const turns = g.turns().length;
    expect(where === "the remote" ? g.next() : g.c.pressOut()).toBe("changed");
    expect(g.phone.state().game!.summary).toMatchObject({ leg: 1, currentPlayer: 1 });
    vi.advanceTimersByTime(first);
    expect(dartsIn(g.log().turns[turns]!)).toBe(1);
  });

  it("ends the match with the last one", () => {
    const g = won({ legs: 1 });
    expect(g.phone.state().game!.summary).toMatchObject({ finished: true, winner: 1 });
    expect(g.store.getGame(g.phone.state().game!.id)).toMatchObject({ status: "finished", winner: 1 });
    vi.advanceTimersByTime(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("when something goes wrong", () => {
  it("a server that is being replaced never writes over the one that takes its place", () => {
    const g = setup();
    g.next();
    // The TV is still on the old server; the phone is on the new one already.
    const old = g.server.hub;
    const tv = g.join("scoreboard", { hub: old });
    vi.advanceTimersByTime(first - 500);
    const next = { hub: g.newHub() };
    const phone = g.join("remote", next);
    phone.send({ type: "undo" });
    phone.queue({ type: "throw", dart: { segment: "T20" } });
    const after = g.turns();
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toEqual(after);
    // The screen that is still on the old one gets the right score as well.
    expect(tv.state().game!.turns).toEqual(phone.state().game!.turns);
  });

  it("a server that was a dart behind goes on from the game as it is", () => {
    const g = setup();
    const next = { hub: g.newHub() };
    g.next();
    const tv = g.join("scoreboard", next);
    // The old server is quicker, and plays the whole turn.
    vi.advanceTimersByTime(ITS_TURN);
    const turns = g.turns();
    expect(turns).toHaveLength(3);
    g.phone.leave();
    const phone = g.join("remote", next);
    expect(phone.state().game!.summary).toMatchObject({ turnIndex: 2, currentPlayer: 0 });
    expect(tv.state().game!.summary).toMatchObject({ turnIndex: 2, currentPlayer: 0 });
    expect(phone.queue({ type: "throw", dart: { segment: "T20" } })).toBe("changed");
    expect(phone.queue({ type: "takeout" })).toBe("changed");
    vi.advanceTimersByTime(ITS_TURN);
    expect(g.turns()).toHaveLength(5);
    expect(g.turns().slice(0, 2)).toEqual(turns.slice(0, 2));
  });

  it("never stands still, whenever the devices move to the new server", BUSY, () => {
    for (let update = 0; update < 60; update++) {
      const r = generatorFor(`update ${update}`);
      const g = setup(game(), {}, `update ${update} `);
      const tv = g.join("scoreboard");
      const next = { hub: g.newHub() };
      const devices = [g.phone, tv];
      const moves = devices.map(() => Math.floor(r() * 12_000));
      if (r() < 0.8) g.next();
      for (let ms = 0; ms < 12_000; ms += 250) {
        devices.forEach((d, i) => {
          if (moves[i]! < ms || moves[i]! >= ms + 250) return;
          d.leave();
          devices[i] = g.join(i === 0 ? "remote" : "scoreboard", next);
        });
        if (r() < 0.05) devices[0]!.queue({ type: "takeout" });
        vi.advanceTimersByTime(250);
      }
      const [phone] = devices;
      if (phone!.state().game!.summary.currentPlayer === 0) phone!.queue({ type: "takeout" });
      vi.advanceTimersByTime(ITS_TURN + 1000);
      expect(phone!.state().game!.summary.currentPlayer, `update ${update}`).toBe(0);
      expect(devices[1]!.state().game!.summary).toEqual(phone!.state().game!.summary);
      g.log().turns.forEach((t) => expect(dartsIn(t)).toBeLessThanOrEqual(3));
      expectOwnDarts(g.phone.state().game!.id, g.log());
      vi.clearAllTimers();
    }
  });

  it("two servers with the same game throw no dart twice", () => {
    const g = setup();
    g.next();
    g.join("remote", { hub: g.newHub() });
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toHaveLength(3);
    expect(dartsIn(g.log().turns[1]!)).toBe(3);
    expectOwnDarts(g.phone.state().game!.id, g.log());
  });

  it("a database that fails doesn't stop the server, and it tries again", () => {
    const errors: unknown[] = [];
    const g = setup(game(), { onComputerError: (e) => errors.push(e) });
    g.next();
    const save = vi.spyOn(g.store, "updateGame").mockImplementation(() => {
      throw new Error("disk full");
    });
    vi.advanceTimersByTime(first);
    expect(errors).toHaveLength(1);
    expect(dartsIn(g.phone.state().game!.turns.at(-1)!)).toBe(0);
    save.mockRestore();
    g.join("scoreboard");
    vi.advanceTimersByTime(first);
    expect(dartsIn(g.phone.state().game!.turns.at(-1)!)).toBe(1);
  });

  it("an undo works whatever it has thrown meanwhile, but not once a person has", () => {
    const g = setup();
    g.phone.send({ type: "throw", dart: { segment: "S20" } });
    g.next();
    const before = g.phone.expectNow();
    for (const ms of [first, 60_000]) {
      vi.advanceTimersByTime(ms);
      // Its first dart, and then all of its turn.
      expect(g.turns().length).toBeGreaterThanOrEqual(2);
      g.phone.send({ type: "undo", seen: before });
      expect([g.turns().length, g.player()]).toEqual([1, 0]);
      g.next();
    }
    vi.advanceTimersByTime(60_000);
    g.phone.send({ type: "throw", dart: { segment: "T20" } });
    g.phone.send({ type: "undo", seen: before });
    expect(g.turns().at(-1)).toBe("T20");
  });

  it("a leg that gets too long stops it, and Next says why", () => {
    const g = setup(game(), { maxTurns: 2 });
    g.next();
    vi.advanceTimersByTime(60_000);
    expect(g.turns()).toHaveLength(2);
    expect(g.next()).toMatch("game-too-long");
  });

  it("a leg that is full ends in its turn for good, but Undo still goes back to the person", () => {
    const g = setup();
    const { id, config } = g.phone.state().game!;
    const visit = [1, 2, 3].map(() => ({ segment: "MISS" as const }));
    const almost = Array.from({ length: maxTurnsPerLeg(2) - 1 }, () => visit);
    g.store.updateGame(id, [[]], almost, "active", null);
    g.restart();
    expect(config.players[g.player()]).toBe("Ann");
    g.next();
    vi.advanceTimersByTime(60_000);
    const full = () => g.phone.state().game!;
    expect([full().turns.length, full().summary.turnClosed, g.player()]).toEqual([maxTurnsPerLeg(2), true, 1]);
    expect(g.next()).toMatch("game-too-long");
    g.phone.send({ type: "undo" });
    expect([full().turns.length, g.player()]).toEqual([maxTurnsPerLeg(2) - 1, 0]);
  });
});

describe("the computer in Cricket", () => {
  const cricket = (more: object = {}) =>
    ({
      ...{ kind: "cricket", players: ["Ann", "Computer 40"], mode: "standard", computer: { player: 1, average: 40 } },
      ...more,
    }) as Config;

  it("plays by itself, and nobody and no camera counts in its turn", () => {
    const g = setup(cricket());
    const c = g.camera("a");
    c.sees(...T20);
    expect(c.seesOut()).toBe("changed");
    expect(g.player()).toBe(1);
    expect(c.sees(...S20)).toBe("late");
    expect(c.seesOut()).toBe("late");
    expect(g.tap("T20")).toEqual(["turn-closed: The computer is throwing"]);
    expect(g.next()).toMatch("turn-closed");
    vi.advanceTimersByTime(ITS_TURN);
    expect(g.player()).toBe(0);
    expect(g.log().turns.map(dartsIn)).toEqual([3, 3, 0]);
    // What the camera sees next is Ann's.
    c.watching();
    c.sees(...T20);
    expect(g.turns()).toEqual(["T20", expect.any(String), "T20"]);
    expectOwnDarts(g.phone.state().game!.id, g.log());
  });

  it("plays whole matches, also with an undo and a restart, and throws no dart but its own", BUSY, () => {
    for (let n = 0; n < 12; n++) {
      const r = generatorFor(`cricket ${n}`);
      const mode = n % 2 ? "cutthroat" : "standard";
      const g = setup(cricket({ mode, legs: 2, computer: { player: 1, average: 80 } }), {}, `cricket ${n} `);
      for (let i = 0; i < 2000 && !gameState(g.log()).finished; i++) {
        const s = gameState(g.log());
        if (s.legWinner !== null || (s.currentPlayer === 0 && s.turnClosed)) g.next();
        else if (s.currentPlayer === 0)
          g.tap((["T20", "T19", "T18", "T17", "T16", "T15", "DB"] as const)[Math.floor(r() * 7)]!);
        else vi.advanceTimersByTime(ITS_TURN);
        if (r() < 0.02) g.phone.send({ type: "undo" });
        if (r() < 0.02) g.restart();
      }
      expect(gameState(g.log()).finished, `match ${n}`).toBe(true);
      expectOwnDarts(g.phone.state().game!.id, g.log());
      vi.clearAllTimers();
    }
  });
});

/** Two cameras that both see four darts of Ann, before she pulls them. */
it("goes on asking to check her darts while the computer throws, until she throws again", () => {
  const g = setup();
  const cameras = [g.camera("a"), g.camera("b")];
  const pass = (ms: number) => {
    for (let left = ms; left > 0; left -= 1000) {
      vi.advanceTimersByTime(Math.min(left, 1000));
      for (const c of cameras) c.watching();
    }
  };
  for (const [x, y] of [T20, S20, S5, [120, 0] as const]) {
    for (const c of cameras) c.sees(x, y);
    pass(3000);
  }
  const asks = () => g.phone.state().fourthDart;
  expect(asks()).toBe(0);
  for (const c of cameras) c.seesOut();
  expect(g.player()).toBe(1);
  expect(asks()).toBe(0);
  pass(first + between);
  expect(dartsIn(g.log().turns[1]!)).toBe(2);
  expect(asks()).toBe(0);
  pass(ITS_TURN);
  expect([g.player(), asks()]).toEqual([0, 0]);
  g.tap("S1");
  expect(asks()).toBeUndefined();
});

/** People who go on while the phone that counts is offline, although the screens stand still. */
describe("two people and the computer, with a phone that loses its connection", () => {
  /** Ann has thrown and her darts are out. The computer is up, and then Bob. */
  const before = (more: object = {}) => {
    const g = setup(game({ players: ["Ann", "Computer 40", "Bob"], ...more }));
    const c = g.camera("a");
    c.sees(...T20);
    expect(c.seesOut()).toBe("changed");
    expect(g.player()).toBe(1);
    return { ...g, c };
  };
  /** Whether what the camera sees in the next person's turn counts. */
  const counts = ({ c, turns, player }: ReturnType<typeof before>, up = 2) => {
    vi.advanceTimersByTime(ITS_TURN);
    c.watching();
    expect(player()).toBe(up);
    c.sees(...S5);
    return turns().at(-1) === "S5";
  };

  it("nothing counts after a whole visit in the computer's turn, until somebody presses Next", () => {
    const g = before();
    for (const [x, y] of [S20, S5, T20]) g.c.sees(x, y);
    g.c.seesOut();
    expect(counts(g)).toBe(false);
    expect(g.c.seesOut()).toBe("late");
    expect(g.player()).toBe(2);
    g.next();
    expect(g.player()).toBe(0);
    g.c.sees(...S20);
    expect(g.turns().at(-1)).toBe("S20");
  });

  it("nor when a part of it came in after the phone was away, or when it was away as they came out", () => {
    const dartsAway = before();
    dartsAway.c.goOffline();
    dartsAway.c.sees(...S20);
    dartsAway.c.comeBack();
    dartsAway.c.seesOut();
    expect(counts(dartsAway)).toBe(false);
    const outAway = before();
    outAway.c.sees(...S20);
    outAway.c.goOffline();
    outAway.c.seesOut();
    outAway.c.comeBack();
    expect(counts(outAway)).toBe(false);
  });

  it("but it goes on after one or two that somebody pulled out again", () => {
    const g = before();
    g.c.sees(...S20);
    g.c.sees(...T20);
    g.c.seesOut();
    expect(counts(g)).toBe(true);
  });

  describe("a camera that sees the darts of the turn before only in the computer's turn", () => {
    const VISIT = [S20, S5, T20];
    /** Nobody sees Ann's darts. They are tapped, somebody presses Next, and the computer is up. */
    const tapped = (...segments: Segment[]) => {
      const g = setup(game({ players: ["Ann", "Computer 40", "Bob"] }));
      const c = g.camera("a");
      g.tap(...segments);
      g.next();
      expect(g.player()).toBe(1);
      return { ...g, c };
    };

    it("goes on counting when they come out, because it is clear who throws", () => {
      const g = tapped("S20", "S5", "T20");
      // In any order.
      for (const [x, y] of [T20, S20, S5]) g.c.sees(x, y);
      g.c.seesOut();
      expect(counts(g)).toBe(true);
    });

    it("also when they come out in the next turn, or were on their way as the computer's turn ended", () => {
      const later = tapped("S20", "S5", "T20");
      for (const [x, y] of VISIT) later.c.sees(x, y);
      vi.advanceTimersByTime(ITS_TURN);
      later.c.watching();
      expect(later.player()).toBe(2);
      expect(later.c.seesOut()).toBe("late");
      later.c.sees(...S5);
      expect(later.turns().at(-1)).toBe("S5");

      const crossed = tapped("S20", "S5", "T20");
      const then = crossed.c.expectNow();
      vi.advanceTimersByTime(ITS_TURN);
      for (const [x, y] of VISIT) expect(crossed.c.sees(x, y, then)).toBe("late");
      crossed.c.seesOut(then);
      crossed.c.sees(...S5);
      expect(crossed.turns().at(-1)).toBe("S5");
    });

    it("also after it was offline, or when another camera saw them in time", () => {
      const away = tapped("S20", "S5", "T20");
      away.c.goOffline();
      for (const [x, y] of VISIT) away.c.sees(x, y);
      away.c.seesOut();
      away.c.comeBack();
      expect(counts(away)).toBe(true);

      const g = setup(game({ players: ["Ann", "Computer 40", "Bob"] }));
      const [a, b] = [g.camera("a"), g.camera("b")];
      for (const [x, y] of VISIT) a.sees(x, y);
      g.next();
      // Not in exactly the same places.
      for (const [x, y] of VISIT) b.sees(x + 4, y - 3);
      b.seesOut();
      a.seesOut();
      vi.advanceTimersByTime(ITS_TURN);
      for (const c of [a, b]) c.watching();
      a.sees(...S5);
      b.sees(...S5);
      expect(g.turns().at(-1)).toBe("S5");
    });

    it("but not with one that differs, or two in the place of one: that can be a new visit", () => {
      for (const segments of [
        ["S20", "S5", "S1"],
        ["S20", "T20", "T20"],
        ["S20", "S5"],
      ] as Segment[][]) {
        const g = tapped(...segments);
        for (const [x, y] of VISIT) g.c.sees(x, y);
        g.c.seesOut();
        expect(counts(g), segments.join()).toBe(false);
      }
    });

    it("nor when a camera saw those come out before, so that these are new ones in the same places", () => {
      // One camera counted Ann's visit and saw it come out. Then the other one sees the same three.
      const g = setup(game({ players: ["Ann", "Computer 40", "Bob"] }));
      const [a, b] = [g.camera("a"), g.camera("b")];
      for (const [x, y] of VISIT) a.sees(x, y);
      expect(a.seesOut()).toBe("changed");
      expect(g.player()).toBe(1);
      vi.advanceTimersByTime(3000);
      for (const [x, y] of VISIT) b.sees(x, y);
      b.seesOut();
      vi.advanceTimersByTime(ITS_TURN);
      expect(b.sees(...S5)).toBe("late");

      const one = setup(game({ players: ["Ann", "Computer 40", "Bob"] }));
      const c = one.camera("a");
      for (const [x, y] of VISIT) c.sees(x, y);
      c.seesOut();
      for (const [x, y] of VISIT) c.sees(x, y);
      c.seesOut();
      expect(counts({ ...one, c })).toBe(false);
    });
  });

  it("and always against one person: then there is no doubt", () => {
    const g = before({ players: ["Ann", "Computer 40"] });
    for (const [x, y] of [S20, S5, T20]) g.c.sees(x, y);
    g.c.seesOut();
    expect(counts(g, 0)).toBe(true);
  });

  it("never gives a dart of one person to the other", BUSY, () => {
    let [visitsAway, counted] = [0, 0];
    for (let evening = 0; evening < 30; evening++) {
      const r = generatorFor(`away ${evening}`);
      const seat = evening % 3;
      const players = ["Ann", "Bob"];
      players.splice(seat, 0, "Computer");
      const g = setup(
        game({ players, startScore: 5001, computer: { player: seat, average: 40 } }),
        {},
        `away ${evening} `,
      );
      const c = g.camera("a");
      const by = new Map<string, number>();
      const people = [0, 1, 2].filter((p) => p !== seat);
      let [who, inBoard, offline] = [0, 0, false];
      const upNext = () => (g.player() + 1) % 3;
      for (let step = 0; step < 150; step++) {
        const what = r();
        if (what < (offline ? 0.12 : 0.05)) {
          if (offline) c.comeBack();
          else c.goOffline();
          offline = !offline;
        } else if (inBoard === 3 || (inBoard > 0 && what > 0.95)) {
          // Too early, and pulled out again: the same one throws again.
          const isEmpty = dartsIn(g.log().turns.at(-1)!) === 0;
          const again = !offline && inBoard < 3 && (g.player() === seat || isEmpty);
          c.seesOut();
          if (offline) visitsAway++;
          if (!again) who = 1 - who;
          inBoard = 0;
          vi.advanceTimersByTime(1000 * Math.floor(r() * 4));
        } else if (!offline && inBoard === 0 && g.player() === seat && (what < 0.85 || upNext() !== people[who])) {
          vi.advanceTimersByTime(1500);
        } else if (!offline && inBoard === 0 && g.player() !== seat && g.player() !== people[who]) {
          // The screen says that it is the other one's turn. They press Next until it is right.
          g.next();
        } else {
          const n = by.size + 1;
          const [x, y] = [(n % 25) * 6 - 72, Math.floor(n / 25) * 12 - 60 + (n % 7) / 10];
          by.set(`${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`, people[who]!);
          c.sees(x, y);
          inBoard++;
          vi.advanceTimersByTime(1500);
        }
        c.watching();
        for (const t of gameState(g.log()).turns) {
          if (t.player === seat) continue;
          for (const d of t.darts) {
            if (d.x === undefined) continue;
            expect(by.get(`${d.x} ${d.y}`), `evening ${evening}, step ${step}, turn ${t.turn}`).toBe(t.player);
          }
        }
      }
      counted += gameState(g.log()).turns.flatMap((t) =>
        t.player === seat ? [] : t.darts.filter((d) => d.x !== undefined),
      ).length;
      vi.clearAllTimers();
    }
    // Otherwise this says nothing.
    expect({ visitsAway: visitsAway > 100, counted: counted > 500 }).toEqual({ visitsAway: true, counted: true });
  });
});

describe("random evenings with the computer", () => {
  /** Ann throws real darts; one or two cameras see them, not always. People press and restart things at any moment. */
  it("give every dart to who threw it", BUSY, () => {
    let [legs, early, undone, itsTurns] = [0, 0, 0, 0];
    for (let evening = 0; evening < 25; evening++) {
      const r = generatorFor(`evening ${evening}`);
      const players = r() < 0.5 ? ["Ann", "Computer"] : ["Computer", "Ann"];
      const computer = { player: players.indexOf("Computer"), average: 20 + 10 * Math.floor(r() * 9) };
      const g = setup(game({ players, startScore: 101, legs: 4, computer }), {}, `evening ${evening} `);
      const cameras = [g.camera("a"), ...(r() < 0.5 ? [g.camera("b")] : [])];
      const id = g.phone.state().game!.id;
      let inBoard = 0;
      /** Where Ann's darts landed, and in which turn. No two are in the same place. */
      const thrown = new Map<string, { turn: number; early: boolean }>();
      const pass = (ms: number) => {
        for (let left = ms; left > 0; left -= 1000) {
          vi.advanceTimersByTime(Math.min(1000, left));
          for (const c of cameras) c.watching();
        }
      };
      const isAnns = () => !isComputer(g.log().config, g.player());
      for (let step = 0; step < 120 && !gameState(g.log()).finished; step++) {
        const what = r();
        const { turnIndex, turnClosed, legWinner } = gameState(g.log());
        if (legWinner !== null && !isAnns()) g.next();
        else if (inBoard >= 3 || (inBoard > 0 && turnClosed && isAnns()) || (inBoard > 0 && what < 0.1)) {
          // She pulls her darts, and now and then presses Next as well.
          if (r() < 0.3) g.next();
          pass(500 * Math.floor(r() * 8));
          for (const c of cameras) if (r() < 0.9) c.seesOut();
          inBoard = 0;
        } else if (what < 0.75 && (isAnns() || what < 0.1)) {
          const n = thrown.size + 1;
          const angle = r() * 2 * Math.PI;
          const at = [Math.cos(angle) * (20 + r() * 140), Math.sin(angle) * (20 + r() * 140) + n / 1000] as const;
          const place = `${Math.round(at[0] * 10) / 10} ${Math.round(at[1] * 10) / 10}`;
          thrown.set(place, { turn: turnIndex, early: !isAnns() });
          if (!isAnns()) early++;
          inBoard++;
          for (const c of cameras) if (r() < 0.9) c.sees(...at);
          pass(1200);
        } else if (what < 0.75) pass(500 + 500 * Math.floor(r() * 6));
        else if (what < 0.8) {
          g.phone.send({ type: "undo" });
          undone++;
        } else if (what < 0.83) g.restart();
        else if (what < 0.86) g.next();
        else if (what < 0.9) g.tap("T20");
        else pass(500 * Math.floor(r() * 6));
        for (const t of gameState(g.log()).turns) {
          if (isComputer(g.log().config, t.player)) continue;
          for (const d of t.darts) {
            if (d.auto || d.x === undefined) continue;
            const real = thrown.get(`${d.x} ${d.y}`);
            // One of her own, that she didn't throw in the computer's turn.
            expect(real, `evening ${evening}, turn ${t.turn}: ${d.segment}`).toBeDefined();
            expect(real!.early, `evening ${evening}, turn ${t.turn}: ${d.segment} was too early`).toBe(false);
            expect(real!.turn, `evening ${evening}: ${d.segment} was thrown in another turn`).toBe(t.turn);
          }
        }
      }
      const s = gameState(g.log());
      expectOwnDarts(id, g.log());
      legs += s.leg;
      itsTurns += s.turns.filter((t) => isComputer(g.log().config, t.player) && t.closed).length;
      vi.clearAllTimers();
    }
    // Otherwise this says nothing.
    expect({ legs: legs > 8, early: early > 20, undone: undone > 20, itsTurns: itsTurns > 80 }).toEqual({
      ...{ legs: true, early: true, undone: true, itsTurns: true },
    });
  });
});

it("has a middle for every segment that the tests use", () => {
  for (const s of ["T20", "S20", "S5"] as const) {
    const { x, y } = segmentCenter(s);
    expect(segmentAt(x, y)).toBe(s);
  }
  expect([T20, S20, S5].map(([x, y]) => segmentAt(x, y))).toEqual(["T20", "S20", "S5"]);
});
