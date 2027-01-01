/** Two tips that come into view together and lie in line. All numbers are made up; what has to count was written down by hand. */
import { describe, expect, it } from "vitest";
import {
  fromFrameDetector,
  IN_LINE,
  Together,
  TurnTracker,
  type DetectorEvent,
  type FrameDart,
  type FrameResult,
  type LeftOut,
  type PhonePlace,
} from "./detector";
import { areInLine, shiftOf } from "./in-line";

/** To the right of the player and a little up: barrels seem to lie to the left of their point, and up. */
const SIDE: PhonePlace = { x: 720, y: 300, z: 940 };
const FRONT: PhonePlace = { x: 0, y: 60, z: 1400 };

const at = (boardX: number, boardY: number, segment = "S20") => ({ boardX, boardY, segment });
const A = at(0, -100);
/** So many mm from A along its line, and `beside` it. Below 0 it is past its point. */
function along(mm: number, beside = 0) {
  const { x, y } = shiftOf(SIDE, A);
  const size = Math.hypot(x, y);
  return at((x * mm - y * beside) / size, -100 + (y * mm + x * beside) / size, "S5");
}
const [BARREL, PAST, BESIDE, X, Y] = [along(20), along(-20), along(0, 20), at(90, 40, "S6"), at(-95, 50, "S8")];

type Tip = ReturnType<typeof at>;
type Step =
  | { ms: number; tips?: (FrameDart | false)[]; board?: false; phone?: PhonePlace | null }
  | "next"
  | "touched"
  | { noDart: Tip };
const t = (tip: Tip, confidence: number): FrameDart => ({ ...tip, confidence });
const none = { ms: 1500 };
const both = { ms: 2000, tips: [t(A, 0.8), t(BARREL, 0.55)] };

interface Heard {
  darts: string[];
  /** What counted after Next. */
  afterNext: string[];
  takeouts: number;
  changes: LeftOut[];
}

/** As detector.ts does it. */
function play(steps: Step[], line: Partial<typeof IN_LINE> = {}, phone: PhonePlace | null = SIDE, every = 100): Heard {
  const tracker = new TurnTracker();
  const together = new Together({}, { ...IN_LINE, ...line });
  const heard: Heard = { darts: [], afterNext: [], takeouts: 0, changes: [] };
  let now = 0;
  let isOver = false;
  let ended = false;
  for (const step of steps) {
    if (step === "next") {
      tracker.visitOver();
      together.visitOver();
      isOver = ended = true;
    } else if (step === "touched") together.touched();
    else if ("noDart" in step) {
      const { boardX: x, boardY: y, segment } = step.noDart;
      for (const p of [tracker, together]) p.noDart({ segment, x, y, confidence: 0.6 });
      together.touched();
    } else
      for (let i = 0; i < step.ms / every; i++) {
        now += every;
        const where = step.phone === undefined ? phone : step.phone;
        const darts = (step.tips ?? []).filter((d) => d !== false);
        const frame: FrameResult = { boardFound: step.board ?? true, darts, ...(where && { phone: where }) };
        const seen = together.look(frame, now);
        heard.changes.push(...seen.changes);
        const events = tracker.update(seen.frame, now);
        const stay = together.heard(events);
        if (stay.length > 0) tracker.wasThere(false, stay);
        if (ended) tracker.wasThere();
        ended = false;
        for (const e of events) {
          if (e.type === "takeout") heard.takeouts++;
          if (e.type === "dart") (isOver ? heard.afterNext : heard.darts).push(e.dart.segment);
        }
      }
  }
  return heard;
}

const counts = (...args: Parameters<typeof play>) => play(...args).darts;

