/**
 * Darts that leave the board after a person ended their turn. With the real parts of the camera page, joined as in
 * Camera.tsx, and the real server.
 *
 * The normal test run plays a few evenings. For more, with the numbers:
 *   EVENINGS=300 pnpm --filter @knurl/web exec vitest run lateTakeout
 */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { Together, TurnTracker, type DetectorEvent, type FrameResult } from "@knurl/protocol/detector";
import { segmentAt, type Segment } from "@knurl/rules";
import { describe, expect, it, vi } from "vitest";
import { Hub } from "../../server/src/hub";
import { Store } from "../../server/src/store";
import { cameraViews } from "./cameraView";
import { EmptyFirst, looksEmpty } from "./emptyFirst";
import { expectFrom, withPending, type Expect, type QueueInput, type QueuedCommand } from "./pending";
import { visitEnds } from "./visitEnds";

type State = Extract<ServerMessage, { type: "state" }>;
type Tip = FrameResult["darts"][number];
const tip = (x: number, y: number, confidence = 0.9): Tip => ({
  ...{ boardX: x, boardY: y, confidence },
  segment: segmentAt(x, y),
});
const FRAME_MS = 200;

// Longer than the usual 30 seconds on a busy computer.
vi.setConfig({ testTimeout: 600_000 });

interface Looks {
  look(tips: Tip[] | null): void;
  deliver(): void;
}

/** A room with a remote. Messages arrive at the next look, as over a network. */
function room() {
  const clock = { now: 1_000_000 };
  const hub = new Hub(new Store(":memory:"), { now: () => clock.now, burst: 1e9, roomBurst: 1e9 });
  const code = hub.createRoom();
  const join = (role: "remote" | "camera", got: (m: ServerMessage) => void) => {
    const session = hub.open({ send: (m) => got(m as ServerMessage), close: () => undefined });
    session.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: code, role }));
    return session;
  };
  let state!: State;
  /** What a camera ended, from its own look at the board. */
  const ended: { turn: number; darts: number }[] = [];
  /** The turns in which a camera counted a dart. */
  const saw = new Set<number>();
  const remote = join("remote", (m) => {
    if (m.type !== "state") return;
    const command = m.cause?.by.role === "camera" ? m.cause.command : null;
    if (command?.type === "throw" && command.source !== "manual") saw.add(m.game!.summary.turnIndex);
    if (command?.type === "takeout" && command.source !== "manual") {
      const turn = state.game!.turns.at(-1)!;
      ended.push({ turn: state.game!.summary.turnIndex, darts: Array.isArray(turn) ? turn.length : turn.darts });
    }
    state = m;
  });
  const person = (m: ClientMessageInput) => remote.message(JSON.stringify(m));
  person({ type: "game.start", config: { kind: "cricket", players: ["Ann", "Bob"] } });
  const cameras: Looks[] = [];
  const turn = () => state.game!.summary.turnIndex;
  const darts = () => (state.game!.turns.at(-1) as { segment: Segment }[]).map((d) => d.segment);
  return {
    clock,
    join,
    cameras,
    ended,
    saw,
    turn,
    darts,
    person,
    tap: (segment: Segment, at?: { x: number; y: number }) => person({ type: "throw", dart: { segment, ...at } }),
    next: () => person({ type: "takeout" }),
    noDart: (index: number) => {
      const was = { game: state.game!.id, darts: darts() };
      person({ type: "remove", turn: turn(), index, was });
    },
    /** Every camera looks this often. `null`: somebody is in front of the board. */
    looks: (times: number, ...tips: (Tip[] | null)[]) => {
      for (let i = 0; i < times; i++) {
        clock.now += FRAME_MS;
        cameras.forEach((c, n) => c.look(tips.length > 1 ? tips[n]! : tips[0]!));
      }
      cameras.forEach((c) => c.deliver());
    },
  };
}
type Room = ReturnType<typeof room>;

