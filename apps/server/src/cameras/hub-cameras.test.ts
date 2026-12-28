/** Several cameras in one game, through the hub: what they send, and what people do meanwhile. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { dartsIn, segmentAt, segmentCenter, type Segment } from "@knurl/rules";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";
import { reportsOf, type Reading, type SimulatedCamera, type Thrown } from "./simulated";

type State = Extract<ServerMessage, { type: "state" }>;
/** `seq`: the last state from before the picture, when the game went on while the model looked at it. */
interface At {
  game: string;
  turn: number;
  darts: number;
  seq?: number;
}

function setup(
  config: Extract<ClientMessageInput, { type: "game.start" }>["config"] = x01(),
  options: ConstructorParameters<typeof Hub>[1] = {},
) {
  const clock = { now: 1_000_000 };
  const store = new Store(":memory:");
  const newHub = () => new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9, ...options });
  let hub = newHub();
  const room = hub.createRoom();
  let ops = 0;
  const rejoins: (() => void)[] = [];
  const join = (role: "remote" | "camera") => {
    const inbox: ServerMessage[] = [];
    const open = (pending?: string[]) => {
      const s = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
      const hello = { type: "hello", protocol: PROTOCOL_VERSION, room, role, ...(pending && { pending }) };
      s.message(JSON.stringify(hello));
      return s;
    };
    let session = open();
    rejoins.push(() => (session = open()));
    const lastState = () => inbox.filter((m): m is State => m.type === "state").at(-1)!;
    return {
      inbox,
      lastState,
      send: (m: ClientMessageInput) => session.message(JSON.stringify(m)),
      errors: () => inbox.filter((m) => m.type === "error"),
      leave: () => session.close(),
      rejoin: (pending?: string[]) => void (session = open(pending)),
    };
  };
  const phone = join("remote");
  phone.send({ type: "game.start", config });
  /** A camera that sends `view`, as Knurl's camera page does. `old`: from before `view.seq`. */
  const camera = (id: string, { old = false } = {}) => {
    const c = join("camera");
    /** What it made while offline, and what that will do to the game. */
    let queue: ClientMessageInput[] | null = null;
    let ahead = { turns: 0, darts: 0 };
    let visit = 0;
    /** Darts reported in this visit. */
    let dart = 0;
    const at = () => {
      const { id: game, summary, turns } = c.lastState().game!;
      const current = turns.at(-1)!;
      const darts = Array.isArray(current) ? current.length : current.darts;
      return { game, turn: summary.turnIndex + ahead.turns, darts: ahead.turns ? ahead.darts : darts + ahead.darts };
    };
    const answer = () => {
      const last = c.inbox.at(-1)!;
      return last.type === "ack" ? (last.result ?? "acked") : last.type === "error" ? last.code : "changed";
    };
    const post = (m: ClientMessageInput) => {
      if (!queue) {
        c.send(m);
        return answer();
      }
      const after = (queue.at(-1) as { op?: string } | undefined)?.op;
      queue.push(after ? ({ ...m, expect: { ...(m as { expect: object }).expect, after } } as ClientMessageInput) : m);
      ahead = m.type === "takeout" ? { turns: ahead.turns + 1, darts: 0 } : { ...ahead, darts: ahead.darts + 1 };
      return "queued";
    };
    const send = (
      m: { type: "throw"; dart: object; source: string } | { type: "takeout" },
      expectAt: At = at(),
      over = false,
    ) => {
      const op = `op${ops++}`;
      const { seq: madeAt, ...expect } = expectAt;
      const seq = old ? undefined : (madeAt ?? c.lastState().seq);
      return post({
        ...m,
        id: op,
        op,
        view: {
          ...{ id, visit, ...(m.type === "throw" && { dart: ++dart }) },
          ...{ ...(seq !== undefined && { seq }), ...(over && { over }) },
        },
        expect,
      } as ClientMessageInput);
    };
    return {
      ...c,
      id,
      at,
      /** Reports a dart; the answer is "changed" when the game changed. */
      sees: (x: number, y: number, confidence = 0.9, expectAt?: At) =>
        send({ type: "throw", source: "knurl-onnx", dart: { segment: segmentAt(x, y), x, y, confidence } }, expectAt),
      status: (status: "starting" | "watching" | "no-board" | "error" | "off") =>
        c.send({ type: "camera.status", status, view: id }),
      /** `over`: these are the darts of an earlier turn. */
      takeout: ({ over = false } = {}) => {
        const answer = send({ type: "takeout" }, at(), over);
        visit++;
        dart = 0;
        return answer;
      },
      restart: () => {
        id += "+";
        visit = 0;
        dart = 0;
      },
      /** It didn't see the darts come out, but knows that the visit is over: what it sees next is a new one. */
      visitOver: () => {
        visit++;
        dart = 0;
      },
      /** Darts it saw before the game started, still in the board. */
      practised: (darts: number) => (dart = darts),
      /** Someone taps a dart on this phone. */
      tap: (segment: Segment) => {
        const op = `op${ops++}`;
        const m = { type: "throw" as const, dart: { segment, ...segmentCenter(segment) } };
        return post({ ...m, id: op, op, view: { id, visit }, expect: at() });
      },
      goOffline: () => {
        c.leave();
        queue = [];
      },
      /** Connects again and sends its queue. Returns the answers. `between`: what happens after the first one. */
      comeBack: (between?: () => void) => {
        c.rejoin();
        const waiting = queue ?? [];
        queue = null;
        ahead = { turns: 0, darts: 0 };
        return waiting.map((m, i) => {
          if (i === 1) between?.();
          c.send(m);
          return answer();
        });
      },
    };
  };
  const turn = (i = -1) => {
    const t = phone.lastState().game!.turns.at(i)!;
    return Array.isArray(t) ? t.map((d) => d.segment).join(" ") : `=${t.total}`;
  };
  return {
    clock,
    /** The server restarts: only what is in the database is left, and everyone reconnects. */
    restartServer: () => {
      hub = newHub();
      for (const rejoin of rejoins) rejoin();
    },
    phone,
    camera,
    turn,
    tap: (segment: Segment) => {
      phone.send({ type: "throw", dart: { segment, ...segmentCenter(segment) } });
    },
    correct: (index: number, segment: Segment) => {
      const { turnIndex } = phone.lastState().game!.summary;
      phone.send({ type: "correct", turn: turnIndex, index, dart: { segment } });
    },
    undo: () => phone.send({ type: "undo" }),
    next: () => phone.send({ type: "takeout" }),
    player: () => phone.lastState().game!.summary.currentPlayer,
  };
}
/** A room with the limits it has in use. */
function tight() {
  const clock = { now: 1_000_000 };
  const hub = new Hub(new Store(":memory:"), { now: () => clock.now, burst: 1e9 });
  const room = hub.createRoom();
  const join = (role: "remote" | "camera") => {
    const inbox: ServerMessage[] = [];
    const s = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
    s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role }));
    return {
      inbox,
      send: (m: ClientMessageInput) => s.message(JSON.stringify(m)),
      lastState: () => inbox.filter((m): m is State => m.type === "state").at(-1)!,
    };
  };
  return { hub: { join }, room, clock };
}
function x01() {
  return { kind: "x01" as const, players: ["Ann", "Bob"], startScore: 501 };
}

const T20 = [0, -102] as const;
/** 7 mm out: past the wire, so another segment. */
const S20 = [0, -109] as const;
const D3 = [0, 165] as const;
const S11 = [-130, 0] as const;

describe("one dart, several cameras", () => {
  it("counts once when a second camera reports it after the first one's throw was applied", () => {
    const g = setup();
    const [left, right] = [g.camera("left"), g.camera("right")];
    expect(left.sees(1.8, -102.4)).toBe("changed");
    expect(right.lastState().game?.turns[0]).toHaveLength(1);
    expect(right.sees(3.6, -101.5)).toBe("merged");
    expect(right.errors()).toEqual([]);
    expect(g.phone.lastState().game?.turns[0]).toEqual([{ segment: "T20", x: 1.8, y: -102.4 }]);
  });

  it("counts a visit of three cameras once, each dart at the first report", () => {
    const g = setup();
    const cameras = ["a", "b", "c"].map((id) => g.camera(id));
    for (const [x, y] of [T20, D3, S11]) {
      const answers = cameras.map((c, i) => c.sees(x + i, y - i));
      expect(answers).toEqual(["changed", "merged", "merged"]);
      g.clock.now += 3000;
    }
    expect(g.turn()).toBe("T20 D3 S11");
  });

  it("counts a dart that is hidden from the other camera", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    b.sees(...T20);
    g.clock.now += 3000;
    expect(b.sees(...D3)).toBe("changed");
    g.clock.now += 3000;
    expect(a.sees(...S11)).toBe("changed");
    expect(b.sees(...S11)).toBe("merged");
    expect(g.turn()).toBe("T20 D3 S11");
  });

  it("plays simulated cameras with lag, a blind spot and a false tip into the right score", () => {
    const g = setup();
    const thrown: Thrown[] = [
      { x: T20[0], y: T20[1], at: 0 },
      { x: 6, y: -101, at: 3000 },
      { x: D3[0], y: D3[1], at: 6000 },
    ];
    const good: Reading = { dx: 1, dy: 0, confidence: 0.9 };
    const cameras: SimulatedCamera[] = [
      { id: "a", frameMs: 150, delayMs: 60, readings: [good, null, good] },
      {
        id: "b",
        frameMs: 400,
        delayMs: 1200,
        readings: [good, good, good],
        falseTips: [{ x: 30, y: 150, confidence: 0.6, from: 6000, to: 12_000 }],
      },
    ];
    const joined = new Map(cameras.map((c) => [c.id, g.camera(c.id)]));
    const start = g.clock.now;
    const reports = cameras.flatMap((c) => reportsOf(c, thrown, 12_000));
    for (const { camera, sighting } of reports.sort((a, b) => a.sighting.at - b.sighting.at)) {
      g.clock.now = start + sighting.at;
      joined.get(camera)!.sees(sighting.x!, sighting.y!, sighting.confidence);
    }
    expect(g.turn()).toBe("T20 T20 D3");
  });

  it("tells everyone about a swap as a correction, and answers the camera", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    b.sees(...S11);
    a.sees(...S11);
    g.clock.now += 3000;
    a.sees(-30, -110);
    expect(a.sees(...T20)).toBe("held");
    g.clock.now += 300;
    b.sees(...T20);
    expect(g.turn()).toBe("S11 T20");
    expect(g.phone.lastState().cause?.command).toMatchObject({ type: "correct", turn: 0, index: 1 });
    expect(b.inbox.some((m) => m.type === "ack")).toBe(true);
  });
});

describe("a dart next to a wire", () => {
  /** On both sides of the wire between 20 and 1, in the treble ring: 1 mm and 3 mm from it. */
  const [IN_20, IN_1] = [
    [14.97, -100.9],
    [18.92, -100.27],
  ] as const;
  /** On both sides of the outer wire of the double 20: in and out. */
  const [DOUBLE, BESIDE] = [
    [0, -169],
    [0, -174],
  ] as const;
  const start = (startScore = 501) => {
    const g = setup({ ...x01(), startScore });
    return { ...g, a: g.camera("a"), b: g.camera("b") };
  };

  it("changes for everyone when the second camera sees it further on the other side", () => {
    const g = start();
    expect(g.a.sees(...IN_20)).toBe("changed");
    expect(g.turn()).toBe("T20");
    g.clock.now += 400;
    g.b.sees(...IN_1);
    expect(g.turn()).toBe("T1");
    expect(g.phone.lastState().cause?.command).toMatchObject({ type: "correct", turn: 0, index: 0 });
    expect(g.phone.lastState().cause?.by.role).toBe("camera");
    expect(g.b.inbox.some((m) => m.type === "ack" && m.result === "merged")).toBe(true);
    expect([g.a.errors(), g.b.errors()]).toEqual([[], []]);
    // The next dart is a new one for both.
    g.clock.now += 3000;
    expect([g.a.sees(...D3), g.b.sees(...D3)]).toEqual(["changed", "merged"]);
    expect(g.turn()).toBe("T1 D3");
  });

  it("can take back a game that seemed won, or win it after all", () => {
    const won = start(40);
    won.a.sees(...DOUBLE);
    expect(won.phone.lastState().game!.summary.finished).toBe(true);
    won.clock.now += 400;
    won.b.sees(...BESIDE);
    expect([won.turn(), won.phone.lastState().game!.summary.finished]).toEqual(["MISS", false]);

    const missed = start(40);
    missed.a.sees(...BESIDE);
    expect(missed.phone.lastState().game!.summary.finished).toBe(false);
    missed.clock.now += 400;
    missed.b.sees(0, -165);
    expect([missed.turn(), missed.phone.lastState().game!.summary.finished]).toEqual(["D20", true]);
  });

  describe("with a dart after it, which a win or a bust would take away", () => {
    /** The first camera sees a dart beside the double 20, and the second one sees it in the double 0.4 s later. */
    const corrected = (score: number, between: (g: ReturnType<typeof start>) => void) => {
      const g = start(score);
      g.a.sees(...BESIDE);
      g.clock.now += 200;
      between(g);
      const before = g.phone.lastState();
      g.clock.now += 200;
      g.b.sees(0, -165);
      return { ...g, before, summary: g.phone.lastState().game!.summary };
    };

    it("stays when a person tapped that one: a win", () => {
      const g = corrected(40, (x) => x.tap("S5"));
      expect([g.turn(), g.summary.finished]).toEqual(["MISS S5", false]);
      // Nothing happened, so nobody is told that it did.
      expect(g.phone.lastState().seq).toBe(g.before.seq);
      expect(g.b.inbox.at(-1)).toMatchObject({ type: "ack", result: "merged" });
      // The first report stays, whatever the cameras see next. A person can still correct it.
      g.clock.now += 300;
      g.a.takeout();
      expect(g.turn(0)).toBe("MISS S5 MISS");
      g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "D20" } });
      expect(g.phone.lastState().game!.summary.finished).toBe(true);
    });

    it("stays when a person tapped that one: a bust", () => {
      const g = corrected(30, (x) => x.tap("S5"));
      expect([g.turn(), g.summary.turnClosed]).toEqual(["MISS S5", false]);
      // The next dart counts as always.
      g.clock.now += 3000;
      g.a.sees(...D3);
      expect(g.turn()).toBe("MISS S5 D3");
    });

    it("stays when a person corrected that one", () => {
      const g = corrected(40, (x) => {
        x.a.sees(...D3);
        x.clock.now += 100;
        x.correct(1, "S11");
      });
      expect([g.turn(), g.summary.finished]).toEqual(["MISS S11", false]);
    });

    it("changes when only cameras saw that one, or when both darts stay", () => {
      const cameras = corrected(40, (x) => x.a.sees(...S11));
      expect([cameras.turn(), cameras.summary.finished]).toEqual(["D20", true]);
      // Also after a dart that a person tapped.
      const g = corrected(501, (x) => x.tap("S5"));
      expect(g.turn()).toBe("D20 S5");
      expect(g.phone.lastState().cause?.command).toMatchObject({ type: "correct", turn: 0, index: 0 });
      const later = start(100);
      later.tap("S5");
      later.a.sees(...IN_20);
      later.clock.now += 400;
      later.b.sees(...IN_1);
      expect(later.turn()).toBe("S5 T1");
    });
  });

  it("stays when a person has touched it, or when its turn is over", () => {
    const g = start();
    g.a.sees(...IN_20);
    g.correct(0, "T20");
    g.clock.now += 400;
    g.b.sees(...IN_1);
    expect(g.turn()).toBe("T20");
    g.next();
    g.a.takeout();
    g.a.sees(...IN_20);
    g.next();
    g.clock.now += 400;
    g.b.sees(...IN_1);
    expect(g.turn(1)).toBe("T20 MISS MISS");
  });
});

