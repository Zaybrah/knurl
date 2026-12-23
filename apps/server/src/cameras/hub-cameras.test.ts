/** Several cameras in one game, through the hub: what they send, and what people do meanwhile. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { segmentAt, segmentCenter, type Segment } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";
import { reportsOf, type Reading, type SimulatedCamera, type Thrown } from "./simulated";

type State = Extract<ServerMessage, { type: "state" }>;

function setup(config: Extract<ClientMessageInput, { type: "game.start" }>["config"] = x01()) {
  const clock = { now: 1_000_000 };
  const store = new Store(":memory:");
  const newHub = () => new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9 });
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
    const send = (m: { type: "throw"; dart: object; source: string } | { type: "takeout" }, expectAt = at()) => {
      const op = `op${ops++}`;
      const seq = old ? undefined : c.lastState().seq;
      return post({
        ...m,
        id: op,
        op,
        view: { id, visit, ...(m.type === "throw" && { dart: ++dart }), ...(seq !== undefined && { seq }) },
        expect: expectAt,
      } as ClientMessageInput);
    };
    return {
      ...c,
      at,
      /** Reports a dart; the answer is "changed" when the game changed. */
      sees: (x: number, y: number, confidence = 0.9, expectAt?: ReturnType<typeof at>) =>
        send({ type: "throw", source: "knurl-onnx", dart: { segment: segmentAt(x, y), x, y, confidence } }, expectAt),
      takeout: () => {
        const answer = send({ type: "takeout" });
        visit++;
        dart = 0;
        return answer;
      },
      restart: () => {
        id += "+";
        visit = 0;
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

  it("never changes what a person did, whatever the cameras send", () => {
    let seed = 11;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
    let reports = 0;
    for (let game = 0; game < 150; game++) {
      const g = setup({ kind: "cricket", players: ["Ann", "Bob"] });
      const cameras = ["a", "b", "c"].map((id) => g.camera(id));
      /** Darts of the current turn that a person entered or changed. */
      let hand = new Set<number>();
      const spots = Array.from({ length: 5 }, () => [random() * 80 - 40, random() * 80 - 140] as const);
      const darts = () => g.phone.lastState().game!.turns.at(-1) as { segment: Segment }[];
      for (let step = 0; step < 40; step++) {
        g.clock.now += random() * 1200;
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
          expect(darts().length).toBeGreaterThanOrEqual(n);
        } else if (action < 0.8) {
          if (n < 3) hand.add(n);
          g.tap(segmentAt(...pick(spots)));
        } else if (action < 0.87 && n > 0) {
          const i = Math.floor(random() * n);
          hand.add(i);
          g.correct(i, segmentAt(...pick(spots)));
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
  });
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
    a.sees(...S11);
    b.sees(...S11);
    g.clock.now += 3000;
    expect(a.sees(...T20)).toBe("changed");
    g.clock.now += 300;
    expect(a.sees(...D3)).toBe("held");
    g.clock.now += 1000;
    return { ...g, a, b };
  };

  it("counts when that phone drops out, as with one camera", () => {
    const g = start();
    g.b.leave();
    expect(g.turn()).toBe("S11 T20 D3");
    expect(g.a.takeout()).toBe("changed");
    expect(g.turn(-2)).toBe("S11 T20 D3");
    // It stays one dart for the phone that comes back and saw it too.
    g.undo();
    g.b.rejoin();
    expect(g.b.sees(...T20)).toBe("merged");
    g.clock.now += 3000;
    expect(g.b.sees(...D3)).toBe("merged");
    expect(g.turn()).toBe("S11 T20 D3");
  });

  it.each<[string, (g: ReturnType<typeof start>) => void, string]>([
    ["entered it", (g) => g.tap("D3"), "S11 T20 D3"],
    ["entered it as another segment", (g) => g.tap("S3"), "S11 T20 S3"],
    ["took back a dart", (g) => g.undo(), "S11"],
  ])("doesn't when someone %s", (_, touch, turn) => {
    const g = start();
    touch(g);
    g.b.leave();
    expect(g.turn()).toBe(turn);
  });

  it("stays held when that phone had time to see it, and didn't", () => {
    const g = start();
    g.clock.now += 20_000;
    g.b.leave();
    expect(g.turn()).toBe("S11 T20");
    expect(g.a.sees(60, 60)).toBe("changed");
    expect(g.turn()).not.toContain("D3");
  });

  it("stays held while a third camera is watching", () => {
    const g = start();
    g.camera("c").sees(...S11);
    g.b.leave();
    expect(g.turn()).toBe("S11 T20");
  });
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