/** A phone with the camera page open. */
function camera({ join, clock, cameras }: Pick<Room, "join" | "clock" | "cameras">) {
  let id = 0;
  // Of its own: the server takes the same one twice for a message that was sent again.
  const me = cameras.length;
  const newId = () => `c${me}-${id++}`;
  const inbox: ServerMessage[] = [];
  let session: ReturnType<typeof join> | null = null;
  let synced = false;
  let last: State | null = null;
  let pending: QueuedCommand[] = [];
  const ahead = () => {
    if (!last?.game) return null;
    const { game } = withPending(last.game, pending);
    return { game, expect: expectFrom(last.game.id, game), seq: last.seq };
  };
  const views = cameraViews(newId);
  const ends = visitEnds();
  const first = new EmptyFirst(
    () => {
      const now = ahead();
      return now ? `${now.expect.game} ${now.expect.turn}` : null;
    },
    () => undefined,
    views.emptyBoard,
    () => ahead()?.expect.darts ?? 0,
    (left) => left === null && ends.countsAgain(),
  );
  const tracker = new TurnTracker();
  const together = new Together();
  let endedSince = false;
  let doubts = false;
  let empty = 0;
  let toldAt = 0;
  const over = () => {
    tracker.visitOver();
    endedSince = true;
    doubts = false;
  };
  ends.follow(
    {
      visitOver: over,
      visitBack: () => {
        tracker.visitBack();
        endedSince = false;
      },
      noDart: (d) => {
        tracker.noDart(d);
        together.noDart(d);
      },
      newGame: over,
    },
    first,
  );
  const queue = (command: QueueInput & { source?: string }, at: Expect) => {
    const before = pending.at(-1)?.op;
    const op = newId();
    const queued = { ...command, id: op, op, expect: { ...at, ...(before && { after: before }) } } as QueuedCommand;
    pending.push(queued);
    if (synced) session?.message(JSON.stringify(queued));
  };
  const deliver = () => {
    for (const m of inbox.splice(0)) {
      ends.received(m);
      if (m.type === "ack") pending = pending.filter((p) => p.op !== m.op);
      if (m.type === "error") pending = [];
      if (m.type !== "state") continue;
      last = m;
      const op = (m.cause?.command as { op?: string } | undefined)?.op;
      pending = pending.filter((p) => p.op !== op && !m.applied?.includes(p.op));
      if (synced) continue;
      synced = true;
      for (const p of pending) session?.message(JSON.stringify(p));
    }
  };
  const connect = () => {
    session = join("camera", (m) => void inbox.push(m));
    deliver();
  };
  const event = (e: DetectorEvent) => {
    if (first.passes(e)) {
      const now = ahead();
      const view = views.of(e, now && { game: now.expect.game, turn: now.expect.turn, seq: now.seq });
      if (now && e.type === "dart") {
        const { segment, x, y, confidence } = e.dart;
        const dart = { segment: segment as Segment, x: x!, y: y!, confidence: confidence! };
        queue({ type: "throw", dart, source: "knurl-onnx", view }, now.expect);
      } else if (now && e.type === "takeout") queue({ type: "takeout", view }, now.expect);
    }
    if (e.type === "unsure") doubts = e.unsure;
    ends.event(e);
  };
  const self = {
    deliver,
    look: (tips: Tip[] | null) => {
      deliver();
      const darts = tips ?? [];
      const frame = {
        boardFound: tips !== null,
        darts: darts.filter((d) => d.confidence >= 0.3),
        others: darts.filter((d) => d.confidence < 0.3),
      };
      first.look(frame);
      empty = looksEmpty(frame) ? empty + 1 : 0;
      if (empty >= 3) views.emptyBoard();
      const events = tracker.update(together.look(frame, clock.now).frame, clock.now);
      together.heard(events);
      if (endedSince) tracker.wasThere();
      if (frame.boardFound) endedSince = false;
      events.forEach(event);
      if (clock.now - toldAt < 1000) return;
      toldAt = clock.now;
      const status = frame.boardFound ? "watching" : "no-board";
      const said = { type: "camera.status", status, view: views.id(), ...(doubts && { doubtsDartsOut: true }) };
      if (synced) session?.message(JSON.stringify(said));
    },
    tap: (segment: Segment) => {
      deliver();
      queue({ type: "throw", dart: { segment }, source: "manual", view: views.ofTap() }, ahead()!.expect);
    },
    dartsOut: () => {
      deliver();
      const { expect: at } = ahead()!;
      queue({ type: "takeout", source: "manual" }, at);
      ends.clear(at.turn);
    },
    boardIsEmpty: () => ends.boardIsEmpty(),
    offline: () => {
      deliver();
      session?.close();
      session = null;
      synced = false;
    },
    online: connect,
  };
  connect();
  event({ type: "status", status: "starting" });
  cameras.push(self);
  return self;
}