describe("people go before cameras", () => {
  const start = () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    // Both have reported a dart, so each counts as watching.
    a.sees(...S11);
    b.sees(...S11);
    g.clock.now += 3000;
    return { ...g, a, b };
  };

  for (const wait of [300, 5000]) {
    describe(`${wait} ms apart`, () => {
      it("tap, then the cameras report it", () => {
        const g = start();
        g.tap("T20");
        g.clock.now += wait;
        expect([g.a.sees(...T20), g.b.sees(3, -103)]).toEqual(["merged", "merged"]);
        expect(g.turn()).toBe("S11 T20");
      });

      it("one camera reports a dart, someone taps another, then the second camera reports both", () => {
        const g = start();
        g.a.sees(...T20);
        g.clock.now += wait;
        g.tap("D3");
        g.clock.now += wait;
        expect([g.b.sees(...D3), g.b.sees(...T20)]).toEqual(["merged", "merged"]);
        expect(g.turn()).toBe("S11 T20 D3");
      });

      it("correct a camera's dart, then the other camera reports what the first one saw", () => {
        const g = start();
        g.a.sees(...S20);
        g.clock.now += wait;
        g.correct(1, "T20");
        g.clock.now += wait;
        expect(g.b.sees(...S20)).toBe("merged");
        expect(g.turn()).toBe("S11 T20");
      });

      it("correct a dart both cameras reported", () => {
        const g = start();
        g.a.sees(...S20);
        g.b.sees(...S20);
        g.clock.now += wait;
        g.correct(1, "D3");
        g.clock.now += 3000;
        // The next dart lands where the corrected one was seen.
        expect([g.a.sees(...T20), g.b.sees(...T20)]).toEqual(["changed", "merged"]);
        expect(g.turn()).toBe("S11 D3 T20");
      });

      it("correct a dart, then the other camera reads it 20 mm away and more confidently", () => {
        const g = start();
        g.a.sees(0, -102, 0.7);
        g.clock.now += Math.min(wait, 900);
        g.correct(1, "S20");
        g.clock.now += Math.min(wait, 900);
        expect(g.b.sees(20, -102, 0.95)).toBe("merged");
        expect(g.turn()).toBe("S11 S20");
      });

      it("undo a camera's dart, then the other camera reports it", () => {
        const g = start();
        g.a.sees(...T20);
        g.clock.now += wait;
        g.undo();
        g.clock.now += wait;
        expect(g.b.sees(1, -101)).toBe("merged");
        expect(g.turn()).toBe("S11");
        // A new dart in the same spot counts: both cameras had the first one.
        g.clock.now += 3000;
        expect([g.a.sees(2, -103), g.b.sees(2, -102)]).toEqual(["changed", "merged"]);
        expect(g.turn()).toBe("S11 T20");
      });

      it("undo a tapped dart that a camera had confirmed", () => {
        const g = start();
        g.tap("T20");
        g.a.sees(...T20);
        g.clock.now += wait;
        g.undo();
        g.clock.now += wait;
        expect(g.b.sees(...T20)).toBe("merged");
        g.clock.now += 3000;
        expect(g.a.sees(...D3)).toBe("changed");
        expect(g.turn()).toBe("S11 D3");
      });

      it("Next, then the other camera reports a dart of the visit before", () => {
        const g = start();
        const before = g.b.at();
        g.a.sees(...T20);
        g.clock.now += wait;
        g.next();
        g.clock.now += wait;
        expect(g.b.sees(...T20, 0.9, before)).toBe("late");
        // Also when the camera already knows about the new turn: this is still its own visit from before.
        expect(g.b.sees(...D3)).toBe("late");
        expect(g.turn()).toBe("");
        expect(g.player()).toBe(1);
        expect(g.turn(-2)).toBe("S11 T20 MISS");
      });

      it("Next after both cameras reported, then the darts of the next player count", () => {
        const g = start();
        g.next();
        g.clock.now += wait;
        // The cameras see the darts come out: that visit is over, so nobody is passed over.
        expect([g.a.takeout(), g.b.takeout()]).toEqual(["late", "late"]);
        expect(g.player()).toBe(1);
        expect([g.b.sees(...S11), g.a.sees(...S11)]).toEqual(["changed", "merged"]);
        expect(g.turn()).toBe("S11");
      });

      it("a visit entered as a total, with a report before and after", () => {
        const g = setup();
        const [a, b] = [g.camera("a"), g.camera("b")];
        g.phone.send({ type: "visit", visit: { total: 100, darts: 3 } });
        g.clock.now += wait;
        expect([a.sees(...T20), b.sees(...T20)]).toEqual(["late", "late"]);
        expect(g.turn()).toBe("=100");
        expect(a.takeout()).toBe("changed");
        expect(b.takeout()).toBe("late");
        expect(a.sees(...T20)).toBe("changed");
        // The visit has a dart now, so a total is refused as before.
        g.phone.send({ type: "visit", id: "v", visit: { total: 60, darts: 3 } });
        expect(g.phone.errors().at(-1)).toMatchObject({ code: "invalid-visit" });
        expect(b.sees(...T20)).toBe("merged");
        expect(g.turn()).toBe("T20");
      });
    });
  }

  describe("during a swap: one camera reported a false tip and the real dart at once", () => {
    const swapping = () => {
      const g = start();
      g.a.sees(-30, -110);
      expect(g.a.sees(...T20)).toBe("held");
      expect(g.turn()).toBe("S11 S5");
      g.clock.now += 300;
      return g;
    };

    it("someone corrects the false one to the real one", () => {
      const g = swapping();
      g.correct(1, "T20");
      expect(g.b.sees(...T20)).toBe("merged");
      expect(g.turn()).toBe("S11 T20");
    });

    it("someone taps the real one", () => {
      const g = swapping();
      g.tap("T20");
      expect(g.b.sees(...T20)).toBe("merged");
      expect(g.turn()).toBe("S11 S5 T20");
    });

    it("someone undoes the false one: the real one still counts when confirmed", () => {
      const g = swapping();
      g.undo();
      expect(g.b.sees(...T20)).toBe("changed");
      expect(g.turn()).toBe("S11 T20");
    });

    it("someone corrects the false one to something else: the cameras leave it alone", () => {
      const g = swapping();
      g.correct(1, "D3");
      g.b.sees(...T20);
      expect(g.turn()).toBe("S11 D3 T20");
    });

    it("someone presses Next", () => {
      const g = swapping();
      g.next();
      expect(g.b.sees(...T20)).toBe("late");
      expect(g.turn(-2)).toBe("S11 S5 MISS");
      expect(g.turn()).toBe("");
    });
  });

  describe("one new dart each, 20 mm apart", () => {
    const joined = () => {
      const g = start();
      g.a.sees(0, -102, 0.9);
      g.clock.now += 300;
      expect(g.b.sees(20, -102, 0.7)).toBe("merged");
      return { ...g, c: g.camera("c") };
    };

    it("undone: a third camera doesn't bring either reading back", () => {
      const g = joined();
      g.undo();
      expect(g.c.sees(21, -102)).toBe("merged");
      expect(g.turn()).toBe("S11");
    });

    it("corrected: a third camera doesn't swap it", () => {
      const g = joined();
      g.correct(1, "D3");
      expect(g.c.sees(21, -102)).toBe("merged");
      expect(g.turn()).toBe("S11 D3");
    });

    it("undone before the second camera's reading arrives", () => {
      const g = start();
      g.a.sees(0, -102, 0.7);
      g.undo();
      g.clock.now += 300;
      expect(g.b.sees(20, -102, 0.95)).toBe("merged");
      expect(g.turn()).toBe("S11");
    });
  });

  /** In X01 with a low score a win or a bust ends a turn early, also one that a camera's correction makes. */
  it.each([
    { pace: 1200, games: 150, kind: "cricket" as const, players: ["Ann", "Bob"] },
    {
      pace: 600,
      games: 400,
      kind: "x01" as const,
      players: ["Ann", "Bob"],
      startScore: 40,
      outMode: "straight" as const,
    },
  ])(
    "never changes what a person did, whatever the cameras send: $kind",
    ({ pace, games, ...config }) => {
      let seed = 11;
      const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
      let reports = 0;
      for (let game = 0; game < games; game++) {
        const g = setup(config);
        const cameras = ["a", "b", "c"].map((id) => g.camera(id));
        /** Darts of the current turn that a person entered or changed. */
        let hand = new Set<number>();
        const spots = Array.from({ length: 5 }, () => [random() * 80 - 40, random() * 80 - 140] as const);
        const darts = () => g.phone.lastState().game!.turns.at(-1) as { segment: Segment }[];
        for (let step = 0; step < 40; step++) {
          g.clock.now += random() * pace;
          const n = darts().length;
          const action = random();
          if (action < 0.72) {
            const before = structuredClone(g.phone.lastState().game!);
            const [x, y] = pick(spots);
            const off = () => (random() - 0.5) * (random() < 0.3 ? 45 : 8);
            pick(cameras).sees(x + off(), y + off(), 0.3 + random() * 0.7);
            reports++;
            const after = g.phone.lastState().game!;
            expect(after.summary.turnIndex).toBe(before.summary.turnIndex);
            expect(after.turns.slice(0, -1)).toEqual(before.turns.slice(0, -1));
            for (const i of hand) expect(darts()[i]).toEqual((before.turns.at(-1) as unknown[])[i]);
            if (config.kind === "cricket") expect(darts().length).toBeGreaterThanOrEqual(n);
          } else if (action < 0.8) {
            g.tap(segmentAt(...pick(spots)));
            if (darts().length > n) hand.add(n);
          } else if (action < 0.87 && n > 0) {
            const i = Math.floor(random() * n);
            hand.add(i);
            g.correct(i, segmentAt(...pick(spots)));
            // That can end the turn earlier.
            hand = new Set([...hand].filter((k) => k < darts().length));
          } else if (action < 0.93 && n > 0) {
            hand.delete(n - 1);
            g.undo();
          } else if (action > 0.97) {
            hand = new Set();
            g.next();
          }
        }
      }
      expect(reports).toBeGreaterThan(3000);
      // Alone it takes a second or two, but not on a computer that is busy with other tests.
    },
    20_000,
  );
});

describe("joining, leaving and coming back", () => {
  it("counts nothing twice when a camera page is reloaded with darts in the board", () => {
    const g = setup();
    const a = g.camera("a");
    a.sees(...T20);
    a.sees(...D3);
    a.restart();
    expect([a.sees(...T20), a.sees(...D3)]).toEqual(["merged", "merged"]);
    expect(a.sees(...S11)).toBe("changed");
    expect(g.turn()).toBe("T20 D3 S11");
  });

  it("adds the right one of two close darts when a reloaded page reports the new one first", () => {
    const g = setup();
    const a = g.camera("a");
    a.sees(0, -102);
    a.restart();
    // Close enough to be the first dart, until that one is reported too.
    expect(a.sees(8, -109)).toBe("merged");
    expect(a.sees(1, -102)).toBe("changed");
    expect(g.turn()).toBe("T20 S20");
  });

  it("knows a camera's darts again after a reconnect", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    b.sees(...T20);
    b.leave();
    b.rejoin();
    // Close to the first dart: new for a camera that had already reported that one.
    g.clock.now += 3000;
    expect(b.sees(6, -102)).toBe("changed");
    expect(g.turn()).toBe("T20 T20");
  });

  it("matches queued darts of the current visit and ignores those of visits that are over", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    const first = b.at();
    b.leave();
    a.sees(...T20);
    a.takeout();
    a.sees(...D3);
    b.rejoin();
    expect(b.sees(...T20, 0.9, first)).toBe("late");
    expect(b.takeout()).toBe("late");
    expect(b.sees(...D3)).toBe("merged");
    expect(g.turn(-2)).toBe("T20 MISS MISS");
    expect(g.turn()).toBe("D3");
    expect(g.player()).toBe(1);
  });

  it("lets a queue that started too late confirm darts, not add them", () => {
    const g = setup();
    const c = g.camera("raw");
    const game = c.at().game;
    g.next();
    const send = (op: string, visit: number, turn: number, [x, y]: readonly [number, number], after?: string) => {
      c.send({
        type: "throw",
        op,
        source: "knurl-onnx",
        dart: { segment: segmentAt(x, y), x, y },
        view: { id: "q", visit },
        expect: { game, turn, darts: 0, ...(after && { after }) },
      });
      return c.inbox.at(-1);
    };
    g.tap("D3");
    expect(send("q1", 0, 0, T20)).toMatchObject({ type: "ack", result: "late" });
    expect(send("q2", 1, 1, D3, "q1")).toMatchObject({ type: "ack", result: "merged" });
    expect(send("q3", 1, 1, S11, "q1")).toMatchObject({ type: "ack", result: "late" });
    expect(g.turn()).toBe("D3");
    // Sent again after a lost connection: answered, not looked at again.
    expect(send("q1", 0, 0, T20)).toEqual({ type: "ack", op: "q1" });
  });

  it("knows where a corrected dart was, also right after a server restart", () => {
    const g = setup();
    const a = g.camera("a");
    a.sees(...T20);
    g.clock.now += 1000;
    g.restartServer();
    g.correct(0, "S5");
    a.restart();
    expect(a.sees(...T20)).toBe("merged");
    expect(g.turn()).toBe("S5");
  });

  it("starts afresh with a new game", () => {
    const g = setup();
    const a = g.camera("a");
    a.sees(...T20);
    g.phone.send({ type: "game.start", config: x01() });
    // The darts of the old game come out.
    expect(a.takeout()).toBe("late");
    expect(g.player()).toBe(0);
    expect(a.sees(...T20)).toBe("changed");
    expect(g.turn()).toBe("T20");
  });

  it("goes on in a new game with darts of the old one still in the board, for both phones", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.sees(...T20);
    g.clock.now += 3000;
    g.phone.send({ type: "game.start", config: x01() });
    expect(a.sees(...D3)).toBe("changed");
    expect(b.sees(...D3)).toBe("merged");
    g.clock.now += 3000;
    // Hidden from the other one.
    expect(b.sees(...S11)).toBe("changed");
    expect(g.turn()).toBe("D3 S11");
    // What was made for the old game still counts for nothing.
    expect(b.sees(60, 60, 0.9, { game: "old", turn: 0, darts: 1 })).toBe("late");
    expect(a.takeout()).toBe("changed");
    expect(b.takeout()).toBe("late");
    expect(g.player()).toBe(1);
  });

  it("goes on in a new game after some turns of the old one, for both phones", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.sees(...T20);
    for (const c of [a, b]) c.takeout();
    for (const c of [a, b]) c.sees(...D3);
    expect(g.player()).toBe(1);
    g.clock.now += 3000;
    g.phone.send({ type: "game.start", config: x01() });
    // Without a takeout, so for the cameras it is still the same visit.
    expect(a.sees(...S11)).toBe("changed");
    expect(b.sees(...S11)).toBe("merged");
    expect(g.turn()).toBe("S11");
    expect(g.player()).toBe(0);
  });

  it("ignores darts after a bust or a win, without an error on the camera", () => {
    const g = setup({ kind: "x01", players: ["Ann", "Bob"], startScore: 40 });
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    expect(b.sees(...T20)).toBe("merged");
    expect(b.sees(...D3)).toBe("late");
    a.takeout();
    b.takeout();
    expect(b.sees(0, -165)).toBe("changed");
    expect(g.phone.lastState().game?.summary.finished).toBe(true);
    expect(a.sees(...D3)).toBe("late");
    expect(a.takeout()).toBe("late");
    expect([...a.errors(), ...b.errors()]).toEqual([]);
  });
});

describe("a takeout of darts from an earlier turn", () => {
  for (const other of ["no other camera", "another camera that sees the board"])
    it(`ends only a complete turn, with ${other}`, () => {
      const g = setup();
      const [camera, second] = [g.camera("a"), g.camera("b")];
      const isWatching = () => other !== "no other camera" && second.status("watching");
      isWatching();
      g.next();
      for (const darts of [0, 1, 2]) {
        if (darts > 0) g.tap("S5");
        expect(camera.takeout({ over: true })).toBe("late");
        // Nor a little later.
        g.clock.now += 10_000;
        isWatching();
        camera.status("watching");
        expect([g.player(), g.turn()]).toEqual([1, Array(darts).fill("S5").join(" ")]);
      }
      g.tap("S5");
      expect(camera.takeout({ over: true })).toBe("changed");
      expect(g.player()).toBe(0);
    });

  it("leaves a tapped dart in the board: the camera can still see it, and then it counts once", () => {
    const g = setup();
    const camera = g.camera("a");
    g.next();
    g.tap("T20");
    camera.takeout({ over: true });
    g.clock.now += 5000;
    expect(camera.sees(...T20)).toBe("merged");
    expect(camera.sees(...D3)).toBe("changed");
    expect(g.turn()).toBe("T20 D3");
    expect(camera.takeout()).toBe("changed");
    expect(g.player()).toBe(0);
  });
});

