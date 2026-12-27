/** The other home is up. With the real parts of the camera page, as in Camera.tsx, and what the server does with its darts. */
import { toSnapshot, type ServerMessage } from "@knurl/protocol";
import { fromFrameDetector, type DetectorEvent, type FrameResult } from "@knurl/protocol/detector";
import { gameState, newGame, segmentAt, takeout, throwDart, undo, type GameLog, type Segment } from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AsideDart } from "./asideDart";
import { cameraViews, pictureGame, type CameraView } from "./cameraView";
import { countedAfter, countedIn, NOTHING_COUNTED, placeOf } from "./counting";
import { elsewhereSays, isAway, isElsewhere } from "./elsewhere";
import { EmptyFirst } from "./emptyFirst";
import { expectFrom, withPending, type QueuedCommand } from "./pending";
import { visitEnds } from "./visitEnds";

const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double" };
const match = (boards: number[] | undefined = [1, 2]): GameLog =>
  newGame({ ...config, legs: 1, ...(boards && { boards }) } as Parameters<typeof newGame>[0]);

it("is the turn of the other home, and every turn for a device without a board", () => {
  const anns = gameState(match());
  const bobs = gameState(takeout(match()));
  expect([isElsewhere(anns, 1), isElsewhere(bobs, 1), isElsewhere(anns, 2)]).toEqual([false, true, true]);
  expect([isElsewhere(anns, undefined), isElsewhere(bobs, undefined)]).toEqual([true, true]);
  // One home.
  const { boards: _, ...own } = match().config as { boards?: number[] };
  expect(isElsewhere(gameState({ ...match(), config: own as GameLog["config"] }), undefined)).toBe(false);
  expect(isElsewhere({ ...anns, finished: true }, 2)).toBe(false);
  expect([isAway(anns, 1), isAway(bobs, 1)]).toEqual([false, true]);
});

it("says on the camera phone what waits, or that its darts are still in", () => {
  const says = (more: Partial<Parameters<typeof elsewhereSays>[0]> = {}) =>
    Object.values(elsewhereSays({ board: 1, held: null, dartsLeft: false, ...more })).join(" | ");
  expect(says()).toBe("Wait to throw | Darts here don't count now.");
  expect(says({ dartsLeft: true })).toBe("Take the darts out");
  expect(says({ held: { turn: 2, darts: 1 } })).toBe("Wait to throw | Your dart counts when you're up.");
  expect(says({ held: { turn: 2, darts: 2 } })).toBe("Wait to throw | Your 2 darts count when you're up.");
  for (const held of [
    { turn: 2, darts: 3 },
    { turn: 2, darts: 0, complete: true as const },
  ])
    expect(says({ held })).toBe("Wait to throw | Your turn is already entered.");
  expect(says({ board: undefined, dartsLeft: true })).toBe("Not counting yet | Choose your board first.");
});

it("leaves what is queued out of the score until the own board is up", () => {
  const command = (turn: number, more: object) =>
    ({ id: "a", op: "a", expect: { game: "g", turn, darts: 0 }, ...more }) as unknown as QueuedCommand;
  const dart = command(1, { type: "throw", dart: { segment: "S5" } });
  const next = command(1, { type: "takeout" });
  const after = (log: GameLog, board?: number) => {
    const { game } = withPending(toSnapshot("g", log), [dart, next], board);
    return [game.turnIndex, game.turns.at(-1)!.darts?.length ?? 0];
  };
  const bobs = takeout(match());
  expect(after(bobs, 1)).toEqual([1, 0]);
  expect(after(bobs)).toEqual([1, 0]);
  expect(after(bobs, 2)).toEqual([2, 0]);
});

const tip = (x: number, y: number) => ({ boardX: x, boardY: y, segment: segmentAt(x, y), confidence: 0.9 });
const [T20, S6, S3, T11, S17] = [tip(0, -103), tip(120, 0), tip(0, 60), tip(-100, 10), tip(40, 80)];
type Tip = typeof T20;