/** Ann is up, and the camera has seen the empty board. */
function setup(cameras = 1) {
  const r = room();
  const [phone, other] = Array.from({ length: cameras }, () => camera(r));
  r.looks(12, []);
  return { ...r, phone: phone!, other: other! };
}

const DARTS = [tip(0, -103), tip(120, 0), tip(0, 60)];
const OLD = { clear: tip(60, 90, 0.9), weak: tip(60, 90, 0.38) };
/** Long enough for everything old to be forgotten. */
const LONG = 60;

describe("a turn after one that a person ended", () => {
  for (const [name, old] of Object.entries(OLD))
    for (const how of ["Darts out on the phone", "Next on a remote"])
      it(`goes on when a ${name} old dart leaves the board, after ${how}`, () => {
        const r = setup();
        r.looks(5, [old]);
        expect(r.darts()).toEqual([old.segment]);
        if (how.startsWith("Next")) r.next();
        else r.phone.dartsOut();
        r.looks(10, [old]);
        expect(r.turn()).toBe(1);
        r.phone.tap("T20");
        r.looks(10, [old]);
        r.looks(LONG, null);
        r.looks(LONG, []);
        expect([r.turn(), r.darts()]).toEqual([1, ["T20"]]);
        r.phone.tap("S5");
        r.looks(LONG, []);
        expect([r.turn(), r.darts()]).toEqual([1, ["T20", "S5"]]);
        // What the camera sees now counts as ever.
        r.looks(5, [DARTS[2]!]);
        r.looks(5, []);
        expect(r.turn()).toBe(2);
        expect(r.ended).toEqual([{ turn: 1, darts: 3 }]);
      });

  it("goes on when somebody was in front of the board until its first dart was tapped", () => {
    for (const inBoard of [[], [DARTS[0]!]]) {
      const r = setup();
      for (const n of [1, 2, 3]) r.looks(5, DARTS.slice(0, n));
      r.looks(10, null);
      r.next();
      r.looks(10, null);
      r.tap("S20");
      r.looks(LONG, inBoard);
      r.looks(LONG, []);
      // The camera sees a dart there, which is another one than the tapped one.
      if (inBoard.length === 0) expect([r.turn(), r.darts(), r.ended]).toEqual([1, ["S20"], []]);
      else expect(r.ended.filter((e) => e.turn === 0)).toEqual([]);
    }
  });

  it("goes on when the phone wasn't connected as somebody pressed Next", () => {
    const r = setup();
    r.looks(5, DARTS.slice(0, 1));
    r.phone.offline();
    r.next();
    r.tap("S20");
    r.looks(2, DARTS.slice(0, 1));
    r.phone.online();
    r.looks(LONG, []);
    expect([r.turn(), r.darts(), r.ended]).toEqual([1, ["S20"], []]);
  });

  it("goes on when somebody said that the board is empty, and what the camera saw there goes", () => {
    const r = setup();
    r.looks(5, [OLD.clear]);
    r.phone.boardIsEmpty();
    r.looks(LONG, []);
    expect([r.turn(), r.darts(), r.ended]).toEqual([0, [OLD.clear.segment], []]);
  });

  it("goes on with a second camera in the room", () => {
    const r = setup(2);
    r.looks(5, [OLD.clear], []);
    r.next();
    r.looks(10, [OLD.clear], []);
    r.tap("T20");
    r.looks(LONG, []);
    expect([r.turn(), r.darts(), r.ended]).toEqual([1, ["T20"], []]);
  });

  it("goes on when print leaves that somebody had marked as no dart", () => {
    const r = setup();
    r.looks(5, [OLD.clear]);
    r.noDart(0);
    r.looks(5, [OLD.clear]);
    expect(r.darts()).toEqual([]);
    r.looks(5, [OLD.clear, DARTS[0]!]);
    expect(r.darts()).toEqual(["T20"]);
    r.next();
    r.looks(5, [OLD.clear, DARTS[0]!]);
    r.tap("S5");
    r.looks(LONG, [OLD.clear]);
    r.looks(LONG, []);
    expect([r.turn(), r.darts(), r.ended]).toEqual([1, ["S5"], []]);
  });

  it("reaches both cameras when somebody says that something was never a dart", () => {
    const r = setup(2);
    // Both see it, and only the first one is sure enough to count it.
    const faint = { ...OLD.weak, confidence: 0.2 };
    r.looks(5, [OLD.weak], [faint]);
    expect(r.darts()).toHaveLength(1);
    r.noDart(0);
    r.looks(5, [OLD.weak], [faint]);
    r.looks(20, [], [{ ...OLD.weak, confidence: 0.44 }]);
    expect(r.darts()).toEqual([]);
    // Also in the next turns.
    r.next();
    r.looks(LONG, [OLD.weak], [{ ...OLD.weak, confidence: 0.44 }]);
    expect([r.turn(), r.darts()]).toEqual([1, []]);
  });

  it("counts a dart that only the other camera sees, in a place where this one saw what was never a dart", () => {
    const r = setup(2);
    r.looks(20, [OLD.weak], []);
    r.noDart(0);
    // In the same turn it has to be clearly surer.
    r.looks(8, [OLD.weak], [OLD.clear]);
    expect(r.darts()).toEqual([OLD.clear.segment]);
    r.looks(8, [OLD.weak], []);
    r.next();
    r.looks(LONG, [OLD.weak], []);
    r.looks(8, [OLD.weak], [OLD.weak]);
    expect([r.turn(), r.darts()]).toEqual([1, [OLD.weak.segment]]);
  });

  it("counts a tapped dart once when the camera sees it after the old one has left", () => {
    const r = setup();
    r.looks(5, [OLD.clear]);
    r.next();
    r.looks(5, [OLD.clear]);
    r.tap("T20", { x: 1, y: -102 });
    r.looks(LONG, []);
    r.looks(10, [DARTS[0]!]);
    expect([r.turn(), r.darts()]).toEqual([1, ["T20"]]);
    r.looks(10, []);
    // Now it was a dart of this turn that came out.
    expect(r.ended).toEqual([{ turn: 1, darts: 1 }]);
  });

  it("doesn't let a next dart land in the turn after that, also before the server has answered", () => {
    const r = setup();
    r.looks(5, [OLD.clear]);
    r.next();
    r.looks(5, [OLD.clear]);
    r.phone.tap("S5");
    r.looks(1, [OLD.clear]);
    r.phone.offline();
    r.looks(LONG, []);
    r.looks(5, [DARTS[0]!]);
    r.phone.online();
    r.looks(5, [DARTS[0]!]);
    expect([r.turn(), r.darts()]).toEqual([1, ["S5", "T20"]]);
  });
});