describe("a camera that asks whether the darts are out", () => {
  type Spot = readonly [number, number];
  type Setup = ReturnType<typeof setup>;
  type Cam = ReturnType<Setup["camera"]>;
  type Ask = { asksDartsOut?: boolean; doubtsDartsOut?: boolean; seq?: number };
  /** As the camera page does: with the last state that it had when it began to ask. */
  const ask = (c: Cam, more: Ask = { asksDartsOut: true, seq: c.lastState().seq }, status = "watching" as const) =>
    c.send({ type: "camera.status", status, view: c.id, ...more });
  /** Two darts in the score that one camera saw, and then it isn't sure any more. */
  const asked = (config?: Parameters<typeof setup>[0], options?: Parameters<typeof setup>[1]) => {
    const g = setup(config, options);
    const a = g.camera("a");
    a.status("watching");
    const spots: Spot[] = [T20, D3];
    for (const spot of spots) a.sees(...spot);
    ask(a);
    return { g, a, told: () => g.phone.lastState().dartsOut };
  };

  it("is told to everyone once, also to who joins later, and changes nothing else", () => {
    const { g, a, told } = asked();
    expect(told()).toBe(0);
    expect(g.turn()).toBe("T20 D3");
    expect(g.camera("b").lastState().dartsOut).toBe(0);
    const messages = g.phone.inbox.length;
    ask(a);
    expect(g.phone.inbox.length).toBe(messages);
  });

  it.each<[string, (g: Setup, a: Cam) => void]>([
    ["a dart that a camera sees", (_, a) => a.sees(...S11)],
    ["a dart that someone taps", (g) => g.tap("S5")],
    ["Next", (g) => g.next()],
    ["Darts out on a camera page", (_, a) => a.send({ type: "takeout", source: "manual" })],
    ["an undo", (g) => g.undo()],
    ["a new game", (g) => g.phone.send({ type: "game.start", config: x01() })],
    ["the camera, which no longer asks", (_, a) => ask(a, {})],
    ["the camera, which has lost the board", (_, a) => a.status("no-board")],
    ["the camera, which leaves", (_, a) => a.leave()],
    ["the camera, which sees them come out", (_, a) => void a.takeout()],
  ])("goes at once at %s", (_, happens) => {
    const { g, a, told } = asked();
    expect(told()).toBe(0);
    happens(g, a);
    expect(told()).toBeUndefined();
  });

  it("isn't asked of an entered total, and goes when a camera has said nothing for a while", () => {
    const total = asked();
    total.g.undo();
    total.g.undo();
    total.g.phone.send({ type: "visit", visit: { total: 60, darts: 3 } });
    ask(total.a, {});
    ask(total.a);
    expect(total.told()).toBeUndefined();
    const silent = asked();
    silent.g.clock.now += 8001;
    silent.g.phone.send({ type: "ping" });
    expect(silent.told()).toBeUndefined();
  });

  it("never shows in a later turn, or once the darts have changed, until the camera begins again", () => {
    const { g, a, told } = asked();
    const old = a.lastState().seq;
    /** It repeats that every few seconds, until it knows better. */
    const repeats = () => {
      for (const more of [{ asksDartsOut: true, seq: old }, { asksDartsOut: true }]) {
        ask(a, more);
        expect(told()).toBeUndefined();
      }
    };
    g.next();
    repeats();
    a.takeout();
    a.sees(...S11);
    repeats();
    a.sees(...D3);
    repeats();
    ask(a, {});
    ask(a);
    expect(told()).toBe(1);
    // Back where it was: that is no reason to show it again.
    g.tap("S5");
    g.undo();
    repeats();
  });

  it("never shows in the next game, however much that looks like this one", () => {
    const { g, a, told } = asked();
    g.phone.send({ type: "game.start", config: x01() });
    for (const segment of ["T20", "D3"] as const) g.tap(segment);
    ask(a, { asksDartsOut: true });
    expect(told()).toBeUndefined();
  });

  it("isn't taken for the next turn when it comes late, over a slow connection", () => {
    const g = setup();
    const a = g.camera("a");
    a.status("watching");
    a.sees(...T20);
    const { seq } = a.lastState();
    g.next();
    g.tap("S5");
    ask(a, { asksDartsOut: true, seq });
    expect(g.phone.lastState().dartsOut).toBeUndefined();
  });

  it("still counts when someone corrected a dart while it was on its way", () => {
    const g = setup();
    const a = g.camera("a");
    a.status("watching");
    a.sees(...T20);
    const { seq } = a.lastState();
    g.correct(0, "S20");
    ask(a, { asksDartsOut: true, seq });
    expect(g.phone.lastState().dartsOut).toBe(0);
  });

  it("isn't asked without darts in the turn", () => {
    const g = setup();
    const a = g.camera("a");
    ask(a);
    expect(g.phone.lastState().dartsOut).toBeUndefined();
  });

  it("tells the room which camera asks, once for each change", () => {
    const { g, a } = asked();
    const lists = () => g.phone.inbox.flatMap((m) => (m.type === "members" ? [m.members] : []));
    const camera = () =>
      lists()
        .at(-1)!
        .find((m) => m.role === "camera")!.camera;
    expect(camera()).toEqual({ status: "watching", asksDartsOut: true });
    const n = lists().length;
    ask(a);
    expect(lists()).toHaveLength(n);
    ask(a, {});
    expect(camera()).toEqual({ status: "watching" });
  });

  it("tells the room which camera isn't sure where the 20 is, once for each change", () => {
    const g = setup();
    const a = g.camera("a");
    const lists = () => g.phone.inbox.flatMap((m) => (m.type === "members" ? [m.members] : []));
    const camera = () =>
      lists()
        .at(-1)!
        .find((m) => m.role === "camera")!.camera;
    const say = (more: object) => a.send({ type: "camera.status", status: "starting", view: a.id, ...more });
    say({ doubtsTwenty: true });
    expect(camera()).toEqual({ status: "starting", doubtsTwenty: true });
    const n = lists().length;
    say({ doubtsTwenty: true });
    expect(lists()).toHaveLength(n);
    // And in which turn it counts nothing more.
    say({ leavesTurn: 0 });
    expect(camera()).toEqual({ status: "starting", leavesTurn: 0 });
    // Or that it left out a dart.
    say({ status: "watching", missesDart: 0 });
    expect(camera()).toEqual({ status: "watching", missesDart: 0 });
    say({ status: "watching", missesDart: 1 });
    expect(camera()).toEqual({ status: "watching", missesDart: 1 });
    // Or that it keeps seeing something in the board.
    say({ asksEmpty: true });
    expect(camera()).toEqual({ status: "starting", asksEmpty: true });
    const asked = lists().length;
    say({ asksEmpty: true });
    expect(lists()).toHaveLength(asked);
    // Nothing of that is left when it stops.
    say({ status: "off", asksEmpty: true });
    expect(camera()).toBeUndefined();
    say({});
    expect(camera()).toEqual({ status: "starting" });
  });

  it("asks nothing when another camera may still see the darts, and holds up none that sees them come out", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    const spots: Spot[] = [T20, D3];
    for (const c of [a, b]) c.status("watching");
    for (const spot of spots) for (const c of [a, b]) c.sees(...spot);
    ask(a);
    expect(g.phone.lastState().dartsOut).toBeUndefined();
    // Neither is sure.
    ask(b);
    expect(g.phone.lastState().dartsOut).toBe(0);
    // The other one is, after all: the turn ends at once, also with two darts.
    ask(b, {});
    expect(g.phone.lastState().dartsOut).toBeUndefined();
    b.takeout();
    expect(g.player()).toBe(1);
    expect(g.phone.lastState().dartsOut).toBeUndefined();
  });

  describe("and doubts it for a few seconds before that", () => {
    const DOUBTS = { doubtsDartsOut: true };
    /** Two cameras that both saw one dart. */
    const pair = () => {
      const g = setup();
      const [a, b] = [g.camera("a"), g.camera("b")];
      for (const c of [a, b]) c.status("watching");
      for (const c of [a, b]) c.sees(...T20);
      return { g, a, b };
    };
    /** The other camera sees them come out, and this one still holds that up. */
    const waits = ({ g, b }: Pick<ReturnType<typeof pair>, "g" | "b">) => {
      const player = g.player();
      b.takeout();
      expect(g.player()).toBe(player);
    };

    it("doesn't hold up a camera that sees them come out, and says nothing to people", () => {
      const { g, a, b } = pair();
      const messages = g.phone.inbox.length;
      ask(a, DOUBTS);
      expect(g.phone.inbox).toHaveLength(messages);
      b.takeout();
      expect(g.player()).toBe(1);
      // What the quick next player throws is theirs, for both cameras.
      b.sees(...S11);
      a.takeout();
      a.sees(...S11);
      expect(g.player()).toBe(1);
      expect(g.turn()).toBe("S11");
    });

    it.each([DOUBTS, { asksDartsOut: true }])("ends a takeout that waits for it at once: %o", (says) => {
      const two = pair();
      waits(two);
      ask(two.a, says);
      expect(two.g.player()).toBe(1);
    });

    it("holds it up again once it sees the darts", () => {
      const two = pair();
      ask(two.a, DOUBTS);
      ask(two.a, {});
      waits(two);
      two.g.clock.now += 5000;
      two.a.status("watching");
      expect(two.g.player()).toBe(1);
    });

    it("holds it up again at a dart that it sees, before its next status", () => {
      const same = pair();
      ask(same.a, DOUBTS);
      same.g.clock.now += 2000;
      for (const c of [same.a, same.b]) c.sees(...D3);
      waits(same);
      const next = pair();
      ask(next.a, DOUBTS);
      next.g.next();
      for (const c of [next.a, next.b]) c.visitOver();
      next.g.clock.now += 5000;
      for (const c of [next.a, next.b]) c.sees(...S11);
      expect(next.g.turn()).toBe("S11");
      waits(next);
    });

    it("leaves the turn alone while both doubt, until one of them is sure or asks", () => {
      const { g, a, b } = pair();
      for (const c of [a, b]) ask(c, DOUBTS);
      g.clock.now += 5000;
      for (const c of [a, b]) ask(c, DOUBTS);
      expect(g.player()).toBe(0);
      expect(g.phone.lastState().dartsOut).toBeUndefined();
      for (const c of [a, b]) ask(c, { ...DOUBTS, asksDartsOut: true });
      expect(g.phone.lastState().dartsOut).toBe(0);
      ask(b, {});
      b.takeout();
      expect(g.player()).toBe(1);
      expect(g.phone.lastState().dartsOut).toBeUndefined();
    });

    it("isn't forgotten, or kept, when it loses its connection", () => {
      const gone = pair();
      ask(gone.a, DOUBTS);
      gone.a.leave();
      gone.b.takeout();
      expect(gone.g.player()).toBe(1);
      const back = pair();
      ask(back.a, DOUBTS);
      back.a.leave();
      back.a.rejoin();
      ask(back.a, DOUBTS);
      back.b.takeout();
      expect(back.g.player()).toBe(1);
      const sees = pair();
      ask(sees.a, DOUBTS);
      sees.a.leave();
      sees.a.rejoin();
      ask(sees.a, {});
      waits(sees);
    });
  });

  it("isn't told after a leg or a match, which have a screen of their own", () => {
    for (const legs of [1, 2]) {
      const { told, g } = asked({ kind: "x01", players: ["Ann"], startScore: 66, legs });
      expect(g.phone.lastState().game!.summary.legWinner).toBe(0);
      expect(told()).toBeUndefined();
    }
  });

  it("isn't told on a test evening: people score then", () => {
    let on = false;
    const tests = {
      state: () => (on ? ("on" as const) : null),
      turn: () => true,
      gameStarted: () => {},
      isTest: () => on,
    };
    const { g, a, told } = asked(undefined, { testEvenings: tests });
    expect(told()).toBe(0);
    on = true;
    ask(a);
    expect(told()).toBeUndefined();
    expect(g.turn()).toBe("T20 D3");
  });

  it("also asks after a bust, and stays when someone corrects a dart", () => {
    const bust = asked({ kind: "x01", players: ["Ann", "Bob"], startScore: 62 });
    expect(bust.g.phone.lastState().game!.summary.turnClosed).toBe(true);
    expect(bust.told()).toBe(0);
    const { g, told } = asked();
    g.correct(0, "S20");
    expect(told()).toBe(0);
  });
});

describe("a fourth dart in a visit", () => {
  type Spot = readonly [number, number];
  /** Two cameras in a game, that both see these darts. */
  const seen = (spots: readonly Spot[], config?: Parameters<typeof setup>[0]) => {
    const g = setup(config);
    const [a, b] = [g.camera("a"), g.camera("b")];
    const both = (spot: Spot) => {
      // They repeat it every few seconds, or the server takes them for gone.
      for (const c of [a, b]) c.status("watching");
      for (const c of [a, b]) c.sees(...spot);
      g.clock.now += 3000;
    };
    spots.forEach(both);
    return { g, a, b, both };
  };
  const four = () => {
    const { g, a, b } = seen([T20, D3, S11]);
    return { g, a, b, told: () => g.phone.lastState().fourthDart };
  };

  it("is told to everyone, also after the turn, until the next one has a dart", () => {
    const { g, a, b, told } = four();
    expect(told()).toBeUndefined();
    const before = g.phone.lastState().seq;
    a.sees(60, 60);
    expect(told()).toBe(0);
    expect(g.phone.lastState().seq).toBeGreaterThan(before);
    expect(g.turn()).toBe("T20 D3 S11");
    // Told once, and also to who joins later.
    const messages = g.phone.inbox.length;
    expect(b.sees(60, 60)).toBe("held");
    expect(g.phone.inbox).toHaveLength(messages);
    expect(g.camera("c").lastState().fourthDart).toBe(0);
    for (const c of [a, b]) c.takeout();
    expect([g.player(), told()]).toEqual([1, 0]);
    a.sees(...T20);
    expect(told()).toBeUndefined();
  });

  it("isn't told when a person changed a dart of that visit, before or after it", () => {
    for (const touch of [
      (g: ReturnType<typeof setup>) => g.correct(2, "S8"),
      (g: ReturnType<typeof setup>) => g.undo(),
    ]) {
      const { g, a, told } = four();
      a.sees(60, 60);
      expect(told()).toBe(0);
      touch(g);
      expect(told()).toBeUndefined();
      const first = four();
      touch(first.g);
      if (first.g.turn().split(" ").length < 3) first.g.tap("S11");
      first.a.sees(60, 60);
      expect(first.told()).toBeUndefined();
    }
    const { g, both } = seen([]);
    g.tap("S8");
    for (const spot of [T20, D3, S11]) both(spot);
    expect(g.turn()).toBe("S8 T20 D3");
    expect(g.phone.lastState().fourthDart).toBeUndefined();
  });

  it("goes when someone corrects a dart of that visit after it, or enters the next one as a total", () => {
    const last = four();
    last.a.sees(60, 60);
    last.g.next();
    expect(last.told()).toBe(0);
    last.g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" } });
    expect(last.told()).toBeUndefined();
    const total = four();
    total.a.sees(60, 60);
    total.g.next();
    total.g.phone.send({ type: "visit", visit: { total: 60, darts: 3 } });
    expect(total.told()).toBeUndefined();
    const again = four();
    again.a.sees(60, 60);
    again.g.phone.send({ type: "game.start", config: x01() });
    expect(again.told()).toBeUndefined();
  });

  it("goes when the cameras turn out to agree on three", () => {
    const { g, a, b } = seen([T20, D3]);
    // One camera sees something else just before the dart, and only the other one sees the dart itself at first.
    expect(a.sees(60, 60)).toBe("changed");
    g.clock.now += 200;
    b.sees(...S11);
    expect(g.phone.lastState().fourthDart).toBe(0);
    g.clock.now += 200;
    a.sees(...S11);
    expect(g.turn()).toBe("T20 D3 S11");
    expect(g.phone.lastState().fourthDart).toBeUndefined();
  });

  it("is told after a leg, but not after the match: there are no darts to correct then", () => {
    const score = 60 + 6 + 40;
    const win = (legs: number) => {
      const { g, a } = seen([T20, D3, [0, -165]], { kind: "x01", players: ["Ann"], startScore: score, legs });
      a.sees(60, 60);
      return [g.phone.lastState().game!.summary.finished, g.phone.lastState().fourthDart];
    };
    expect(win(2)).toEqual([false, 0]);
    expect(win(1)).toEqual([true, undefined]);
  });

  it("isn't told by a camera that is alone", () => {
    const g = setup();
    const a = g.camera("a");
    a.status("watching");
    for (const spot of [T20, D3, S11, [60, 60]] as Spot[]) {
      a.status("watching");
      a.sees(...spot);
      g.clock.now += 3000;
    }
    expect(g.phone.lastState().fourthDart).toBeUndefined();
  });
});

describe("a new game right after the last dart of the old one", () => {
  const D20 = [0, -165] as const;
  const short = { kind: "x01" as const, players: ["Ann", "Bob"], startScore: 40 };
  const start = (end: (g: ReturnType<typeof setup>, a: ReturnType<ReturnType<typeof setup>["camera"]>) => void) => {
    const g = setup(short);
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.status("watching");
    end(g, a);
    expect(g.phone.lastState().game!.summary.finished).toBe(true);
    g.clock.now += 300;
    g.phone.send({ type: "game.start", config: short });
    g.clock.now += 300;
    return { g, a, b };
  };

  it("doesn't count that dart when the other camera only sees it then", () => {
    const { g, a, b } = start((_, first) => first.sees(...D20));
    expect(b.sees(3, -163)).toBe("late");
    expect(g.turn()).toBe("");
    for (const c of [b, a]) c.takeout();
    expect(g.player()).toBe(0);
    // A new one in the same place, thrown quickly.
    g.clock.now += 2000;
    expect(b.sees(...D20)).toBe("changed");
    expect(a.sees(...D20)).toBe("merged");
    expect(g.turn()).toBe("D20");
  });

  it("doesn't count one that someone tapped before the camera saw it", () => {
    const { g, a } = start((game) => game.tap("D20"));
    expect(a.sees(...D20)).toBe("late");
    expect(g.turn()).toBe("");
  });

  it("counts a new one that lands beside it", () => {
    const { g, a, b } = start((_, first) => first.sees(...D20));
    // This camera reported the old one, so it knows them apart.
    expect(a.sees(8, -163)).toBe("changed");
    expect(g.turn()).toBe("D20");
    // The other one reports both.
    expect(b.sees(...D20)).toBe("late");
    expect(b.sees(8, -163)).toBe("merged");
    expect(g.turn()).toBe("D20");
  });

  it("counts a new one in the place of a tapped one that the camera only reported for the old game", () => {
    for (const cameras of [1, 2]) {
      const g = setup(short);
      const [a] = Array.from({ length: cameras }, (_, i) => g.camera(`c${i}`));
      const old = a!.at();
      g.tap("D20");
      g.phone.send({ type: "game.start", config: short });
      g.clock.now += 300;
      // It crossed the start of the new game.
      expect(a!.sees(...D20, 0.9, old)).toBe("late");
      a!.takeout();
      g.clock.now += 2000;
      expect(a!.sees(4, -164)).toBe("changed");
      expect(g.turn()).toBe("D20");
    }
  });

  it("doesn't count it again after a false takeout, while the other camera still sees it", () => {
    const again = (bothOut: boolean) => {
      const { g, a, b } = start((_, first) => first.sees(...D20));
      expect(b.sees(...D20)).toBe("late");
      if (bothOut) b.takeout();
      a.takeout();
      const answer = a.sees(...D20);
      return [answer, g.turn()];
    };
    expect(again(false)).toEqual(["late", ""]);
    expect(again(true)).toEqual(["changed", "D20"]);
  });

  it("only takes a dart for an old one in the first 5 seconds", () => {
    const { g, b } = start((_, first) => first.sees(...D20));
    g.clock.now += 5000;
    expect(b.sees(...D20)).toBe("changed");
    expect(g.turn()).toBe("D20");
  });
});