/** Ann's camera, at board 1. Her first turn is on. */
async function annsCamera() {
  let log = match();
  let seq = 1;
  let isHeld = false;
  let waiting: Segment[] = [];
  const ahead = () => {
    const game = gameState(log);
    return { game, expect: expectFrom("g", game), seq, away: isAway(game, 1) };
  };
  const picture = pictureGame(ahead);
  const aside = new AsideDart();
  const ends = visitEnds();
  const views = cameraViews(() => "v");
  const first = new EmptyFirst(
    () => `g ${ahead().expect.turn}`,
    () => undefined,
    views.emptyBoard,
    () => (ahead().away ? 0 : ahead().expect.darts),
  );
  let counted = NOTHING_COUNTED;
  const answers: ((f: FrameResult) => void)[] = [];
  const model = fromFrameDetector({
    ...{ id: "model", label: "Model", maxFps: 5 },
    detector: {
      detect: async () => {
        picture.taken();
        const result = await new Promise<FrameResult>((r) => answers.push(r));
        first.look(result);
        return result;
      },
    },
  });
  ends.follow(
    { visitOver: (...how) => model.visitOver!(...how), visitBack: () => model.visitBack!() },
    first,
    {
      visitOver: () => (counted = countedAfter(counted, "over")),
      visitBack: () => (counted = countedAfter(counted, "back")),
      goesOn: (turn) => (counted = countedIn(counted, turn)),
    },
    { visitOver: () => undefined, visitBack: () => undefined, goesOn: views.goesOn },
  );
  const says = (cause?: object) => {
    const held = waiting.length > 0 && isHeld ? { held: { turn: ahead().expect.turn + 1, darts: waiting.length } } : {};
    const m = { type: "state", seq: ++seq, game: toSnapshot("g", log), ...held, ...(cause && { cause }) };
    ends.received(m as unknown as ServerMessage);
    aside.received(m as unknown as ServerMessage);
  };
  const by = (type: string, more: object = {}, who: object = {}) => ({
    command: { type, source: "model", ...more },
    by: { clientId: "me", role: "camera", board: 1, ...who },
  });
  const bob = { clientId: "bob", role: "remote", board: 2 };
  const change = (next: GameLog, cause?: object) => {
    log = next;
    says(cause);
  };
  /** Takeouts with the view that they had, as the server gets them. */
  const outs: CameraView[] = [];
  const throwIt = (segment: Segment) => change(throwDart(log, { segment }), by("throw"));
  const emit = (e: DetectorEvent) => {
    const counts = first.passes(e);
    const now = e.type === "dart" ? picture.place()! : ahead();
    aside.event(e, counts && !now.away ? now.expect : null);
    if (counts) {
      const view = views.of(e, { game: "g", turn: now.expect.turn, seq: now.seq });
      counted = countedAfter(counted, e, placeOf(now));
      if (e.type === "dart") {
        const segment = e.dart.segment as Segment;
        if (!now.away) throwIt(segment);
        else if (!ahead().away) {
          // It was seen in the turn before: the server only takes it when that one was full.
          if (now.expect.darts === 3) throwIt(segment);
        } else if (isHeld) {
          waiting.push(segment);
          says();
        }
      } else if (e.type === "takeout") {
        outs.push(view);
        const { turnClosed } = gameState(log);
        if (!now.away && now.expect.darts > 0 && (!view.over || turnClosed)) change(takeout(log), by("takeout"));
      }
    }
    ends.event(e);
  };
  ends.received({ type: "welcome", clientId: "me", board: 1 } as unknown as ServerMessage);
  says();
  const signal = { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined };
  await model.start({ video: {}, emit, signal });
  /** `meanwhile`: while the model looks at this picture. */
  const look = async (darts: Tip[], meanwhile = () => {}) => {
    await vi.advanceTimersByTimeAsync(200);
    meanwhile();
    answers.shift()!({ boardFound: true, darts });
    await vi.advanceTimersByTimeAsync(0);
  };
  const looks = async (times: number, ...darts: Tip[]) => {
    for (let i = 0; i < times; i++) await look(darts);
  };
  await looks(12);
  const s = {
    looks,
    look: (dart: Tip, meanwhile: () => void) => look([dart], meanwhile),
    outs,
    turns: () =>
      log.turns.map((t) => (Array.isArray(t) ? t.flatMap((d) => (d.auto ? [] : [d.segment])).join(" ") : "")),
    counted: () => counted.darts.map((d) => d!.turn),
    asks: () => aside.current()?.turn ?? null,
    /** The server ends a full turn by itself. */
    goesOver: () => change(takeout(log)),
    bobThrows: (segment: Segment) => change(throwDart(log, { segment }), by("throw", { source: "manual" }, bob)),
    bobPressesNext: () => change(takeout(log), by("takeout", {}, bob)),
    annUndoes: () => change(undo(log), by("undo", {}, { clientId: "ann", role: "remote" })),
    /** From now on a dart at this board waits for the next turn, as in the last 2 seconds of the other one. */
    waits: (...others: Segment[]) => {
      isHeld = true;
      waiting = others;
      if (others.length > 0) says();
    },
    /** Her turn begins, and then the server does what waited for it. */
    begins: () => {
      const all = waiting;
      [waiting, isHeld] = [[], false];
      change(takeout(log));
      for (const segment of all) throwIt(segment);
    },
    /** A dart that crossed the end of Bob's turn. */
    cameInLate: (segment: Segment) => throwIt(segment),
  };
  for (const n of [1, 2, 3]) await looks(4, ...[T20, S6, S3].slice(0, n));
  expect(s.turns()).toEqual(["T20 S6 S3"]);
  return s;
}