it("a press on Board empty? with a real dart in the board: that one doesn't count, and the next ones do", () => {
  const r = room();
  const phone = camera(r);
  // Something was there as the camera started, so it waits for an empty board.
  r.looks(20, [OLD.weak]);
  r.looks(10, [OLD.weak, DARTS[0]!]);
  expect(r.darts()).toEqual([]);
  phone.boardIsEmpty();
  r.looks(10, [OLD.weak, DARTS[0]!]);
  // The score shows it: this is still the first dart of the turn.
  expect([r.turn(), r.darts()]).toEqual([0, []]);
  r.looks(5, [OLD.weak, DARTS[0]!, DARTS[1]!]);
  expect(r.darts()).toEqual([DARTS[1]!.segment]);
  // Somebody taps the one that isn't in the score, and it doesn't count again.
  r.tap("T20", { x: 1, y: -102 });
  r.looks(20, [OLD.weak, DARTS[0]!, DARTS[1]!]);
  expect(r.darts()).toEqual([DARTS[1]!.segment, "T20"]);
  // The one that counted says when they are out.
  r.looks(LONG, [OLD.weak]);
  expect(r.ended).toEqual([{ turn: 0, darts: 2 }]);
});

describe("a dart that the model sees twice, while people do something at the same moment", () => {
  const DART = tip(0, -103, 0.7);
  /** 20 mm beside it, in another segment. */
  const DOUBLE = tip(18, -112, 0.4);
  const correct = (r: Room, segment: Segment) =>
    r.person({ type: "correct", turn: r.turn(), index: 0, dart: { segment } });

  it.each([0, 1, 2, 3, 30])("counts once with a tap after %i looks", (n) => {
    for (const onPhone of [true, false]) {
      const r = setup();
      r.looks(n, [DART, DOUBLE]);
      const inScore = r.darts().length;
      if (onPhone) r.phone.tap("T20");
      else r.tap("T20", { x: 1, y: -102 });
      r.looks(40, [DART, DOUBLE]);
      // Somebody who taps one that is in the score already adds it.
      expect(r.darts()).toEqual(inScore ? ["T20", "T20"] : ["T20"]);
    }
  });

  it("counts once when the camera only sees it 6 seconds after the tap", () => {
    const r = setup();
    r.tap("T20", { x: 1, y: -102 });
    r.looks(30, []);
    r.looks(40, [DART, DOUBLE]);
    expect(r.darts()).toEqual(["T20"]);
  });

  it.each([3, 4, 10])("stays as a person corrected it after %i looks", (n) => {
    const r = setup();
    r.looks(n, [DART, DOUBLE]);
    correct(r, "S5");
    r.looks(40, [DART, DOUBLE]);
    expect(r.darts()).toEqual(["S5"]);
  });

  it.each([3, 4, 10])(
    "gives the real one its chance when a person says after %i looks that the other is no dart",
    (n) => {
      const r = setup();
      const [real, wrong] = [tip(0, -103, 0.36), tip(18, -112, 0.6)];
      r.looks(n, [real, wrong]);
      expect(r.darts()).toEqual([wrong.segment]);
      r.noDart(0);
      r.looks(40, [real, wrong]);
      expect(r.darts()).toEqual(["T20"]);
    },
  );

  it("counts it once with two cameras, and gives the next player nothing", () => {
    const r = setup(2);
    r.looks(20, [DART, DOUBLE], [tip(2, -102, 0.8), tip(20, -110, 0.35)]);
    expect(r.darts()).toEqual(["T20"]);
    r.next();
    r.looks(20, [DART, DOUBLE], [tip(2, -102, 0.8), tip(20, -110, 0.35)]);
    expect([r.turn(), r.darts()]).toEqual([1, []]);
  });
});