describe("a phone that was offline", () => {
  /** Ann has an S11 that every camera saw; then `a` loses its connection. The others don't see what comes next. */
  const start = (cameras: number, options?: { old: boolean }) => {
    const g = setup();
    const a = g.camera("a", options);
    const b = cameras > 1 ? g.camera("b") : undefined;
    a.sees(...S11);
    b?.sees(...S11);
    g.clock.now += 5000;
    a.goOffline();
    return { ...g, a };
  };

  describe.each([1, 2])("%i camera(s)", (cameras) => {
    it("has its darts counted and its takeout ends the visit when nobody touched it", () => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.a.sees(...D3);
      g.a.takeout();
      g.clock.now += 5000;
      expect(g.a.comeBack()).toEqual(["changed", "changed", "changed"]);
      expect(g.turn(-2)).toBe("S11 T20 D3");
      expect(g.player()).toBe(1);
    });

    it.each<[string, (g: ReturnType<typeof start>) => void, string]>([
      ["tapped a dart, in another segment", (g) => g.tap("S20"), "S11 S20"],
      ["corrected a dart", (g) => g.correct(0, "S8"), "S8"],
      ["undid a dart", (g) => g.undo(), ""],
      ["undid a dart and tapped another", (g) => (g.undo(), g.tap("S8")), "S8"],
    ])("adds nothing after someone %s, and doesn't end the visit", (_, touch, turn) => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.a.takeout();
      g.clock.now += 5000;
      touch(g);
      // Also right after it: the darts were made long before.
      expect(g.a.comeBack()).toEqual(["late", "late"]);
      expect(g.turn()).toBe(turn);
      expect(g.player()).toBe(0);
      expect(g.a.errors()).toEqual([]);
      // It isn't stuck: after Next its darts count for the next player.
      g.next();
      expect(g.a.sees(...D3)).toBe("changed");
      g.clock.now += 3000;
      expect(g.a.sees(...T20)).toBe("changed");
      expect(g.turn()).toBe("D3 T20");
      expect(g.a.takeout()).toBe("changed");
      expect(g.player()).toBe(0);
    });

    it.each<[string, (g: ReturnType<typeof start>) => void]>([
      ["a tap", (g) => g.tap("S20")],
      ["an undo", (g) => g.undo()],
    ])("isn't stuck after %s either when it sees the next dart before someone presses Next", (_, touch) => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.a.takeout();
      touch(g);
      g.a.comeBack();
      g.clock.now += 5000;
      g.a.sees(...D3);
      g.next();
      expect(g.a.sees(...S11)).toBe("changed");
      expect(g.turn()).toBe("S11");
      expect(g.a.takeout()).toBe("changed");
      expect(g.player()).toBe(0);
    });

    it("confirms what someone tapped, over two visits, and then ends the last one", () => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.a.takeout();
      g.a.sees(...D3);
      g.a.takeout();
      g.tap("T20");
      g.next();
      g.tap("D3");
      g.clock.now += 5000;
      // Behind a takeout that was refused, its next one says nothing if there is another camera to see it.
      expect(g.a.comeBack()).toEqual(["late", "late", "merged", cameras > 1 ? "late" : "changed"]);
      if (cameras > 1) g.next();
      expect(g.turn(-2)).toBe("D3 MISS MISS");
      expect(g.turn(-3)).toBe("S11 T20 MISS");
      expect(g.player()).toBe(0);
    });

    it("counts what it sees once it is back, also right after a refused dart", () => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.tap("S20");
      g.a.comeBack();
      expect(g.a.sees(...D3)).toBe("changed");
      expect(g.turn()).toBe("S11 S20 D3");
    });

    it("ends a complete visit: there is no dart missing", () => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.a.sees(...D3);
      g.a.takeout();
      g.tap("S20");
      g.tap("D3");
      g.clock.now += 5000;
      expect(g.a.comeBack()).toEqual(["late", "merged", "changed"]);
      expect(g.turn(-2)).toBe("S11 S20 D3");
      expect(g.player()).toBe(1);
    });

    it("ends a visit that someone completed after its dart was turned away", () => {
      const g = start(cameras);
      g.a.sees(...T20);
      g.a.takeout();
      g.tap("S20");
      g.clock.now += 5000;
      expect(g.a.comeBack(() => g.tap("D3"))).toEqual(["late", "changed"]);
      expect(g.turn(-2)).toBe("S11 S20 D3");
      expect(g.player()).toBe(1);
    });

    it("counts a dart it saw after someone tapped one on that phone itself", () => {
      const g = start(cameras);
      g.a.tap("S20");
      g.a.sees(...T20);
      g.clock.now += 5000;
      expect(g.a.comeBack()).toEqual(["changed", "changed"]);
      expect(g.turn()).toBe("S11 S20 T20");
    });

    it("scores as before when it doesn't send `view.seq`", () => {
      const g = start(cameras, { old: true });
      g.a.sees(...T20);
      g.tap("S20");
      g.clock.now += 5000;
      expect(g.a.comeBack()).toEqual(["changed"]);
      expect(g.turn()).toBe("S11 S20 T20");
    });

    it("loses no dart that only crosses a tap, while it is connected", () => {
      const g = setup();
      const a = g.camera("a");
      if (cameras > 1) g.camera("b").sees(...S11);
      a.sees(...S11);
      g.clock.now += 5000;
      const { seq } = a.lastState();
      const live = (dart: number, [x, y]: readonly [number, number]) => {
        const view = { id: "a", visit: 0, dart, seq };
        a.send({ type: "throw", op: `x${dart}`, source: "knurl-onnx", dart: { segment: segmentAt(x, y), x, y }, view });
        return a.inbox.at(-1);
      };
      g.tap("S20");
      g.clock.now += 300;
      expect(live(2, T20)).toMatchObject({ type: "state" });
      expect(g.turn()).toBe("S11 S20 T20");
      g.undo();
      // It has been silent for longer than a message takes: someone may have tapped this very dart.
      g.clock.now += 5000;
      expect(live(3, D3)).toMatchObject({ type: "ack", result: "late" });
      expect(g.turn()).toBe("S11 S20");
    });
  });

  it("counts a new dart right behind its queue", () => {
    const g = start(2);
    g.a.sees(...T20);
    g.a.comeBack();
    g.clock.now += 300;
    expect(g.a.sees(...D3)).toBe("changed");
    expect(g.turn()).toBe("S11 T20 D3");
  });

  it("keeps a queued dart apart from another one that lands near it just then", () => {
    const g = start(2);
    g.a.sees(0, -102);
    g.clock.now += 5000;
    const c = g.camera("c");
    c.sees(...S11);
    g.clock.now += 3000;
    // 20 mm away, and seen by the other camera at the moment the queue arrives.
    c.sees(20, -100);
    expect(g.a.comeBack()).toEqual(["changed"]);
    expect(g.turn()).toBe("S11 T1 T20");
  });

  it.each([
    ["the server restarted", (g: ReturnType<typeof start>) => g.restartServer()],
    ["someone undid a false takeout", () => undefined],
  ])("doesn't add a dart again that the other phone reported before %s", (what, happens) => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...S11);
    b.sees(...S11);
    a.takeout();
    b.takeout();
    a.goOffline();
    a.sees(...T20);
    b.sees(...T20);
    if (what.includes("takeout")) {
      b.takeout();
      g.undo();
    }
    g.clock.now += 1000;
    happens({ ...g, a });
    b.leave();
    expect(a.comeBack()).toEqual(["merged"]);
    expect(g.turn()).toBe("T20");
  });

  it("knows after a server restart which of its queued darts the other phone reported", () => {
    const g = start(2);
    const c = g.camera("c");
    g.a.sees(...T20);
    c.sees(...S11);
    g.clock.now += 3000;
    expect(c.sees(...T20)).toBe("changed");
    c.leave();
    g.a.sees(...D3);
    g.clock.now += 1000;
    g.restartServer();
    expect(g.a.comeBack()).toEqual(["merged", "changed"]);
    expect(g.turn()).toBe("S11 T20 D3");
  });

  it("isn't held to changes in a turn that was undone", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...S11);
    b.sees(...S11);
    a.goOffline();
    a.takeout();
    a.sees(...D3);
    g.clock.now += 3000;
    // The other phone wrongly sees the darts come out, then sees them again; someone puts that right.
    b.takeout();
    b.sees(...S11);
    g.undo();
    g.undo();
    g.clock.now += 3000;
    b.takeout();
    // The other phone saw this one too.
    b.sees(...D3);
    expect(a.comeBack()).toEqual(["late", "merged"]);
    expect(g.turn()).toBe("D3");
  });

  it.each<[string, (g: ReturnType<typeof setup>, b: ReturnType<ReturnType<typeof setup>["camera"]>) => void, string]>([
    ["has not thrown yet", () => undefined, ""],
    ["has thrown a dart", (_, b) => void b.sees(...D3), "D3"],
    ["has thrown one near it", (_, b) => void b.sees(8, -102), "T20"],
  ])("gives no dart to the next player after a false takeout, when that player %s", (_, next, turn) => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    b.sees(...T20);
    a.goOffline();
    // It wrongly sees the darts come out, sees the same one again, and then the real takeout.
    a.takeout();
    a.sees(...T20);
    g.clock.now += 5000;
    b.takeout();
    g.clock.now += 5000;
    next(g, b);
    a.takeout();
    // The one it sees again is taken for the new one at most; the takeout behind it ends nothing.
    expect(a.comeBack()).toEqual(["late", turn === "T20" ? "merged" : "late", "late"]);
    expect(g.turn(-2)).toBe("T20 MISS MISS");
    expect(g.turn()).toBe(turn);
    expect(g.player()).toBe(1);
    // Once it is back it takes part again, and the next takeout ends the visit as always.
    g.clock.now += 5000;
    expect(a.sees(...S11)).toBe("changed");
    expect(b.sees(...S11)).toBe("merged");
    expect(b.takeout()).toBe("changed");
    expect(a.takeout()).toBe("late");
    expect(g.player()).toBe(0);
  });

  it.each([
    ["only taps", "off", "changed"],
    ["was just reloaded and hasn't said anything yet", undefined, "late"],
    ["can't see the board now", "no-board", "late"],
  ] as const)("next to a phone that %s", (_, status, answer) => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    a.goOffline();
    a.takeout();
    a.sees(...D3);
    g.next();
    if (status) b.status(status);
    g.clock.now += 5000;
    // Its takeout is refused, because someone pressed Next. Without another camera the dart behind it counts.
    expect(a.comeBack()).toEqual(["late", answer]);
  });

  it("counts a dart for the next player that only it saw, when there is no other camera any more", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...T20);
    b.sees(...T20);
    a.goOffline();
    a.takeout();
    a.sees(...D3);
    b.takeout();
    b.leave();
    g.clock.now += 5000;
    expect(a.comeBack()).toEqual(["late", "changed"]);
    expect(g.turn()).toBe("D3");
  });

  it("doesn't bring in a held dart after someone tapped it as something else", () => {
    const g = start(2);
    const b = g.camera("c");
    b.sees(...T20);
    // Within a second, so it is held.
    b.sees(...D3);
    g.a.sees(...T20);
    g.a.sees(...D3);
    g.tap("S3");
    g.clock.now += 5000;
    expect(g.a.comeBack()).toEqual(["merged", "late"]);
    expect(g.turn()).toBe("S11 T20 S3");
  });
});

describe("a dart that is held for the other phone", () => {
  const start = () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.status("watching");
    a.sees(...S11);
    b.sees(...S11);
    g.clock.now += 3000;
    expect(a.sees(...T20)).toBe("changed");
    g.clock.now += 300;
    expect(a.sees(...D3)).toBe("held");
    return { ...g, a, b };
  };

  it("counts once that phone sees it too", () => {
    const g = start();
    expect([g.b.sees(...T20), g.b.sees(...D3)]).toEqual(["merged", "changed"]);
    expect(g.turn()).toBe("S11 T20 D3");
  });

  it("stays out when that phone drops out or no longer sees the board", () => {
    for (const happens of [(g) => g.b.leave(), (g) => g.b.status("no-board"), (g) => g.b.status("off")] as ((
      g: ReturnType<typeof start>,
    ) => void)[]) {
      const g = start();
      happens(g);
      g.a.status("watching");
      expect(g.turn()).toBe("S11 T20");
      // It has room for the next real dart.
      g.clock.now += 3000;
      expect(g.a.sees(60, 60)).toBe("changed");
      expect(g.turn()).toBe("S11 T20 S2");
    }
  });
});

it.each([
  [8000, "held"],
  [8001, "changed"],
] as const)("a camera that has been silent for %i ms: the other one's doubtful dart is %s", (silent, answer) => {
  const g = setup();
  const [a, b] = [g.camera("a"), g.camera("b")];
  for (const c of [a, b]) c.status("watching");
  for (const c of [a, b]) c.sees(...S11);
  g.clock.now += silent - 300;
  a.status("watching");
  expect(a.sees(...T20)).toBe("changed");
  g.clock.now += 300;
  expect(a.sees(...D3)).toBe(answer);
});

describe("the camera's own count of its darts", () => {
  it("doesn't take a new dart for one from before an undone takeout", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(0, -102);
    b.sees(0, -102);
    g.clock.now += 3000;
    a.takeout();
    a.sees(0, -102);
    g.undo();
    g.undo();
    expect(g.turn()).toBe("T20");
    g.clock.now += 3000;
    expect(a.sees(9, -102)).toBe("changed");
    expect(b.sees(9, -102)).toBe("merged");
    expect(g.turn()).toBe("T20 T20");
  });

  it("doesn't count a dart twice when practice darts were still in the board at the start", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.practised(2);
    b.practised(2);
    expect(a.sees(...T20)).toBe("changed");
    expect(b.sees(...T20)).toBe("merged");
    g.clock.now += 3000;
    g.tap("D3");
    expect([b.sees(...D3), a.sees(...D3)]).toEqual(["merged", "merged"]);
    expect(g.turn()).toBe("T20 D3");
  });

  it("doesn't take a new dart for a double that someone took back, once the other phone is there again", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(0, -102);
    b.sees(0, -102);
    b.leave();
    g.clock.now += 3000;
    // Alone, so what it sees again counts again.
    a.takeout();
    g.undo();
    expect(a.sees(1, -102)).toBe("changed");
    g.undo();
    b.rejoin();
    g.clock.now += 3000;
    expect(b.sees(9, -102)).toBe("changed");
    expect(a.sees(9, -102)).toBe("merged");
    expect(g.turn()).toBe("T20 T20");
  });

  it("still does when the other phone's page was reloaded after the restart", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.sees(0, -102);
    g.clock.now += 3000;
    for (const c of [a, b]) c.sees(9, -109);
    g.clock.now += 1000;
    g.restartServer();
    g.undo();
    a.restart();
    expect(a.sees(0, -102)).toBe("merged");
    g.clock.now += 3000;
    // Near the dart that was taken out, which the reloaded page can't know about, and near the first one.
    a.sees(8, -104);
    b.sees(8, -104);
    expect(g.turn()).toBe("T20 T20");
  });

  it("doesn't take a dart from before a false takeout for a double of the one next to it", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.sees(0, -102);
    g.clock.now += 3000;
    g.restartServer();
    for (const c of [a, b]) c.sees(14, -102);
    b.takeout();
    g.undo();
    b.sees(0, -102);
    b.sees(14, -102);
    g.undo();
    expect(g.turn()).toBe("T20");
    g.clock.now += 3000;
    for (const c of [a, b]) c.sees(...D3);
    expect(g.turn()).toBe("T20 D3");
  });

  it("doesn't mix up a corrected dart with another one in that segment that someone took out", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    for (const c of [a, b]) c.sees(...T20);
    b.takeout();
    g.undo();
    b.sees(...T20);
    g.clock.now += 3000;
    for (const c of [a, b]) c.sees(...S11);
    g.correct(0, "S11");
    g.undo();
    g.clock.now += 3000;
    for (const c of [a, b]) c.sees(...D3);
    expect(g.turn()).toBe("S11 D3");
  });

  it("doesn't bring back a dart that someone took out, near one from before a false takeout", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(0, -102);
    b.sees(0, -102);
    g.clock.now += 3000;
    a.takeout();
    g.undo();
    expect(a.sees(1, -102)).toBe("merged");
    g.clock.now += 3000;
    expect(a.sees(9, -102)).toBe("changed");
    g.undo();
    g.clock.now += 1000;
    // The other phone is a bit later.
    expect(b.sees(9, -102)).toBe("merged");
    expect(g.turn()).toBe("T20");
  });

  it("tells two close darts apart after a server restart", () => {
    const g = setup();
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(0, -102);
    b.sees(0, -102);
    g.restartServer();
    g.clock.now += 3000;
    expect(a.sees(8, -102)).toBe("changed");
    // It reads the second dart nearer to the first one, which it had reported before the restart.
    expect(b.sees(3, -102)).toBe("merged");
    g.clock.now += 3000;
    // Hidden from the other camera.
    expect(b.sees(12, -102)).toBe("changed");
    expect(g.turn()).toBe("T20 T20 T20");
  });
});