describe("the camera of the home that isn't up", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("counts the next turn when the darts of the last one come out while the other home throws", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20);
    // Of a turn that is over, so the server doesn't end Bob's.
    expect(s.outs).toMatchObject([{ over: true }]);
    s.bobThrows("S1");
    s.bobPressesNext();
    await s.looks(1);
    await s.looks(4, T11);
    expect(s.turns()).toEqual(["T20 S6 S3", "S1", "T11"]);
    await s.looks(20);
    expect(s.turns()).toHaveLength(4);
    expect(s.asks()).toBeNull();
  });

  it("counts none of them again when they stay in, and says nothing about them", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20, T20, S6, S3);
    s.bobPressesNext();
    await s.looks(8, T20, S6, S3);
    expect([s.turns().at(-1), s.asks()]).toEqual(["", null]);
    await s.looks(20);
    await s.looks(4, T11);
    expect(s.turns()).toEqual(["T20 S6 S3", "", "T11"]);
  });

  it("asks for a dart that landed in the middle of Bob's turn, once Ann is up", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20);
    await s.looks(4, T11);
    expect(s.asks()).toBeNull();
    s.bobPressesNext();
    await s.looks(4, T11);
    expect([s.turns().at(-1), s.asks()]).toEqual(["", 2]);
    await s.looks(4, T11, S17);
    expect(s.turns().at(-1)).toBe("S17");
  });

  it("goes on with a dart that waited, and its takeout ends that turn", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20);
    s.waits();
    await s.looks(4, T11);
    expect(s.turns().at(-1)).toBe("");
    s.begins();
    expect([s.turns().at(-1), s.counted()]).toEqual(["T11", [2]]);
    await s.looks(4, T11, S17);
    expect([s.turns().at(-1), s.asks(), s.counted()]).toEqual(["T11 S17", null, [2, 2]]);
    await s.looks(20);
    expect(s.outs.at(-1)).not.toHaveProperty("over");
    expect(s.turns()).toHaveLength(4);
  });

  it("leaves its old darts old when another camera saw the one that waited", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(4, T20, S6, S3);
    s.waits("S1");
    s.begins();
    await s.looks(20);
    expect(s.outs).toMatchObject([{ over: true }]);
    expect(s.turns()).toEqual(["T20 S6 S3", "", "S1"]);
  });

  it("does the same when only that one dart comes out", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20);
    s.waits();
    await s.looks(4, T11);
    s.begins();
    await s.looks(20);
    expect(s.outs.at(-1)).not.toHaveProperty("over");
    expect(s.turns()).toHaveLength(4);
  });

  it.each([0, 1, 2])(
    "counts one that was just landing as Bob's full turn went over: seen %s times before",
    async (before) => {
      const s = await annsCamera();
      s.goesOver();
      await s.looks(20);
      for (let i = 0; i < 3; i++) s.bobThrows("S1");
      await s.looks(1);
      await s.looks(before, T11);
      await s.look(T11, () => s.goesOver());
      await s.looks(4, T11);
      expect([s.turns().at(-1), s.asks(), s.counted()]).toEqual(["T11", null, [2]]);
      // A second one is of the same visit, and all of it coming out ends the turn.
      await s.looks(4, T11, S17);
      await s.looks(20);
      expect(s.turns().slice(2)).toEqual(["T11 S17", ""]);
      expect(s.outs.at(-1)).not.toHaveProperty("over");
    },
  );

  it("but asks for it when Bob pressed Next in the middle of his turn: nobody knows then whose moment it was", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20);
    s.bobThrows("S1");
    await s.looks(1);
    await s.looks(2, T11);
    s.bobPressesNext();
    await s.looks(6, T11);
    expect([s.turns().at(-1), s.asks()]).toEqual(["", 2]);
  });

  it("never takes along what it had counted in Bob's turn already, or an old dart of Ann's", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(4, T20, S6, S3);
    s.bobThrows("S1");
    await s.looks(4, T20, S6, S3, T11);
    for (let i = 0; i < 2; i++) s.bobThrows("S1");
    await s.looks(2, T20, S6, S3, T11, S17);
    s.goesOver();
    await s.looks(4, T20, S6, S3, T11, S17);
    // Only the one that was landing.
    expect(s.turns().at(-1)).toBe("S17");
  });

  it("takes a dart that crossed the end of Bob's turn as one of hers, and asks nothing", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(20);
    await s.looks(4, T11);
    s.begins();
    s.cameInLate("T11");
    await s.looks(4, T11);
    expect([s.turns().at(-1), s.asks(), s.counted()]).toEqual(["T11", null, [2]]);
    await s.looks(20);
    expect(s.outs.at(-1)).not.toHaveProperty("over");
    expect(s.turns()).toHaveLength(4);
  });

  it("gets its darts back when Ann takes her full turn back", async () => {
    const s = await annsCamera();
    s.goesOver();
    await s.looks(2, T20, S6, S3);
    s.annUndoes();
    await s.looks(4, T20, S6, S3);
    expect(s.counted()).toEqual([0, 0, 0]);
    await s.looks(20);
    expect(s.outs.at(-1)).not.toHaveProperty("over");
    expect(s.turns()).toEqual(["T20 S6 S3", ""]);
  });
});