describe("a phone that waits for an empty board beside one that counts", () => {
  /** The second one starts while something stays in its picture that the first one doesn't see. */
  const second = () => {
    const r = room();
    camera(r);
    r.looks(12, []);
    camera(r);
    r.looks(12, [], [OLD.clear]);
    return r;
  };

  it("counts from the next turn on, and what it saw before stays old", () => {
    const r = second();
    r.looks(8, [DARTS[0]!], [OLD.clear, DARTS[0]!]);
    r.looks(8, [], [OLD.clear]);
    expect([r.turn(), r.ended]).toEqual([1, [{ turn: 0, darts: 1 }]]);
    r.looks(LONG, [], [OLD.clear]);
    expect(r.darts()).toEqual([]);
    // Only the second one sees this dart: before, somebody had to tap it.
    r.looks(8, [], [OLD.clear, DARTS[1]!]);
    expect(r.darts()).toEqual([DARTS[1]!.segment]);
    // And one that both see counts once.
    r.looks(8, [DARTS[2]!], [OLD.clear, DARTS[1]!, DARTS[2]!]);
    expect(r.darts()).toEqual([DARTS[1]!.segment, DARTS[2]!.segment]);
  });

  it("doesn't end the next turn when the darts leave its picture later", () => {
    const r = second();
    r.looks(8, [DARTS[0]!], [OLD.clear, DARTS[0]!]);
    r.looks(6, [], [OLD.clear, DARTS[0]!]);
    expect(r.turn()).toBe(1);
    r.looks(8, [DARTS[1]!], [OLD.clear, DARTS[0]!, DARTS[1]!]);
    r.looks(LONG, [DARTS[1]!], [OLD.clear, DARTS[1]!]);
    expect([r.turn(), r.darts()]).toEqual([1, [DARTS[1]!.segment]]);
  });

  it("waits again when that turn is taken back", () => {
    const r = second();
    r.looks(8, [DARTS[0]!], [OLD.clear, DARTS[0]!]);
    r.looks(8, [], [OLD.clear]);
    r.person({ type: "undo" });
    r.looks(8, [], [OLD.clear, DARTS[1]!]);
    expect([r.turn(), r.darts()]).toEqual([0, ["T20"]]);
  });
});