describe("one camera: every dart it reports counts, as before", () => {
  const start = () => {
    const g = setup();
    const a = g.camera("a");
    const later = () => (g.clock.now += 3000);
    return { ...g, a, later };
  };

  it("after a takeout by mistake is undone, with the same darts already scored for the next player", () => {
    const g = start();
    g.a.sees(...T20);
    g.a.sees(-20, -90);
    g.a.takeout();
    g.later();
    g.a.sees(...T20);
    g.a.sees(-20, -90);
    expect(g.player()).toBe(1);
    g.undo();
    g.undo();
    g.undo();
    expect(g.turn()).toBe("T20 S5");
    g.later();
    expect(g.a.sees(...D3)).toBe("changed");
    expect(g.turn()).toBe("T20 S5 D3");
    expect(g.a.takeout()).toBe("changed");
    expect(g.player()).toBe(1);
  });

  it("also with two cameras: both go on scoring", () => {
    const g = start();
    const b = g.camera("b");
    for (const c of [g.a, b]) c.sees(...T20);
    g.a.takeout();
    b.takeout();
    g.later();
    for (const c of [g.a, b]) c.sees(...T20);
    g.undo();
    g.undo();
    expect(g.turn()).toBe("T20");
    g.later();
    expect([g.a.sees(...D3), b.sees(...D3)]).toEqual(["changed", "merged"]);
    expect(g.turn()).toBe("T20 D3");
    expect(g.a.takeout()).toBe("changed");
  });

  it("when a dart falls out, is undone, and the new throw lands close by", () => {
    const g = start();
    g.a.sees(...T20);
    g.a.takeout();
    g.undo();
    g.undo();
    expect(g.turn()).toBe("");
    g.later();
    expect(g.a.sees(8, -102)).toBe("changed");
    expect(g.turn()).toBe("T20");
  });

  it("also with two cameras: the new throw counts once", () => {
    const g = start();
    const b = g.camera("b");
    for (const c of [g.a, b]) c.sees(...T20);
    for (const c of [g.a, b]) c.takeout();
    g.undo();
    g.undo();
    g.later();
    expect([g.a.sees(8, -102), b.sees(7, -103)]).toEqual(["changed", "merged"]);
    expect(g.turn()).toBe("T20");
  });

  it("when someone pressed Next and the camera never saw an empty board", () => {
    const g = start();
    g.a.sees(...T20);
    g.next();
    g.later();
    expect(g.a.sees(...D3)).toBe("changed");
    expect(g.turn()).toBe("D3");
    expect(g.a.takeout()).toBe("changed");
    expect(g.player()).toBe(0);
  });

  it("after a server restart in the middle of a visit, close to an earlier dart", () => {
    const g = start();
    g.a.sees(...T20);
    g.restartServer();
    g.later();
    expect(g.a.sees(4, -102)).toBe("changed");
    g.restartServer();
    g.later();
    expect(g.a.sees(-4, -102)).toBe("changed");
    expect(g.turn()).toBe("T20 T20 T20");
  });

  it("also with two cameras: they still know how many darts each has reported", () => {
    const g = start();
    const b = g.camera("b");
    for (const c of [g.a, b]) c.sees(...T20);
    g.restartServer();
    g.later();
    expect([g.a.sees(4, -102), b.sees(5, -102)]).toEqual(["changed", "merged"]);
    expect(g.turn()).toBe("T20 T20");
  });

  it("however often a dart is undone in one visit", () => {
    const g = start();
    for (let i = 0; i < 9; i++) {
      expect(g.a.sees(...T20), `dart ${i}`).toBe("changed");
      g.undo();
      g.later();
    }
  });

  it("next to a phone that only taps and presses Darts out", () => {
    const g = start();
    const tapper = g.camera("tapper");
    g.a.sees(...T20);
    tapper.send({ type: "takeout", op: "out", expect: tapper.at() });
    g.a.takeout();
    g.later();
    g.a.sees(...T20);
    g.clock.now += 600;
    expect(g.a.sees(...D3)).toBe("changed");
    expect(g.turn()).toBe("T20 D3");
  });
});

it("doesn't tell the room a camera's `view`, so nobody else can speak for it", () => {
  const g = setup();
  const [a, b] = [g.camera("secret"), g.camera("b")];
  a.sees(...T20);
  b.sees(...T20);
  a.takeout();
  expect(g.phone.inbox.length).toBeGreaterThan(3);
  expect(JSON.stringify([g.phone.inbox, b.inbox])).not.toContain("secret");
});