describe("where the line of a dart runs", () => {
  it("is behind the point and past it, not beside it", () => {
    const line = (b: Tip) => areInLine(SIDE, t(A, 1), t(b, 1));
    expect([BARREL, PAST, BESIDE].map(line)).toEqual([true, true, false]);
  });
  it("runs from 6 to 35 mm, within 20 degrees", () => {
    const line = (b: Tip) => areInLine(SIDE, t(A, 1), t(b, 1));
    expect([along(5), along(7), along(34), along(36)].map(line)).toEqual([false, true, true, false]);
    const turned = (deg: number) => along(20 * Math.cos((deg * Math.PI) / 180), 20 * Math.sin((deg * Math.PI) / 180));
    expect([turned(18), turned(-18), turned(22), turned(-22)].map(line)).toEqual([true, true, false, false]);
  });
  it("isn't there straight in front, or without the place of the phone", () => {
    expect(Math.hypot(...Object.values(shiftOf(FRONT, A)))).toBeLessThan(30);
    expect(areInLine(FRONT, t(A, 1), t(at(0, -120), 1))).toBe(false);
    expect(areInLine(null, t(A, 1), t(BARREL, 1))).toBe(false);
  });
});

describe("what counts when two come together in line", () => {
  it("only the dart, not its barrel at 0.55", () => {
    expect(counts([none, both])).toEqual(["S20"]);
  });
  it("only the dart, not what lies past its point", () => {
    expect(counts([none, { ms: 2000, tips: [t(A, 0.8), t(PAST, 0.55)] }])).toEqual(["S20"]);
  });
  it("the barrel takes no place: two more darts count", () => {
    const two = [t(A, 0.8), t(BARREL, 0.55), t(X, 0.8)];
    expect(counts([none, both, { ms: 2000, tips: two }, { ms: 2000, tips: [...two, t(Y, 0.8)] }])).toEqual([
      ...["S20", "S6", "S8"],
    ]);
  });
  it("the real one, when that is the surer one and lies behind the false one", () => {
    expect(counts([none, { ms: 2000, tips: [t(A, 0.4), t(BARREL, 0.7)] }])).toEqual(["S5"]);
  });
  it("the surer one too, when the weak one in line with it was counted just before", () => {
    const first = { ms: 100, tips: [t(A, 0.42)] };
    expect(counts([none, first, { ms: 1900, tips: [t(A, 0.42), t(BARREL, 0.6)] }])).toEqual(["S20", "S5"]);
  });
  it("both, when both are sure", () => {
    expect(counts([none, { ms: 1000, tips: [t(A, 0.85), t(BARREL, 0.82)] }])).toEqual(["S20", "S5"]);
    expect(counts([none, { ms: 1500, tips: [t(A, 0.75), t(BARREL, 0.67)] }])).toEqual(["S20", "S5"]);
  });
  it("one look of 0.75 isn't sure enough", () => {
    const first = { ms: 100, tips: [t(A, 0.85), t(BARREL, 0.75)] };
    expect(counts([none, first, { ms: 1900, tips: [t(A, 0.85), t(BARREL, 0.5)] }])).toEqual(["S20"]);
  });
  it("both, beside each other, as before", () => {
    expect(counts([none, { ms: 1000, tips: [t(A, 0.8), t(BESIDE, 0.55)] }])).toEqual(["S20", "S5"]);
  });
  it("both, when the second one comes 0.8 s later, as before", () => {
    expect(counts([none, { ms: 800, tips: [t(A, 0.8)] }, both])).toEqual(["S20", "S5"]);
  });
  it("both, when an arm hid the board too", () => {
    expect(counts([none, { ms: 1000, board: false }, both])).toEqual(["S20", "S5"]);
  });
});

describe("one that was left out", () => {
  it("counts when it gets sure, in three looks in a row", () => {
    const sure = [t(A, 0.8), t(BARREL, 0.7)];
    expect(counts([none, both, { ms: 200, tips: sure }, both])).toEqual(["S20"]);
    expect(counts([none, both, { ms: 300, tips: sure }])).toEqual(["S20", "S5"]);
  });
  it("doesn't count for getting 0.1 surer: barrels do that too", () => {
    expect(counts([none, both, { ms: 2000, tips: [t(A, 0.8), t(BARREL, 0.64)] }])).toEqual(["S20"]);
  });
  it("counts when the surer one has been out of view for 2 s, and not before", () => {
    const alone = (ms: number) => ({ ms, tips: [t(BARREL, 0.55)] });
    expect(counts([none, both, alone(1900)])).toEqual(["S20"]);
    expect(counts([none, both, alone(2500)])).toEqual(["S20", "S5"]);
  });
  it("counts after No dart on the surer one", () => {
    expect(counts([none, both, { noDart: A }, { ms: 1000, tips: [t(BARREL, 0.55)] }])).toEqual(["S20", "S5"]);
  });
  it("is never the next player's", () => {
    const heard = play([none, both, "next", { ms: 3000, tips: [t(A, 0.8), t(BARREL, 0.8)] }]);
    expect(heard).toMatchObject({ darts: ["S20"], afterNext: [] });
  });
});