describe("a turn that still ends by itself", () => {
  it("ends when it has three tapped darts and the board is empty", () => {
    const r = setup();
    r.looks(5, [OLD.clear]);
    r.phone.dartsOut();
    r.looks(5, [OLD.clear]);
    for (const segment of ["S20", "S5", "S1"] as const) r.tap(segment);
    r.looks(LONG, []);
    expect(r.ended).toEqual([{ turn: 1, darts: 3 }]);
    expect(r.turn()).toBe(2);
  });

  it("ends when the camera saw one of its darts, with others tapped", () => {
    for (const old of [[], [OLD.clear]]) {
      const r = setup();
      r.looks(5, [OLD.clear]);
      r.next();
      r.looks(5, [OLD.clear]);
      r.tap("S5");
      r.looks(5, [...old, DARTS[0]!]);
      expect(r.darts()).toEqual(["S5", "T20"]);
      r.looks(LONG, []);
      expect(r.ended).toEqual([{ turn: 1, darts: 2 }]);
    }
  });

  it("ends after a Next that was undone", () => {
    const r = setup();
    r.looks(5, [DARTS[0]!]);
    r.next();
    r.looks(5, [DARTS[0]!]);
    r.person({ type: "undo" });
    r.looks(5, [DARTS[0]!]);
    r.looks(10, []);
    expect(r.ended).toEqual([{ turn: 0, darts: 1 }]);
  });

  it("ends on a phone that wasn't connected for all of it", () => {
    const r = setup();
    r.phone.offline();
    r.looks(5, [DARTS[0]!]);
    r.looks(10, []);
    r.looks(5, [DARTS[1]!]);
    r.phone.online();
    r.looks(5, [DARTS[1]!]);
    r.looks(10, []);
    expect(r.ended).toEqual([
      { turn: 0, darts: 1 },
      { turn: 1, darts: 1 },
    ]);
  });
});

function random(seed: number) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return {
    chance: (p: number) => next() < p,
    between: (a: number, b: number) => a + next() * (b - a),
    /** A number of looks. */
    some: (a: number, b: number) => Math.round(a + next() * (b - a)),
  };
}

interface InBoard {
  x: number;
  y: number;
  /** How well each camera sees it, 0 when it never does. */
  seen: number[];
}
const TURNS = 30;

/**
 * An evening in which people tap what the cameras miss, and press Next when a turn doesn't end by itself. Some do that
 * before they take the darts out, or stay in front of the board until the next player has thrown. Sometimes a dart stays
 * behind, and in most evenings the cameras now and then see a dart that isn't there.
 */