describe("taking the darts out", () => {
  it("ends the turn when one camera saw somebody take them out and the other doesn't know", () => {
    const g = setup();
    const [sees, doubts] = [g.camera("sees"), g.camera("doubts")];
    for (const c of [sees, doubts]) c.status("watching");
    sees.sees(...T20);
    doubts.sees(T20[0] + 2, T20[1], 0.35);
    expect(sees.takeout()).toBe("acked");
    g.clock.now += 5100;
    for (const c of [sees, doubts]) c.status("watching");
    expect([g.turn(0), g.player()]).toEqual(["T20 MISS MISS", 1]);
    // Its next dart is the next player's, and counts once.
    doubts.visitOver();
    expect(doubts.sees(...S11)).toBe("changed");
    expect(sees.sees(S11[0] + 1, S11[1])).toBe("merged");
    expect([g.turn(0), g.turn(1), g.player()]).toEqual(["T20 MISS MISS", "S11", 1]);
  });

  const start = (config?: Parameters<typeof setup>[0]) => {
    const g = setup(config);
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.status("watching");
    b.status("watching");
    /** Time passes, and the cameras given repeat what they see. */
    const wait = (ms: number, ...cameras: ReturnType<typeof g.camera>[]) => {
      for (const end = g.clock.now + ms; g.clock.now < end;) {
        g.clock.now = Math.min(end, g.clock.now + 3000);
        for (const c of cameras) c.status("watching");
      }
    };
    const both = (...spots: (readonly [number, number])[]) => {
      for (const [x, y] of spots) {
        a.sees(x, y);
        b.sees(x + 1, y);
        wait(3000, a, b);
      }
    };
    return { ...g, a, b, wait, both };
  };

  it("ends a complete visit at the first camera, and the second one changes nothing", () => {
    const g = start();
    g.both(T20, D3, S11);
    expect(g.a.takeout()).toBe("changed");
    expect(g.player()).toBe(1);
    expect(g.b.takeout()).toBe("late");
    expect(g.player()).toBe(1);
    expect(g.turn()).toBe("");
  });

  it("ends an unfinished visit when both cameras saw it", () => {
    const g = start();
    g.both(T20);
    expect(g.a.takeout()).toBe("acked");
    expect(g.player()).toBe(0);
    g.wait(500);
    expect(g.b.takeout()).toBe("changed");
    expect(g.player()).toBe(1);
    expect(g.turn(-2)).toBe("T20 MISS MISS");
  });

  it("waits at most 5 seconds for a camera that still sees darts", () => {
    const g = start();
    g.both(T20, D3);
    expect(g.a.takeout()).toBe("acked");
    g.wait(4000, g.a, g.b);
    expect(g.player()).toBe(0);
    g.wait(1500, g.a, g.b);
    expect(g.turn(-2)).toBe("T20 D3 MISS");
    // The other one keeps seeing a dart that isn't there. The next player's darts are theirs.
    g.wait(3000, g.a, g.b);
    expect(g.a.sees(...S11)).toBe("changed");
    expect(g.b.sees(...S11)).toBe("late");
    expect(g.turn()).toBe("S11");
    expect(g.b.takeout()).toBe("late");
    expect(g.player()).toBe(1);
  });

  it("ends the visit on time when no message comes", () => {
    vi.useFakeTimers();
    try {
      const g = start();
      g.both(T20);
      expect(g.a.takeout()).toBe("acked");
      g.clock.now += 4900;
      vi.advanceTimersByTime(4900);
      expect(g.player()).toBe(0);
      g.clock.now += 200;
      vi.advanceTimersByTime(200);
      expect(g.player()).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("without any other message", () => {
    const quiet = () => {
      vi.useFakeTimers();
      const g = start();
      const c = g.camera("c");
      return {
        ...g,
        c,
        pass: (ms: number) => {
          for (let i = 0; i < ms; i += 50) {
            g.clock.now += 50;
            vi.advanceTimersByTime(50);
          }
        },
      };
    };
    afterEach(() => void vi.useRealTimers());

    it("ends the next visit on time too, after someone pressed Next while a takeout waited", () => {
      const g = quiet();
      for (const c of [g.a, g.b]) c.sees(...T20);
      expect(g.a.takeout()).toBe("acked");
      g.pass(1000);
      g.next();
      g.b.takeout();
      for (const c of [g.a, g.b]) c.sees(...D3);
      g.pass(2000);
      expect(g.a.takeout()).toBe("acked");
      g.pass(4900);
      expect(g.player()).toBe(1);
      g.pass(300);
      expect(g.player()).toBe(0);
      expect(g.turn(-2)).toBe("D3 MISS MISS");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("counts from the real takeout when the one before it was a mistake", () => {
      const g = quiet();
      for (const c of [g.a, g.b]) c.sees(...T20);
      g.a.takeout();
      g.pass(1000);
      expect(g.a.sees(...T20)).toBe("merged");
      g.pass(3000);
      expect(g.a.takeout()).toBe("acked");
      g.pass(4900);
      expect(g.player()).toBe(0);
      g.pass(300);
      expect(g.player()).toBe(1);
    });

    it("still ends the visit for a second camera's takeout when the first one takes its own back", () => {
      const g = quiet();
      g.c.status("watching");
      for (const c of [g.a, g.b, g.c]) c.sees(...T20);
      g.a.takeout();
      g.pass(3000);
      g.c.takeout();
      g.pass(1000);
      expect(g.a.sees(...T20)).toBe("merged");
      g.pass(3900);
      expect(g.player()).toBe(0);
      g.pass(300);
      expect(g.player()).toBe(1);
    });

    it("doesn't start again when a second camera's takeout waits as well", () => {
      const g = quiet();
      g.c.status("watching");
      for (const c of [g.a, g.b, g.c]) c.sees(...T20);
      g.a.takeout();
      g.pass(3000);
      expect(g.c.takeout()).toBe("acked");
      g.pass(1900);
      expect(g.player()).toBe(0);
      g.pass(300);
      expect(g.player()).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("keeps a camera page scoring that was opened before the server learned to wait", () => {
    const g = start();
    const page = g.camera("old");
    /** What it has sent and hasn't seen answered. Like the page, it drops a message with a `result` it doesn't know. */
    let pending: { op: string; takeout: boolean }[] = [];
    let read = 0;
    const listen = () => {
      for (const m of page.inbox.slice(read)) {
        const known = m.type === "ack" && ["merged", "held", "late", undefined].includes(m.result);
        const cause = m.type === "state" ? (m.cause?.command as { op?: string } | undefined)?.op : undefined;
        const done = known ? m.op : cause;
        pending = pending.filter((p) => p.op !== done);
      }
      read = page.inbox.length;
    };
    let visit = 0;
    let n = 0;
    const report = (m: { type: "throw"; dart: object; source: string } | { type: "takeout" }) => {
      listen();
      const { game, turn, darts } = page.at();
      const ahead = pending.filter((p) => p.takeout).length;
      const op = `old${n++}`;
      const after = pending.at(-1)?.op;
      page.send({
        ...m,
        id: op,
        op,
        view: { id: "old", visit, seq: page.lastState().seq },
        expect: { game, turn: turn + ahead, darts: ahead ? 0 : darts, ...(after && { after }) },
      } as ClientMessageInput);
      pending.push({ op, takeout: m.type === "takeout" });
      listen();
    };
    // The other camera keeps seeing the first dart, so the first takeout has to wait.
    g.b.sees(...T20);
    for (const [x, y] of [T20, D3, S11, T20]) {
      report({ type: "throw", source: "knurl-onnx", dart: { segment: segmentAt(x, y), x, y } });
      g.wait(3000, g.b);
      report({ type: "takeout" });
      visit++;
      g.wait(9000, g.b);
    }
    expect([-5, -4, -3, -2].map((i) => g.turn(i))).toEqual([
      "T20 MISS MISS",
      "D3 MISS MISS",
      "S11 MISS MISS",
      "T20 MISS MISS",
    ]);
    expect(page.errors()).toEqual([]);
  });

  it.each([1000, 4000, 6000])("gives a dart %i ms after the takeout to the next player", (ms) => {
    const g = start();
    g.both(T20, D3);
    expect(g.a.takeout()).toBe("acked");
    // Nothing else comes in, so this dart is the first moment to look.
    g.clock.now += ms;
    expect(g.a.sees(...S11)).toBe("changed");
    expect(g.turn(-2)).toBe("T20 D3 MISS");
    expect(g.turn()).toBe("S11");
    expect(g.a.sees(60, 60)).toBe(ms > 0 ? "held" : "");
  });

  it("gives a dart to the next player that lands where one of the visit before was", () => {
    const g = start();
    g.both(T20);
    expect(g.a.takeout()).toBe("acked");
    // This dart is the first moment to look. The visit is over by now, so it isn't the same dart again.
    g.clock.now += 6000;
    expect(g.a.sees(...T20)).toBe("changed");
    expect(g.turn(-2)).toBe("T20 MISS MISS");
    expect(g.turn()).toBe("T20");
    expect(g.player()).toBe(1);
  });

  it("doesn't make people wait", () => {
    const g = start();
    g.both(T20);
    expect(g.a.takeout()).toBe("acked");
    g.next();
    expect(g.player()).toBe(1);
    expect(g.b.takeout()).toBe("late");
    expect(g.player()).toBe(1);
  });

  it("ends at once with Darts out on a camera page, a person's choice", () => {
    const g = start();
    g.both(T20);
    g.a.send({ type: "takeout", op: "tap", expect: g.a.at() });
    expect(g.player()).toBe(1);
  });

  it.each(["no-board", "error", "off"] as const)("stops waiting for a camera that says: %s", (status) => {
    const g = start();
    g.both(T20);
    g.a.takeout();
    g.b.status(status);
    expect(g.player()).toBe(1);
    expect(g.phone.lastState().cause).toMatchObject({ command: { type: "takeout" }, by: { role: "camera" } });
    g.b.status("watching");
    expect(g.b.takeout()).toBe("late");
    expect(g.player()).toBe(1);
  });

  it("stops waiting for a camera that leaves", () => {
    const g = start();
    g.both(T20);
    g.a.takeout();
    g.b.leave();
    expect(g.player()).toBe(1);
  });

  it("knows the darts of a complete visit again when the other camera has lost the board", () => {
    const g = start();
    g.both(T20, D3, S11);
    // Someone stands in front of the other camera, and this one wrongly sees an empty board.
    g.b.status("no-board");
    expect(g.a.takeout()).toBe("changed");
    g.clock.now += 1000;
    expect([g.a.sees(...T20), g.a.sees(...D3), g.a.sees(...S11)]).toEqual(["late", "late", "late"]);
    expect(g.turn()).toBe("");
    g.b.status("watching");
    expect([g.a.takeout(), g.b.takeout()]).toEqual(["late", "late"]);
    expect(g.player()).toBe(1);
    g.wait(3000, g.a, g.b);
    g.both(D3);
    expect(g.turn()).toBe("D3");
  });

  it("tells the room which camera saves pictures, once for each change, and also who joins later", () => {
    const { hub } = tight();
    const [tv, cam] = [hub.join("remote"), hub.join("camera")];
    const told = () => tv.inbox.filter((m) => m.type === "members");
    const seen = () =>
      told()
        .at(-1)!
        .members.find((m) => m.role === "camera")!.camera;
    const say = (pictures?: boolean) =>
      cam.send({ type: "camera.status", status: "watching", ...(pictures !== undefined && { pictures }) });
    say();
    expect(seen()).toEqual({ status: "watching" });
    say(true);
    expect(seen()).toEqual({ status: "watching", pictures: true });
    const before = told().length;
    say(true);
    expect(told()).toHaveLength(before);
    const late = hub.join("remote");
    const members = late.inbox.find((m) => m.type === "members")!.members;
    expect(members.find((m) => m.role === "camera")!.camera).toEqual({ status: "watching", pictures: true });
    say(false);
    expect(seen()).toEqual({ status: "watching" });
    // It scores by tapping now, so nothing is saved.
    say(true);
    cam.send({ type: "camera.status", status: "off", pictures: true });
    expect(seen()).toBeUndefined();
  });

  it("tells the room about a status only as far as its budget allows, and never at the cost of a dart", () => {
    const { hub, room, clock } = tight();
    const joined = Array.from({ length: 10 }, () => hub.join("camera"));
    const [phone] = [hub.join("remote")];
    phone.send({ type: "game.start", config: x01() });
    clock.now += 10_000;
    const members = () => phone.inbox.filter((m) => m.type === "members").length;
    const before = members();
    for (let i = 0; i < 20; i++)
      for (const c of joined) c.send({ type: "camera.status", status: i % 2 ? "watching" : "no-board" });
    expect(members() - before).toBeLessThanOrEqual(15);
    for (const s of ["T20", "S1", "D3"] as const) phone.send({ type: "throw", dart: { segment: s } });
    expect(phone.lastState().game!.turns.at(-1)).toHaveLength(3);
    expect(room).toBeTruthy();
    // What had to wait is told at the next one.
    clock.now += 10_000;
    for (const c of joined) c.send({ type: "camera.status", status: "watching" });
    const last = phone.inbox.filter((m) => m.type === "members").at(-1)!;
    expect(last.members.filter((m) => m.role === "camera").every((m) => m.camera?.status === "watching")).toBe(true);
  });

  it("keeps waiting for a camera that reconnects", () => {
    const g = start();
    g.both(T20);
    g.b.leave();
    g.b.rejoin();
    g.b.status("watching");
    expect(g.a.takeout()).toBe("acked");
    expect(g.b.takeout()).toBe("changed");
    expect(g.player()).toBe(1);
  });

  it("doesn't wait for a camera that has no darts in this visit, or never says what it sees", () => {
    const g = start();
    g.a.sees(...T20);
    expect(g.a.takeout()).toBe("changed");
    expect(g.player()).toBe(1);
    g.b.status("off");
    g.a.sees(...T20);
    g.b.sees(...T20);
    expect(g.a.takeout()).toBe("changed");
    expect(g.player()).toBe(0);
  });

  it("ends when a slow camera adds the third dart after the first one saw them come out", () => {
    const g = start();
    g.both(T20, D3);
    expect(g.a.takeout()).toBe("acked");
    expect(g.b.sees(...S11)).toBe("changed");
    expect(g.player()).toBe(1);
    expect(g.turn(-2)).toBe("T20 D3 S11");
    expect(g.b.takeout()).toBe("late");
  });

  describe("by mistake: the camera then sees the same darts again", () => {
    it("in an unfinished visit: the visit goes on", () => {
      const g = start();
      g.both(T20, D3);
      expect(g.a.takeout()).toBe("acked");
      g.wait(600);
      expect([g.a.sees(...T20), g.a.sees(...D3)]).toEqual(["merged", "merged"]);
      // Now the first camera sees darts, and the other one doesn't.
      expect(g.b.takeout()).toBe("acked");
      expect(g.player()).toBe(0);
      g.wait(3000, g.a, g.b);
      expect(g.a.sees(...S11)).toBe("changed");
      expect(g.player()).toBe(1);
      expect(g.turn(-2)).toBe("T20 D3 S11");
    });

    it("in a complete visit: they are not the next player's", () => {
      const g = start();
      g.both(T20, D3, S11);
      expect(g.a.takeout()).toBe("changed");
      g.wait(600);
      expect([g.a.sees(...T20), g.a.sees(...D3), g.a.sees(...S11)]).toEqual(["late", "late", "late"]);
      expect(g.turn()).toBe("");
      // Then they really come out.
      expect([g.b.takeout(), g.a.takeout()]).toEqual(["late", "late"]);
      expect(g.player()).toBe(1);
      g.wait(6000, g.a, g.b);
      g.both(T20);
      expect(g.turn()).toBe("T20");
    });
  });

  it("also ignores a first report of the last visit after someone pressed Next", () => {
    const g = start();
    const c = g.camera("c");
    g.both(T20);
    g.next();
    g.wait(600);
    expect(c.sees(2, -103)).toBe("late");
    expect(g.turn()).toBe("");
    // Once nobody sees darts any more, one in the same spot is the next player's.
    g.a.takeout();
    g.b.takeout();
    g.wait(2000);
    expect(g.a.sees(...T20)).toBe("changed");
    expect(g.turn()).toBe("T20");
  });

  it.each([
    ["nobody pressed Next", false],
    ["someone pressed Next", true],
  ])("ends the visit in which its page was reloaded, without its darts: %s", (_, next) => {
    const s = setup();
    const a = s.camera("a");
    const [first, second] = [segmentCenter("S20"), segmentCenter("T1")];
    a.sees(first.x, first.y);
    if (next) s.next();
    // It gives no dart until it has seen the board empty, but does say that they came out.
    a.restart();
    expect(a.takeout()).toBe(next ? "late" : "changed");
    expect(a.sees(second.x, second.y)).toBe("changed");
    expect([s.turn(0), s.turn(1), s.player()]).toEqual(["S20 MISS MISS", "T1", 1]);
    expect(a.takeout()).toBe("changed");
    expect(s.player()).toBe(0);
  });

  it("doesn't end a visit again that someone brought back with undo", () => {
    const g = start();
    g.both(T20);
    g.a.takeout();
    g.b.takeout();
    expect(g.player()).toBe(1);
    g.undo();
    expect(g.player()).toBe(0);
    g.wait(12_000, g.a, g.b);
    expect(g.player()).toBe(0);
    expect(g.turn()).toBe("T20");
    // The next dart goes on in the same visit.
    expect(g.a.sees(...D3)).toBe("changed");
    expect(g.turn()).toBe("T20 D3");
  });

  it("leaves a visit to people after an offline camera's dart was turned away, whatever the other one does", () => {
    const g = start();
    g.both(T20);
    g.a.goOffline();
    g.a.sees(...D3);
    g.a.takeout();
    g.clock.now += 5000;
    g.tap("S3");
    expect(g.a.comeBack()).toEqual(["late", "late"]);
    // The other camera loses the board, then sees it again: nothing was waiting for that.
    g.a.status("watching");
    g.b.status("no-board");
    g.wait(12_000, g.a, g.b);
    expect(g.player()).toBe(0);
    expect(g.turn()).toBe("T20 S3");
    g.next();
    g.a.status("watching");
    expect(g.a.sees(...S11)).toBe("changed");
    expect(g.a.takeout()).toBe("changed");
    expect(g.player()).toBe(0);
  });

  it("does nothing when the only dart was undone", () => {
    const g = start();
    g.both(T20);
    g.undo();
    expect([g.a.takeout(), g.b.takeout()]).toEqual(["late", "late"]);
    expect(g.player()).toBe(0);
  });

  it("doesn't end the turn later on, after a takeout when it had no darts yet", () => {
    const g = start();
    g.both(T20);
    g.undo();
    g.a.takeout();
    g.b.takeout();
    // Nothing to undo: the game stays as it is.
    g.undo();
    g.tap("S5");
    g.wait(12_000, g.a, g.b);
    expect(g.player()).toBe(0);
    expect(g.turn()).toBe("S5");
  });

  it("goes to the right player in Bob's 27, where someone can be out", () => {
    const g = start({ kind: "bobs27", players: ["Ann", "Bob", "Cat"] });
    // Bob hits his doubles; Ann and Cat miss until they are out.
    const doubles = [segmentCenter("D1"), segmentCenter("D2"), segmentCenter("D3"), segmentCenter("D4")];
    let turns = 0;
    for (const d of [...doubles, segmentCenter("D5"), segmentCenter("D6"), segmentCenter("D7")]) {
      for (let p = 0; p < 3 && !g.phone.lastState().game!.summary.finished; p++) {
        const before = g.phone.lastState().game!.summary.turnIndex;
        const hit = g.player() === 1;
        g.both(hit ? [d.x, d.y] : T20, D3, S11);
        g.a.takeout();
        const after = g.phone.lastState().game!.summary.turnIndex;
        expect(after).toBeGreaterThan(before);
        g.b.takeout();
        expect(g.phone.lastState().game!.summary.turnIndex).toBe(after);
        turns++;
      }
    }
    expect(turns).toBeGreaterThan(10);
  });

  it("tells the room what each camera sees, only when that changes", () => {
    const g = start();
    const members = () => g.phone.inbox.filter((m) => m.type === "members");
    const last = () =>
      members()
        .at(-1)!
        .members.filter((m) => m.role === "camera");
    expect(last().map((m) => m.camera)).toEqual([{ status: "watching" }, { status: "watching" }]);
    const count = members().length;
    g.wait(30_000, g.a, g.b);
    expect(members()).toHaveLength(count);
    g.b.status("no-board");
    expect(last().map((m) => m.camera?.status)).toEqual(["watching", "no-board"]);
    g.b.status("off");
    expect(last().map((m) => m.camera)).toEqual([{ status: "watching" }, undefined]);
    g.phone.send({ type: "camera.status", id: "x", status: "watching" });
    expect(g.phone.errors().at(-1)).toMatchObject({ code: "forbidden", id: "x" });
  });

  it("never passes a player by or stops, with random lag, blind spots and mistakes", () => {
    let seed = 5;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let total = 0;
    for (let game = 0; game < 200; game++) {
      const g = setup({ kind: "cricket", players: ["Ann", "Bob"] });
      const cameras = ["a", "b", "c"]
        .slice(0, 1 + (game % 3))
        .map((id) => ({ ...g.camera(id), lag: 200 + random() * 1500 }));
      type Step = { at: number; run: () => void };
      const steps: Step[] = [];
      let now = g.clock.now;
      const playUntil = (end: number) => {
        for (const c of cameras)
          for (let t = now; t < end; t += 3000) steps.push({ at: t, run: () => c.status("watching") });
        steps.sort((x, y) => x.at - y.at);
        while (steps[0] && steps[0].at <= end) {
          const step = steps.shift()!;
          g.clock.now = Math.max(g.clock.now, step.at);
          step.run();
        }
        g.clock.now = now = end;
      };
      for (let visit = 0; visit < 12; visit++) {
        const darts = Array.from(
          { length: 1 + Math.floor(random() * 3) },
          () => [random() * 200 - 100, random() * 200 - 100] as const,
        );
        const at = darts.map((_, i) => now + 1000 + i * 2500);
        const out = now + 1000 + darts.length * 2500 + 500;
        // The first camera sees every dart; the others miss some.
        const sees = cameras.map((_, k) => darts.map(() => k === 0 || random() < 0.8));
        let mistakes = 0;
        cameras.forEach((c, k) => {
          const seen = sees[k]!;
          darts.forEach(([x, y], i) => {
            if (seen[i]) steps.push({ at: at[i]! + c.lag, run: () => c.sees(x + random() * 4, y + random() * 4) });
          });
          if (!seen.includes(true)) return;
          // Once in a while the first camera thinks the board is empty, and then sees the darts again. Another
          // camera has to have seen a dart by then: with nothing to go against it, the visit ends.
          const oops = at[1] === undefined ? 0 : at[1] - 700 + c.lag;
          const contradicted = cameras.some((o, j) => j > 0 && sees[j]![0] && at[0]! + o.lag < oops);
          if (k === 0 && contradicted && random() < 0.3) {
            mistakes++;
            steps.push({ at: oops, run: () => c.takeout() });
            const [x, y] = darts[0]!;
            steps.push({ at: oops + 300, run: () => c.sees(x, y) });
          }
          steps.push({ at: out + c.lag, run: () => c.takeout() });
        });
        total += mistakes;
        playUntil(out + 9000);
        const { turnIndex } = g.phone.lastState().game!.summary;
        expect(turnIndex, `game ${game}, visit ${visit}`).toBe(visit + 1);
        expect((g.phone.lastState().game!.turns.at(-1) as unknown[]).length).toBe(0);
      }
    }
    expect(total).toBeGreaterThan(100);
  });
});

describe("a detector that doesn't send `view`", () => {
  const raw = (g: ReturnType<typeof setup>) => {
    const c = g.camera("unused");
    let n = 0;
    return {
      ...c,
      sees: (segment: Segment, more: object = {}) => {
        const id = `r${n++}`;
        const game = c.lastState().game!;
        const darts = (game.turns.at(-1) as unknown[]).length;
        const expectAt = { game: game.id, turn: game.summary.turnIndex, darts };
        c.send({ type: "throw", id, op: id, source: "rig", dart: { segment }, expect: expectAt, ...more });
        return c.inbox.at(-1)!;
      },
    };
  };

  it("alone, works and is refused as before", () => {
    const g = setup();
    const rig = raw(g);
    for (const s of ["T20", "T20", "T20"] as const) expect(rig.sees(s).type).toBe("state");
    expect(g.turn()).toBe("T20 T20 T20");
    expect(rig.sees("S1")).toMatchObject({ type: "error", code: "turn-closed" });
    const { id } = rig.lastState().game!;
    expect(rig.sees("S1", { expect: { game: id, turn: 3, darts: 0 } })).toMatchObject({ code: "game-moved" });
    rig.send({ type: "takeout" });
    expect(rig.sees("S1").type).toBe("state");
    expect(g.turn()).toBe("S1");
  });

  it("alone, counts every dart after a reconnect or a server restart", () => {
    const g = setup();
    const rig = raw(g);
    rig.sees("T20");
    rig.leave();
    rig.rejoin();
    expect(rig.sees("T20").type).toBe("state");
    g.restartServer();
    expect(rig.sees("S20").type).toBe("state");
    expect(g.turn()).toBe("T20 T20 S20");
    g.next();
    rig.sees("S20", { dart: { segment: "S20", x: 0, y: -140 } });
    rig.leave();
    rig.rejoin();
    expect(rig.sees("S20", { dart: { segment: "S20", x: 6, y: -140 } }).type).toBe("state");
    expect(g.turn()).toBe("S20 S20");
  });

  it("alone, isn't taken for a second camera after a reconnect", () => {
    const g = setup();
    const rig = raw(g);
    rig.sees("T20");
    rig.leave();
    rig.rejoin();
    rig.sees("T20");
    g.next();
    rig.send({ type: "takeout", id: "t", op: "t", expect: rig.at() });
    expect(rig.inbox.at(-1)).toMatchObject({ type: "state" });
    expect(g.player()).toBe(0);
  });

  it("next to a phone, matches by segment, one to one", () => {
    const g = setup();
    const [a, rig] = [g.camera("a"), raw(g)];
    a.sees(...T20);
    expect(rig.sees("T20")).toMatchObject({ type: "ack", result: "merged" });
    g.clock.now += 3000;
    // Another one in the same bed, which the rig sees first.
    expect(rig.sees("T20").type).toBe("state");
    expect(a.sees(5, -103)).toBe("merged");
    g.clock.now += 3000;
    // Next to the wire: the neighbouring segment.
    a.sees(...S20);
    expect(rig.sees("T20")).toMatchObject({ type: "ack", result: "merged" });
    expect(g.turn()).toBe("T20 T20 S20");
  });

  it("doesn't pass a player by when another camera's takeout was first", () => {
    const g = setup();
    const [a, rig] = [g.camera("a"), raw(g)];
    a.sees(...T20);
    rig.sees("T20");
    a.takeout();
    expect(g.player()).toBe(1);
    rig.send({ type: "takeout", id: "t", op: "t", expect: rig.at() });
    expect(rig.inbox.at(-1)).toMatchObject({ type: "ack", result: "late" });
    expect(g.player()).toBe(1);
  });

  it("whose report crossed the phone's gets it confirmed instead of refused", () => {
    const g = setup();
    const [a, rig] = [g.camera("a"), raw(g)];
    const { id } = rig.lastState().game!;
    a.sees(...T20);
    const crossed = { expect: { game: id, turn: 0, darts: 0 } };
    expect(rig.sees("T20", crossed)).toMatchObject({ type: "ack", result: "merged" });
    expect(rig.sees("D3", crossed)).toMatchObject({ type: "error", code: "game-moved" });
  });
});

describe("a dart in a picture from before the game went on", () => {
  const [T20, S6, D3] = [
    [0, -103],
    [120, 10],
    [10, 166],
  ] as const;
  /** Two cameras that saw the same first dart, and the place that the first one had at its last picture. */
  const twoCameras = () => {
    const s = setup();
    const [a, b] = [s.camera("a"), s.camera("b")];
    for (const c of [a, b]) c.status("watching");
    return { ...s, a, b, picture: (): At => ({ ...a.at(), seq: a.lastState().seq }) };
  };

  it("never counts for the next player, and doesn't disturb the other camera", () => {
    const { phone, turn, a, b, picture } = twoCameras();
    expect([a.sees(...T20), b.sees(...T20)]).toEqual(["changed", "merged"]);
    const before = picture();
    phone.send({ type: "takeout" });
    expect(a.sees(...S6, 0.9, before)).toBe("late");
    expect(turn()).toBe("");
    for (const c of [a, b]) c.visitOver();
    // The next player's dart, from both.
    expect([b.sees(...D3), a.sees(...D3)]).toEqual(["changed", "merged"]);
    // Next made misses of the darts that weren't there.
    expect([turn(-2), turn()]).toEqual(["T20 MISS MISS", segmentAt(...D3)]);
  });

  it("leaves the turn to the other camera when it is the first dart that this one reports", () => {
    const { phone, turn, a, b, picture } = twoCameras();
    b.sees(...T20);
    const before = picture();
    phone.send({ type: "takeout" });
    expect(a.sees(...T20, 0.9, before)).toBe("late");
    b.visitOver();
    expect(b.sees(...S6)).toBe("changed");
    expect(turn()).toBe(segmentAt(...S6));
    // And it sees the darts come out, as always.
    expect(a.takeout()).toBe("late");
    expect(a.sees(...S6)).toBe("merged");
    expect(turn()).toBe(segmentAt(...S6));
  });

  it("never counts in a new game", () => {
    const { phone, turn, a, b, picture } = twoCameras();
    b.sees(...T20);
    const before = picture();
    phone.send({ type: "game.start", config: x01() });
    expect(a.sees(...T20, 0.9, before)).toBe("late");
    expect(turn()).toBe("");
    b.visitOver();
    expect(b.sees(...S6)).toBe("changed");
    a.visitOver();
    expect(a.sees(...S6)).toBe("merged");
    expect(turn()).toBe(segmentAt(...S6));
  });

  it("counts in its own turn when a person changed another dart in the meantime", () => {
    const { clock, phone, turn, a, picture } = twoCameras();
    a.sees(...T20);
    clock.now += 1500;
    const before = picture();
    phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" } });
    expect(a.sees(...S6, 0.9, before)).toBe("changed");
    expect(turn()).toBe(`S20 ${segmentAt(...S6)}`);
  });
});

describe("a correction that changes who won the leg, while a camera watches", () => {
  const match = { ...x01(), startScore: 40, legs: 2 };
  const at = (segment: Segment) => {
    const { x, y } = segmentCenter(segment);
    return [x, y] as const;
  };

  it("drops the next player's darts when it wins, and the darts in the board only start the next leg", () => {
    const { phone, camera, turn, tap, player } = setup(match);
    const c = camera("a");
    c.status("watching");
    for (const s of ["S1", "S5", "S12"] as const) c.sees(...at(s));
    c.takeout();
    // Bob's last dart is a D20, but somebody taps a miss.
    for (let i = 0; i < 3; i++) tap("MISS");
    c.takeout();
    for (const s of ["S1", "S5"] as const) c.sees(...at(s));
    expect(player()).toBe(0);
    expect(turn()).toBe("S1 S5");
    phone.send({ type: "correct", turn: 1, index: 2, dart: { segment: "D20" } });
    expect(phone.lastState().game!.summary).toMatchObject({ turnIndex: 1, legWinner: 1, legsWon: [0, 1] });
    c.takeout();
    expect(phone.lastState().game!.summary).toMatchObject({ turnIndex: 2, leg: 1, currentPlayer: 1 });
    expect(turn()).toBe("");
    expect(c.sees(...at("S9"))).toBe("changed");
    expect(player()).toBe(1);
    expect(turn()).toBe("S9");
  });

  describe("when a win is taken back while the next player's darts are in the board", () => {
    /** Ann seemed to win with S20 D20. Bob threw S19 S7, and then somebody makes that D20 an S5. */
    const takenBack = (cameras = ["a"]) => {
      const g = setup({ ...x01(), startScore: 60, legs: 2 });
      const all = cameras.map((id) => g.camera(id));
      // Without a camera, people tap.
      const see = (s: Segment) => {
        if (all.length === 0) g.tap(s);
        for (const c of all) c.sees(...at(s));
        g.clock.now += 1500;
        for (const c of all) c.status("watching");
      };
      for (const c of all) c.status("watching");
      see("S20");
      see("D20");
      for (const c of all) c.takeout();
      if (all.length === 0) g.next();
      g.clock.now += 6000;
      for (const c of all) c.status("watching");
      expect(g.player()).toBe(1);
      see("S19");
      see("S7");
      expect(g.turn()).toBe("S19 S7");
      g.phone.send({ type: "correct", turn: 0, index: 1, dart: { segment: "S5" } });
      expect(g.phone.lastState().game!.summary).toMatchObject({ turnIndex: 0, leg: 0, currentPlayer: 0 });
      expect(g.turn()).toBe("S20 S5");
      return { ...g, c: all[0]!, other: all[1] };
    };

    it("a third one isn't hers, and taking them out doesn't end her turn", () => {
      const { c, turn, player } = takenBack();
      expect(c.sees(...at("S3"))).toBe("late");
      expect(c.takeout()).toBe("late");
      expect(player()).toBe(0);
      expect(turn()).toBe("S20 S5");
      // The board is empty: the next one is hers.
      expect(c.sees(...at("S12"))).toBe("changed");
      expect(turn()).toBe("S20 S5 S12");
      expect(c.takeout()).toBe("changed");
      expect(player()).toBe(1);
    });

    it("nor for a second camera that saw them later, or that sees them come out later", () => {
      const { c, other, turn, player, clock } = takenBack(["a", "b"]);
      clock.now += 400;
      expect(other!.sees(...at("S7"))).toBe("late");
      expect(c.takeout()).toBe("late");
      clock.now += 700;
      expect(other!.takeout()).toBe("late");
      expect(player()).toBe(0);
      expect(turn()).toBe("S20 S5");
      c.sees(...at("S12"));
      other!.sees(...at("S12"));
      expect(turn()).toBe("S20 S5 S12");
    });

    it("nor when a second camera, that knew them already, sees them come out later", () => {
      const { c, other, turn, player } = takenBack(["a", "b"]);
      expect(c.takeout()).toBe("late");
      expect(other!.takeout()).toBe("late");
      expect(player()).toBe(0);
      const alone = takenBack(["a", "b"]);
      alone.c.takeout();
      alone.c.leave();
      expect(alone.other!.takeout()).toBe("late");
      expect(alone.player()).toBe(0);
      expect(turn()).toBe("S20 S5");
    });

    it("nor for a camera that starts then, or that reloads", () => {
      const { c, camera, turn, player } = takenBack();
      c.restart();
      expect(c.sees(...at("S19"))).toBe("late");
      const started = camera("z");
      started.status("watching");
      expect(started.sees(...at("S7"))).toBe("late");
      expect(started.takeout()).toBe("late");
      expect(c.takeout()).toBe("late");
      expect(player()).toBe(0);
      expect(turn()).toBe("S20 S5");
      expect(started.sees(...at("S12"))).toBe("changed");
      expect(turn()).toBe("S20 S5 S12");
    });

    it("nor for a detector without a view", () => {
      const { phone, camera, turn, player } = takenBack([]);
      expect(phone.errors()).toEqual([]);
      const rig = camera("rig");
      const dart = { type: "throw" as const, source: "rig", dart: { segment: "S3" as const } };
      rig.send({ ...dart, expect: rig.at() });
      expect(rig.errors().at(-1)).toMatchObject({ code: "game-moved" });
      rig.send({ type: "takeout", expect: rig.at() });
      expect(player()).toBe(0);
      expect(turn()).toBe("S20 S5");
      rig.send({ ...dart, expect: rig.at() });
      expect(turn()).toBe("S20 S5 S3");
    });

    describe("and the phone is away for a while after that", () => {
      /** Ann throws her last dart, Bob a whole visit, Ann a whole visit, and so on. Nobody taps. */
      const away = (dartsAway: number, tookOut: number) => {
        const g = takenBack();
        const { c } = g;
        /** Who threw what, by segment: each of them always throws at other numbers. */
        const by = { S3: 0, S17: 0, S2: 0, S6: 0, S9: 1, S12: 1, S14: 1 } as Record<Segment, number>;
        const throws = { 0: ["S3", "S17", "S2"], 1: ["S9", "S12", "S14"] } as Record<number, Segment[]>;
        let [who, thrown, inVisit] = [0, 0, 0];
        const step = () => {
          const full = thrown === 0 ? 1 : 3;
          if (inVisit === full) {
            c.takeout();
            [who, inVisit] = [1 - who, 0];
            thrown++;
          } else c.sees(...at(throws[who]![inVisit++]!));
        };
        c.goOffline();
        c.takeout();
        while (thrown < tookOut) step();
        for (let i = 0; i < dartsAway; i++) step();
        const answers = c.comeBack();
        const isRight = () =>
          g.phone.lastState().game!.turns.forEach((t, i) => {
            for (const d of Array.isArray(t) ? t : [])
              if (d.segment in by) expect(by[d.segment], `${d.segment} in turn ${i}`).toBe(i % 2);
          });
        return { ...g, step, answers, isRight };
      };

      it.each([1, 2, 3, 4].flatMap((turns) => [0, 1, 2].map((darts) => [turns, darts] as const)))(
        "for %d whole turns and %d darts: nobody gets a dart of the other",
        (turns, darts) => {
          const { step, answers, isRight, turn } = away(darts, turns);
          expect(new Set(answers)).toEqual(new Set(["late"]));
          for (let i = 0; i < 12; i++) {
            step();
            isRight();
          }
          expect(turn()).toBe("S20 S5");
        },
      );

      it("no turn: then it is sure that she throws, and it goes on", () => {
        const { step, isRight, turn, player } = away(0, 0);
        step();
        expect(turn()).toBe("S20 S5 S3");
        step();
        expect(player()).toBe(1);
        isRight();
      });

      describe("and it was away already when the win was taken back", () => {
        /** The same, but the camera loses its connection just before the correction. */
        const awayBefore = () => {
          const g = setup({ ...x01(), startScore: 60, legs: 2 });
          const c = g.camera("a");
          c.status("watching");
          c.sees(...at("S20"));
          c.sees(...at("D20"));
          c.takeout();
          c.sees(...at("S19"));
          c.sees(...at("S7"));
          expect(g.turn()).toBe("S19 S7");
          c.goOffline();
          g.phone.send({ type: "correct", turn: 0, index: 1, dart: { segment: "S5" } });
          c.takeout();
          return { ...g, c };
        };

        it("goes on when only the darts came out that were in the board", () => {
          const { c, turn, player } = awayBefore();
          expect(c.comeBack()).toEqual(["late"]);
          expect(c.sees(...at("S3"))).toBe("changed");
          expect(turn()).toBe("S20 S5 S3");
          expect(c.takeout()).toBe("changed");
          expect(player()).toBe(1);
          c.sees(...at("S9"));
          expect(turn()).toBe("S9");
        });

        it("misses a dart that it saved up as well, but still knows who throws", () => {
          const { c, turn, player } = awayBefore();
          c.sees(...at("S3"));
          expect(c.comeBack()).toEqual(["late", "late"]);
          expect(turn()).toBe("S20 S5");
          expect(c.takeout()).toBe("changed");
          expect(player()).toBe(1);
          c.sees(...at("S9"));
          expect(turn()).toBe("S9");
        });

        it("counts nothing once a whole turn went by", () => {
          const { c, turn, player } = awayBefore();
          c.sees(...at("S3"));
          c.takeout();
          expect(new Set(c.comeBack())).toEqual(new Set(["late"]));
          expect(c.sees(...at("S9"))).toBe("late");
          expect(c.takeout()).toBe("late");
          expect(player()).toBe(0);
          expect(turn()).toBe("S20 S5");
        });
      });

      it("goes on once somebody has ended the turn", () => {
        const { c, tap, next, turn, player } = away(1, 1);
        tap("S3");
        expect(turn()).toBe("S20 S5 S3");
        // Bob's darts can be in the board: they don't end Ann's turn either.
        c.takeout();
        expect(player()).toBe(0);
        next();
        expect(player()).toBe(1);
        expect(c.sees(...at("S12"))).toBe("changed");
        expect(c.takeout()).toBe("changed");
        expect(player()).toBe(0);
      });

      it("doesn't matter when another camera saw it all", () => {
        const { c, other, turn, player } = takenBack(["a", "b"]);
        c.goOffline();
        c.takeout();
        other!.takeout();
        c.sees(...at("S3"));
        other!.sees(...at("S3"));
        expect(turn()).toBe("S20 S5 S3");
        c.takeout();
        other!.takeout();
        c.sees(...at("S9"));
        other!.sees(...at("S9"));
        c.comeBack();
        expect(player()).toBe(1);
        expect(turn()).toBe("S9");
        c.sees(...at("S12"));
        other!.sees(...at("S12"));
        expect(turn()).toBe("S9 S12");
        c.takeout();
        other!.takeout();
        // From its next visit on, the phone that was away counts again too.
        expect(player()).toBe(0);
        expect(c.sees(...at("S6"))).toBe("changed");
        expect(turn()).toBe("S6");
      });

      it("doesn't matter either when another camera is watching and saw no takeout after the first one", () => {
        const { c, other, turn } = takenBack(["a", "b"]);
        c.goOffline();
        c.takeout();
        other!.takeout();
        // This one was wrong about these two.
        c.sees(...at("S3"));
        c.takeout();
        c.comeBack();
        expect(other!.sees(...at("S12"))).toBe("changed");
        expect(turn()).toBe("S20 S5 S12");
      });

      it("changes nothing in a turn that no correction went back to", () => {
        const g = setup({ ...x01(), startScore: 60, legs: 2 });
        const c = g.camera("a");
        c.status("watching");
        c.goOffline();
        c.takeout();
        c.sees(...at("S9"));
        c.takeout();
        c.comeBack();
        expect(c.sees(...at("S12"))).toBe("changed");
        expect(g.turn()).toBe("S12");
      });

      it("is over in the next game", () => {
        const { c, phone, turn } = away(1, 1);
        phone.send({ type: "game.start", config: x01() });
        c.goOffline();
        c.takeout();
        c.sees(...at("S9"));
        c.takeout();
        c.comeBack();
        expect(c.sees(...at("S12"))).toBe("changed");
        expect(turn()).toBe("S12");
      });
    });

    it("people can go on at once, and end the turn", () => {
      const { c, tap, next, turn, player } = takenBack();
      tap("S15");
      expect(turn()).toBe("S20 S5 S15");
      // Her turn is complete: now the darts that come out end it.
      expect(c.takeout()).toBe("changed");
      expect(player()).toBe(1);
      const early = takenBack();
      early.next();
      expect(early.player()).toBe(1);
      early.c.visitOver();
      expect(early.c.sees(...at("S9"))).toBe("changed");
      expect(early.turn()).toBe("S9");
      next();
    });

    it("nothing changes for the camera when the next player hasn't thrown", () => {
      const g = setup({ ...x01(), startScore: 60, legs: 2 });
      const c = g.camera("a");
      c.status("watching");
      c.sees(...at("S20"));
      c.sees(...at("D20"));
      c.takeout();
      g.phone.send({ type: "correct", turn: 0, index: 1, dart: { segment: "S5" } });
      expect(c.sees(...at("S12"))).toBe("changed");
      expect(g.turn()).toBe("S20 S5 S12");
    });
  });

  it("never gives a dart to who didn't throw it, in random evenings", () => {
    let [dropped, addedAfter] = [0, 0];
    for (let evening = 0; evening < 150; evening++) {
      let state = evening + 1;
      const r = () => (state = (state * 48271) % 2147483647) / 2147483647;
      const pick = (items: readonly Segment[]) => items[Math.floor(r() * items.length)]!;
      const g = setup({ ...x01(), startScore: 60, legs: 5 });
      const cameras = [g.camera("a"), ...(r() < 0.5 ? [g.camera("b")] : [])];
      const watch = () => cameras.forEach((c) => c.status("watching"));
      /** Who threw it, by where it landed: no two are in the same place. */
      const by = new Map<string, number>();
      /** Who stands at the board, and how many darts are in it. */
      let [thrower, inBoard, n] = [0, 0, 0];
      let waits = false;
      watch();
      for (let step = 0; step < 60 && !g.phone.lastState().game!.summary.finished; step++) {
        const { summary, turns } = g.phone.lastState().game!;
        const what = r();
        if (inBoard === 3 || (inBoard > 0 && (summary.turnClosed || waits))) {
          for (const c of cameras) c.takeout();
          [inBoard, waits] = [0, false];
          thrower = g.player();
        } else if (what < 0.7 || summary.turnIndex === 0) {
          const { scores, currentPlayer } = summary;
          const s = scores[currentPlayer] === 40 ? "D20" : pick(["S20", "S19", "S5", "S1"]);
          const { x, y } = segmentCenter(s);
          const place = [x + ++n / 10, y] as const;
          by.set(`${Math.round(place[0] * 10) / 10} ${Math.round(place[1] * 10) / 10}`, thrower);
          inBoard++;
          const had = JSON.stringify(turns);
          for (const c of cameras) c.sees(...place);
          if (dropped > 0 && JSON.stringify(g.phone.lastState().game!.turns) !== had) addedAfter++;
          g.clock.now += 2500;
          watch();
        } else {
          // Mostly a winning dart that wasn't one, or the other way around.
          const before = g.phone.lastState().game!;
          const turn = summary.turnIndex - (what < 0.95 ? 1 : 0);
          const darts = turn < before.firstTurn ? before.previous!.darts : before.turns[turn - before.firstTurn]!;
          const index = Array.isArray(darts) ? Math.max(0, darts.length - 1) : 0;
          const was = Array.isArray(darts) ? darts[index]?.segment : undefined;
          g.phone.send({ type: "correct", turn, index, dart: { segment: was === "D20" ? "S3" : "D20" } });
          if (g.phone.lastState().game!.summary.turnIndex < summary.turnIndex) {
            dropped++;
            // Whoever threw those stops, and takes them out.
            waits = inBoard > 0;
          }
          if (inBoard === 0) thrower = g.player();
        }
        const game = g.phone.lastState().game!;
        const { leg } = game.summary;
        game.turns.forEach((t, i) => {
          const player = (leg + i) % 2;
          for (const d of Array.isArray(t) ? t : [])
            if (d.x !== undefined) expect(by.get(`${d.x} ${d.y}`), `evening ${evening}, step ${step}`).toBe(player);
        });
      }
    }
    expect({ dropped: dropped > 50, addedAfter: addedAfter > 200 }).toEqual({ dropped: true, addedAfter: true });
  });
});

describe("a person fixes a dart on a camera's page or a remote", () => {
  type Camera = ReturnType<ReturnType<typeof setup>["camera"]>;
  type Spot = readonly [number, number];
  const SCORE = ["T20", "S5", "S1"] as const;
  /** The visit as the page shows it. */
  const was = (g: ReturnType<typeof setup>, turn = -1) => {
    const { id, turns } = g.phone.lastState().game!;
    return { game: id, darts: (turns.at(turn) as { segment: Segment }[]).map((d) => d.segment) };
  };
  const manual = { source: "manual" };
  const code = (c: { inbox: ServerMessage[] }) => {
    const last = c.inbox.at(-1)!;
    return last.type === "error" ? last.code : last.type;
  };

  it("takes it from a camera's page only when a person did it", () => {
    const g = setup();
    const a = g.camera("a");
    a.sees(...S20);
    const to = { turn: 0, index: 0, dart: { segment: "S5" as Segment } };
    for (const source of [undefined, "knurl-onnx", "Manual"]) {
      a.send({ type: "correct", ...to, ...(source && { source }) });
      expect(code(a)).toBe("forbidden");
      a.send({ type: "remove", turn: 0, index: 0, ...(source && { source }) });
      expect(code(a)).toBe("forbidden");
    }
    expect(g.turn()).toBe("S20");
    a.send({ type: "correct", ...to, ...manual });
    expect(g.turn()).toBe("S5");
    expect(g.phone.lastState().cause).toMatchObject({
      command: { type: "correct", source: "manual" },
      by: { role: "camera" },
    });
  });

  it.each(["correct", "remove"] as const)(
    "keeps what a person did on a camera's page, whatever another camera sees: %s",
    (type) => {
      const g = setup();
      const [a, b, c] = ["a", "b", "c"].map((id) => g.camera(id)) as [Camera, Camera, Camera];
      a.sees(...S20);
      g.clock.now += 100;
      a.send({
        type,
        turn: 0,
        index: 0,
        ...(type === "correct" && { dart: { segment: "S5" } }),
        ...manual,
      } as ClientMessageInput);
      const fixed = type === "correct" ? "S5" : "";
      expect(g.turn()).toBe(fixed);
      // Right after it, when a camera may still change a dart of its own, and later.
      for (const [other, ms] of [
        [b, 200],
        [c, 3000],
      ] as const) {
        g.clock.now += ms;
        expect(other.sees(1, -108)).toBe("merged");
        expect(g.turn()).toBe(fixed);
      }
      // The next dart is a new one for all of them.
      expect([a, b, c].map((x) => x.sees(...D3))).toEqual(["changed", "merged", "merged"]);
      expect(g.turn()).toBe(`${fixed} D3`.trim());
      expect(b.errors()).toEqual([]);
    },
  );

  it("tells the training pictures that a person did it", () => {
    const changes: boolean[] = [];
    const g = setup(x01(), { onGame: ({ byPerson }) => changes.push(byPerson) });
    const [a, b] = [g.camera("a"), g.camera("b")];
    a.sees(...S20);
    a.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S5" }, ...manual });
    a.send({ type: "remove", turn: 0, index: 0, ...manual });
    expect(changes.slice(-3)).toEqual([false, true, true]);
    // What two cameras make of a dart together is theirs.
    g.next();
    a.sees(14.97, -100.9);
    g.clock.now += 400;
    b.sees(18.92, -100.27);
    expect([g.turn(), changes.at(-1)]).toEqual(["T1", false]);
  });

  it.each(["correct", "remove", "undo"] as const)("goes on with a match that a wrong dart had won: %s", (type) => {
    const g = setup({ kind: "x01", players: ["Ann", "Bob"], startScore: 40 });
    const a = g.camera("a");
    a.sees(0, -166);
    expect(g.phone.lastState().game!.summary.finished).toBe(true);
    if (type === "undo") g.phone.send({ type });
    else
      a.send({
        type,
        turn: 0,
        index: 0,
        ...(type === "correct" && { dart: { segment: "S20" } }),
        ...manual,
      } as ClientMessageInput);
    const { summary } = g.phone.lastState().game!;
    expect([summary.finished, summary.winner, g.turn()]).toEqual([false, null, type === "correct" ? "S20" : ""]);
    expect(g.player()).toBe(0);
  });

  it("refuses to put a dart back that would take away one that was thrown since", () => {
    const g = setup({ kind: "x01", players: ["Ann", "Bob"], startScore: 32, legs: 2 });
    const D16 = { segment: "D16" as const };
    g.phone.send({ type: "throw", dart: D16 });
    g.next();
    g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S16" } });
    const back = () => ({ type: "correct", turn: 0, index: 0, dart: D16, was: was(g), takesNone: true }) as const;
    const before = back();
    g.phone.send({ type: "throw", dart: { segment: "S3" } });
    // It came in just before the tap.
    g.phone.send(before);
    expect([code(g.phone), g.turn(0)]).toEqual(["no-such-dart", "S16 S3"]);
    // By hand people can still do it: the page asks first then.
    g.phone.send({ type: "correct", turn: 0, index: 0, dart: D16 });
    expect(g.turn(0)).toBe("D16");
  });

  it.each(["correct", "remove"] as const)(
    "%s that nobody was asked about takes no dart away that crossed it",
    (type) => {
      const g = setup({ kind: "x01", players: ["Ann", "Bob"], startScore: 40, legs: 2 });
      g.phone.send({ type: "throw", dart: { segment: "D20" } });
      g.next();
      const at = { turn: 0, index: 0, was: { game: g.phone.lastState().game!.id, darts: ["D20" as const] } };
      const fix = (more: object) =>
        g.phone.send({
          ...{ type, ...at, ...more },
          ...(type === "correct" && { dart: { segment: "S20" } }),
        } as ClientMessageInput);
      // Bob's first dart of the next leg.
      g.phone.send({ type: "throw", dart: { segment: "S5" } });
      fix({ takesNone: true });
      expect([code(g.phone), g.turn(0), g.player()]).toEqual(["no-such-dart", "S5", 1]);
      // After the question, which comes now, people can still do it.
      fix({});
      expect([g.turn(0), g.player()]).toEqual([type === "correct" ? "S20" : "MISS", 0]);
    },
  );

  describe("an undo", () => {
    const at = (g: ReturnType<typeof setup>) => {
      const { id, summary, turns } = g.phone.lastState().game!;
      return { game: id, turn: summary.turnIndex, darts: dartsIn(turns.at(-1)!) };
    };
    const tap = (g: ReturnType<typeof setup>, ...segments: Segment[]) => {
      for (const segment of segments) g.phone.send({ type: "throw", dart: { segment } });
    };

    it("that crosses the next player's first dart is refused", () => {
      const g = setup();
      tap(g, "S20", "S20", "S1");
      g.next();
      const seen = at(g);
      tap(g, "T20");
      g.phone.send({ type: "undo", id: "undo", seen });
      expect(g.phone.errors().at(-1)).toMatchObject({ code: "game-moved", id: "undo" });
      expect([g.turn(1), g.player()]).toEqual(["T20", 1]);
      // With the score as it is now it works.
      g.phone.send({ type: "undo", seen: at(g) });
      expect([g.turn(1), g.player()]).toEqual(["", 1]);
    });

    it("that crosses another dart of the same turn, a Next or a new game is refused", () => {
      const g = setup();
      tap(g, "S20");
      const seen = at(g);
      tap(g, "S5");
      g.phone.send({ type: "undo", seen });
      expect([code(g.phone), g.turn()]).toEqual(["game-moved", "S20 S5"]);
      const before = at(g);
      g.next();
      g.phone.send({ type: "undo", seen: before });
      expect(g.player()).toBe(1);
      const last = at(g);
      g.phone.send({ type: "game.start", config: x01() });
      tap(g, "S1");
      g.phone.send({ type: "undo", seen: { ...last, turn: 9 } });
      expect(g.turn()).toBe("S1");
    });

    it("pressed twice, before the page heard of the first one, still takes back two", () => {
      const g = setup();
      tap(g, "S20", "S5", "S1");
      const seen = at(g);
      for (let i = 0; i < 2; i++) g.phone.send({ type: "undo", seen });
      expect(g.turn()).toBe("S20");
      // As with a total and its Next.
      g.next();
      const later = at(g);
      for (let i = 0; i < 2; i++) g.phone.send({ type: "undo", seen: later });
      expect([g.turn(), g.player()]).toEqual(["", 0]);
      expect(g.phone.errors()).toEqual([]);
    });
  });

  it("puts it back when nothing was thrown since", () => {
    const g = setup({ kind: "x01", players: ["Ann", "Bob"], startScore: 32, legs: 2 });
    g.phone.send({ type: "throw", dart: { segment: "S16" } });
    g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "D16" }, was: was(g), takesNone: true });
    expect(g.turn(0)).toBe("D16");
  });

  describe("no dart", () => {
    it("moves the others up, makes room for one more, and tells pages in words that they know", () => {
      const g = setup();
      const a = g.camera("a");
      for (const at of [T20, S11, D3] as Spot[]) {
        a.sees(...at);
        g.clock.now += 3000;
      }
      g.phone.send({ type: "remove", turn: 0, index: 1, was: was(g) });
      expect(g.turn()).toBe("T20 D3");
      expect(g.phone.lastState().cause!.command).toEqual({ type: "undo" });
      // A camera wants to know where it was.
      const [x, y] = S11;
      expect(g.phone.lastState().cause!.noDart).toMatchObject({ segment: "S11", x, y });
      expect(a.sees(0, 150)).toBe("changed");
      expect(g.turn()).toBe("T20 D3 S3");
      a.takeout();
      expect(g.player()).toBe(1);
      // In a turn that is over it is a miss.
      g.phone.send({ type: "remove", turn: 0, index: 0 });
      expect(g.turn(0)).toBe("MISS D3 S3");
      expect(g.phone.lastState().cause!.command).toEqual({
        ...{ type: "correct", turn: 0, index: 0, dart: { segment: "MISS" }, source: "manual" },
      });
      expect(g.phone.lastState().cause!.noDart).toBeUndefined();
    });

    it.each([false, true])(
      "doesn't come back while the cameras still see it, with a restart of the server: %s",
      (restart) => {
        const g = setup();
        const [a, b] = [g.camera("a"), g.camera("b")];
        const LOGO = S11;
        a.sees(...LOGO);
        b.sees(-129, 1);
        g.clock.now += 3000;
        if (restart) {
          g.restartServer();
          for (const c of [a, b]) c.status("watching");
        }
        g.phone.send({ type: "remove", turn: 0, index: 0 });
        // One camera looks from scratch, and counts what it sees.
        g.clock.now += 3000;
        b.restart();
        expect(b.sees(-129, 1)).toBe("merged");
        expect(g.turn()).toBe("");
        for (const at of [T20, D3] as Spot[]) {
          expect([a.sees(...at), b.sees(...at)]).toEqual(["changed", "merged"]);
          g.clock.now += 3000;
        }
        expect(g.turn()).toBe("T20 D3");
      },
    );

    it("stays gone for a camera that thought the board was empty, unlike a dart that was taken back", () => {
      for (const [take, left] of [
        ["remove", "T20"],
        ["undo", "T20 S11"],
      ] as const) {
        const g = setup();
        const a = g.camera("a");
        for (const at of [T20, S11] as Spot[]) {
          a.sees(...at);
          g.clock.now += 3000;
        }
        g.phone.send(take === "undo" ? { type: "undo" } : { type: "remove", turn: 0, index: 1 });
        g.phone.send({ type: "takeout" });
        g.undo();
        a.visitOver();
        a.sees(...S11);
        expect(g.turn(), take).toBe(left);
      }
    });

    it("stays gone for the only camera when its page is loaded again", () => {
      const g = setup();
      const a = g.camera("a");
      for (const at of [T20, S11] as Spot[]) {
        a.sees(...at);
        g.clock.now += 3000;
      }
      g.phone.send({ type: "remove", turn: 0, index: 1 });
      a.restart();
      expect([a.sees(...T20), a.sees(...S11)]).toEqual(["merged", "merged"]);
      expect(a.sees(...D3)).toBe("changed");
      expect(g.turn()).toBe("T20 D3");
    });

    it("leaves the darts that moved up with the cameras: together they still know best", () => {
      const g = setup();
      const [a, b] = [g.camera("a"), g.camera("b")];
      a.sees(...S11);
      b.sees(...S11);
      g.clock.now += 3000;
      // On one side of the wire between 20 and 1 for this camera, and further on the other side for the next.
      a.sees(14.97, -100.9);
      g.clock.now += 100;
      g.phone.send({ type: "remove", turn: 0, index: 0 });
      expect(g.turn()).toBe("T20");
      g.clock.now += 300;
      b.sees(18.92, -100.27);
      expect(g.turn()).toBe("T1");
    });

    it("doesn't add what a camera saw before it, without knowing of it", () => {
      const g = setup();
      const a = g.camera("a");
      a.sees(...T20);
      const { seq } = a.lastState();
      g.phone.send({ type: "remove", turn: 0, index: 0 });
      g.clock.now += 3000;
      expect(a.sees(...D3, 0.9, { ...a.at(), seq })).toBe("late");
      expect(a.sees(...S11)).toBe("changed");
      expect(g.turn()).toBe("S11");
    });

    it("ends the question whether the darts are out, and that one about a fourth dart", () => {
      const g = setup();
      const [a, b] = [g.camera("a"), g.camera("b")];
      for (const at of [T20, S11, D3] as Spot[]) {
        for (const c of [a, b]) c.status("watching");
        for (const c of [a, b]) c.sees(...at);
        g.clock.now += 3000;
      }
      a.sees(60, 60);
      expect(g.phone.lastState().fourthDart).toBe(0);
      g.phone.send({ type: "remove", turn: 0, index: 1 });
      expect(g.phone.lastState().fourthDart).toBeUndefined();

      const q = setup();
      const c = q.camera("c");
      const ask = () =>
        c.send({ type: "camera.status", status: "watching", view: "c", asksDartsOut: true, doubtsDartsOut: true });
      c.sees(...T20);
      q.clock.now += 3000;
      ask();
      expect(q.phone.lastState().dartsOut).toBe(0);
      c.sees(...D3);
      q.phone.send({ type: "remove", turn: 0, index: 1 });
      // One dart again, as when it asked; but that was before.
      ask();
      expect(q.phone.lastState().dartsOut).toBeUndefined();
    });

    it("gives no darts of the next leg to another player when it takes back a win", () => {
      const g = setup({ ...x01(), startScore: 40, legs: 2 });
      const a = g.camera("a");
      a.sees(0, -165);
      g.clock.now += 3000;
      a.takeout();
      a.sees(...S11);
      g.clock.now += 3000;
      g.phone.send({ type: "remove", turn: 0, index: 0 });
      expect([g.turn(), g.player()]).toEqual(["MISS", 0]);
      // Bob's dart is still in the board, and nobody's.
      expect(a.sees(...D3)).toBe("late");
      expect(a.takeout()).toBe("late");
      expect([g.turn(), g.player()]).toEqual(["MISS", 0]);
      expect(a.sees(...D3)).toBe("changed");
    });
  });

  describe("another dart by now", () => {
    const three = () => {
      const g = setup();
      for (const s of SCORE) g.tap(s);
      return { ...g, seen: was(g) };
    };

    it("changes nothing when somebody was first, and says so", () => {
      const g = three();
      const other = g.camera("other");
      // Two people take out the same dart. The one after it isn't meant.
      g.phone.send({ type: "remove", turn: 0, index: 1, was: g.seen });
      other.send({ type: "remove", turn: 0, index: 1, was: g.seen, ...manual });
      expect([g.turn(), code(other)]).toEqual(["T20 S1", "no-such-dart"]);
      // Two people correct one.
      const seen = was(g);
      g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" }, was: seen });
      other.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S1" }, was: seen, ...manual });
      expect([g.turn(), code(other)]).toEqual(["S20 S1", "no-such-dart"]);
      // The same two again, with what is there now.
      other.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S1" }, was: was(g), ...manual });
      expect(g.turn()).toBe("S1 S1");
    });

    it("tells two equal darts apart by the ones before them", () => {
      const g = setup();
      for (const s of ["T20", "S5", "S5"] as const) g.tap(s);
      const seen = was(g);
      for (let i = 0; i < 2; i++) g.phone.send({ type: "remove", turn: 0, index: 1, was: seen });
      expect(g.turn()).toBe("T20 S5");
    });

    it("doesn't mind a dart that came after them, or the end of the turn", () => {
      const g = setup();
      g.tap("T20");
      const seen = was(g);
      g.tap("S5");
      g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" }, was: seen });
      expect(g.turn()).toBe("S20 S5");
      const now = was(g);
      g.next();
      g.phone.send({ type: "correct", turn: 0, index: 1, dart: { segment: "S1" }, was: now });
      expect(g.turn(0)).toBe("S20 S1 MISS");
    });

    it("never changes a dart of another game", () => {
      const g = three();
      g.phone.send({ type: "game.start", config: x01() });
      for (const s of SCORE) g.tap(s);
      g.phone.send({ type: "remove", turn: 0, index: 0, was: g.seen });
      g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S1" }, was: g.seen });
      expect(g.turn()).toBe(SCORE.join(" "));
      expect(g.phone.errors()).toMatchObject([{ code: "no-such-dart" }, { code: "no-such-dart" }]);
    });

    it("tells nobody what somebody saw before it", () => {
      const g = three();
      g.phone.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S1" }, was: g.seen });
      expect(g.phone.lastState().cause!.command).not.toHaveProperty("was");
    });
  });
});