describe("the end of the turn", () => {
  const alone = { ms: 1500, tips: [t(BARREL, 0.55)] };
  it("doesn't come while one that was left out is in view", () => {
    expect(play([none, both, alone]).takeouts).toBe(0);
  });
  it("so the next dart is still of this turn", () => {
    const heard = play([none, both, alone, { ms: 500, tips: [t(BARREL, 0.55), t(X, 0.8)] }]);
    expect(heard).toMatchObject({ darts: ["S20", "S6"], takeouts: 0 });
  });
  it("comes when everything is out", () => {
    expect(play([none, both, { ms: 1000 }]).takeouts).toBe(1);
  });
  it("makes the place new again", () => {
    expect(counts([none, both, { ms: 1000 }, { ms: 1000, tips: [t(BARREL, 0.55)] }])).toEqual(["S20", "S5"]);
  });
});

describe("when it does nothing", () => {
  const twoCount = ["S20", "S5"];
  it("with the switch off", () => {
    expect(counts([none, both], { on: false })).toEqual(twoCount);
  });
  it("with the phone straight in front", () => {
    const tips = [t(A, 0.8), t(at(0, -120, "S5"), 0.55)];
    expect(counts([none, { ms: 2000, tips }], {}, FRONT)).toEqual(twoCount);
  });
  it("while nobody knows where the phone is", () => {
    expect(counts([none, both], {}, null)).toEqual(twoCount);
  });
  it("on a slow phone", () => {
    expect(counts([{ ms: 8000 }, { ms: 4000, tips: both.tips }], {}, SIDE, 400)).toEqual(twoCount);
  });
  it("after a person touched the turn, until the next one", () => {
    const first = { ms: 1000, tips: [t(X, 0.8)] };
    expect(counts([none, first, "touched", { ms: 2000, tips: [t(X, 0.8), ...both.tips] }])).toEqual([
      "S6",
      ...twoCount,
    ]);
    expect(counts([none, first, "touched", { ms: 1000 }, both])).toEqual(["S6", "S20"]);
    expect(play([none, first, "touched", "next", { ms: 1000 }, both]).afterNext).toEqual(["S20"]);
  });
  it("but what was left out before that stays so", () => {
    expect(counts([none, both, "touched", both])).toEqual(["S20"]);
  });
});

it("says which one it left out, and that it was for lying in line", () => {
  const [change, ...more] = play([none, both]).changes;
  expect(more).toEqual([]);
  expect(change).toMatchObject({ dart: { segment: "S5" }, instead: { segment: "S20" }, inLine: true });
});

it("works through fromFrameDetector, also when a person touched the turn", async () => {
  const run = async (isTouched: boolean) => {
    let now = 0;
    let next: (() => void) | null = null;
    let frame: FrameResult = { boardFound: true, darts: [], phone: SIDE };
    const video = {
      requestVideoFrameCallback: (cb: () => void) => ((next = cb), 1),
      cancelVideoFrameCallback: () => undefined,
    };
    const events: DetectorEvent[] = [];
    const detector = fromFrameDetector({
      ...{ id: "test", label: "test", maxFps: 1000, now: () => now },
      detector: { detect: () => Promise.resolve(frame) },
    });
    const signal = { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined };
    await detector.start({ video, signal, emit: (e) => events.push(e) });
    const look = async (looks: number, darts: FrameDart[]) => {
      frame = { ...frame, darts };
      for (let i = 0; i < looks; i++) {
        now += 100;
        next!();
        for (let j = 0; j < 20; j++) await Promise.resolve();
      }
    };
    await look(15, []);
    if (isTouched) detector.touched!();
    await look(20, both.tips);
    await detector.stop();
    return events.flatMap((e) => (e.type === "dart" ? [e.dart.segment] : []));
  };
  expect(await run(false)).toEqual(["S20"]);
  expect(await run(true)).toEqual(["S20", "S5"]);
});