function evening(seed: number, cameras: number) {
  const r = random(seed);
  const g = setup(cameras);
  const spot = { x: r.between(-90, 90), y: r.between(-90, 90) };
  const hasSpot = r.chance(0.7);
  let spotFor = 0;
  let isSpot = false;
  let board: InBoard[] = [];
  let left: { dart: InBoard; looks: number } | null = null;
  const tally = { turns: 0, earlyOld: 0, earlyOwn: 0, byItself: 0, byHand: 0, pressedFirst: 0 };
  const look = (looks: number, isHidden = false) => {
    for (let i = 0; i < looks; i++) {
      if (--spotFor < 0) {
        isSpot = hasSpot && !isSpot;
        spotFor = isSpot ? r.some(20, 200) : r.some(5, 100);
      }
      if (left && --left.looks < 0) {
        const { dart } = left;
        board = board.filter((d) => d !== dart);
        left = null;
      }
      const seenBy = (camera: number) => [
        ...board.flatMap(({ x, y, seen }) => {
          const confidence = seen[camera]!;
          // A dart that is hard to see isn't there in every look.
          if (confidence === 0 || (confidence < 0.5 && r.chance(0.1))) return [];
          return [tip(x + r.between(-1, 1), y + r.between(-1, 1), confidence)];
        }),
        ...(isSpot ? [tip(spot.x, spot.y, r.between(0.3, 0.44))] : []),
      ];
      g.looks(1, ...g.cameras.map((_, n) => (isHidden ? null : seenBy(n))));
    }
  };
  const press = () => (r.chance(0.5) ? g.next() : g.phone.dartsOut());
  let isHidden = false;
  for (let turn = 0; turn < TURNS; turn++) {
    const mine = g.turn();
    tally.turns++;
    /** A camera ended the turn before its player had thrown all darts: somebody takes that back. */
    const check = () => {
      if (g.turn() === mine) return;
      if (g.saw.has(mine)) tally.earlyOwn++;
      else tally.earlyOld++;
      g.person({ type: "undo" });
    };
    const throws = r.chance(0.9) ? 3 : r.some(1, 2);
    for (let n = 1; n <= throws; n++) {
      look(r.some(8, 30), isHidden);
      check();
      const seen = g.cameras.map(() =>
        isHidden || r.chance(0.12) ? 0 : r.chance(0.15) ? r.between(0.32, 0.48) : r.between(0.6, 0.95),
      );
      const dart = { x: r.between(-110, 110), y: r.between(-110, 110), seen };
      board.push(dart);
      look(8, isHidden);
      isHidden = false;
      check();
      if (g.darts().length < n) {
        const segment = segmentAt(dart.x, dart.y);
        if (r.chance(0.5)) g.phone.tap(segment);
        else g.tap(segment, r.chance(0.5) ? { x: dart.x, y: dart.y } : undefined);
      }
      if (r.chance(0.15)) look(r.some(3, 30), true);
      check();
    }
    look(r.some(3, 10));
    const isFirst = g.turn() === mine && r.chance(0.15);
    if (isFirst) {
      tally.pressedFirst++;
      press();
    }
    const stays = r.chance(0.06) ? board.at(-1)! : null;
    look(r.some(5, 12), true);
    board = stays ? [stays] : [];
    if (stays) left = { dart: stays, looks: r.some(40, 150) };
    look(r.some(2, 12), true);
    isHidden = isFirst && r.chance(0.5);
    if (isHidden) continue;
    for (let i = 0; i < 40 && g.turn() === mine; i++) look(1);
    if (g.turn() === mine) {
      tally.byHand++;
      press();
      look(2);
    } else if (!isFirst) tally.byItself++;
  }
  return tally;
}

const EVENINGS = Number(process.env.EVENINGS ?? 12);
it.each([1, 2])("never ends a turn early because of old darts, with cameras: %i", (cameras) => {
  const total: Record<string, number> = {};
  for (let seed = 1; seed <= EVENINGS; seed++)
    for (const [name, n] of Object.entries(evening(seed * 7919, cameras))) total[name] = (total[name] ?? 0) + n;
  if (process.env.EVENINGS) console.log(`${cameras} cameras: ${JSON.stringify(total)}`);
  expect(total.earlyOld).toBe(0);
  expect(total.byItself).toBeGreaterThan(total.turns! / 2);
});
