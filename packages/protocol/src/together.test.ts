/** Tips that come into view together. All numbers are made up; which darts have to count was written down by hand. */
import { describe, expect, it } from "vitest";
import {
  fromFrameDetector,
  Together,
  TurnTracker,
  type DetectorEvent,
  type FrameDart,
  type FrameResult,
  type LeftOut,
} from "./detector";

type Limits = ConstructorParameters<typeof Together>[0];
interface Look {
  at: number;
  board: boolean;
  tips: FrameDart[];
}
interface Case {
  looks: Look[];
  /** Somebody says at this moment that what is there was never a dart. */
  noDart?: { at: number; x: number; y: number };
  counts: string[];
}

const tip = (boardX: number, boardY: number, segment: string) => (confidence: number) => ({
  ...{ boardX, boardY, segment, confidence },
});
/** A and B are 20 mm apart: a dart, and what the model makes of its flight. */
const [A, B, C] = [tip(0, -120, "S20"), tip(18, -128, "S1"), tip(-40, -90, "S5")];
/** 15 mm from B. */
const D = tip(33, -128, "S18");

const looks = (
  from: number,
  to: number,
  tips: FrameDart[] | ((i: number) => FrameDart[]),
  { every = 100, board = true } = {},
): Look[] =>
  Array.from({ length: Math.round((to - from) / every) }, (_, i) => ({
    ...{ at: from + i * every, board },
    tips: typeof tips === "function" ? tips(i) : tips,
  }));
const hidden = (from: number, to: number) => looks(from, to, [], { board: false });
const none = looks(0, 1500, []);

const CASES: Record<string, Case> = {
  "one dart alone counts as before": {
    looks: [...none, ...looks(1500, 2500, [A(0.5)])],
    counts: ["S20"],
  },
  "a double point in the same look is left out": {
    looks: [...none, ...looks(1500, 4500, [A(0.7), B(0.4)])],
    counts: ["S20"],
  },
  "a double point 0.3 s after its dart is left out": {
    looks: [...none, ...looks(1500, 1800, [A(0.7)]), ...looks(1800, 4500, [A(0.7), B(0.4)])],
    counts: ["S20"],
  },
  "a dart 0.8 s after another one counts": {
    looks: [...none, ...looks(1500, 2300, [A(0.7)]), ...looks(2300, 4500, [A(0.7), B(0.4)])],
    counts: ["S20", "S1"],
  },
  "both count when both are sure on average": {
    looks: [...none, ...looks(1500, 4500, [A(0.7), B(0.5)])],
    counts: ["S20", "S1"],
  },
  "both count at once when both are very sure": {
    looks: [...none, ...looks(1500, 1900, [A(0.9), B(0.8)])],
    counts: ["S20", "S1"],
  },
  "one look of 0.7 isn't sure enough for another one": {
    looks: [...none, ...looks(1500, 4500, (i) => [A(0.8), B(i ? 0.35 : 0.7)])],
    counts: ["S20"],
  },
  "the false one is surer in the first look, the real one on average": {
    looks: [...none, ...looks(1500, 4500, (i) => (i ? [A(0.7), B(0.35)] : [A(0.31), B(0.5)]))],
    counts: ["S20"],
  },
  "a dart is left out in a smeared first look by something that goes away": {
    looks: [...none, ...looks(1500, 4500, (i) => (i ? [A(0.6)] : [A(0.32), B(0.6)]))],
    counts: ["S20"],
  },
  "a dart lands on a place that was left out": {
    looks: [...none, ...looks(1500, 4500, [A(0.7), B(0.36)]), ...looks(4500, 6000, [A(0.7), B(0.66)])],
    counts: ["S20", "S1"],
  },
  "what was left out stays out when it hardly gets surer": {
    looks: [...none, ...looks(1500, 4500, [A(0.7), B(0.36)]), ...looks(4500, 6000, [A(0.7), B(0.42)])],
    counts: ["S20"],
  },
  "two darts land behind an arm that hides the board for 0.6 s": {
    looks: [...none, ...hidden(1500, 2100), ...looks(2100, 3500, [A(0.6), B(0.38)])],
    counts: ["S20", "S1"],
  },
  "two darts land in a pause of 3 s without looks": {
    looks: [...none, ...looks(4500, 6000, [A(0.6), B(0.38)])],
    counts: ["S20", "S1"],
  },
  "the board out of sight for only 0.2 s changes nothing": {
    looks: [...none, ...hidden(1500, 1700), ...looks(1700, 3500, [A(0.6), B(0.38)])],
    counts: ["S20"],
  },
  "the real one still counts after No dart on the false one": {
    looks: [...none, ...looks(1500, 6000, [A(0.36), B(0.6)])],
    noDart: { at: 3000, x: 18, y: -128 },
    counts: ["S1", "S20"],
  },
  "of three together one counts": {
    looks: [...none, ...looks(1500, 4500, [A(0.6), B(0.4), C(0.34)])],
    counts: ["S20"],
  },
  "a place is new again after a takeout": {
    looks: [
      ...[...none, ...looks(1500, 3000, [A(0.7), B(0.38)]), ...hidden(3000, 5000)],
      ...[...looks(5000, 9000, []), ...looks(9000, 10500, [B(0.38)])],
    ],
    counts: ["S20", "S1"],
  },
  "a place is new again right after a takeout, however short ago it was left out": {
    looks: [
      ...none,
      ...looks(1500, 3000, [A(0.7), B(0.38)]),
      ...looks(3000, 6500, []),
      ...looks(6500, 7300, [B(0.38)]),
    ],
    counts: ["S20", "S1"],
  },
  "a place is new again after 6 s without a tip": {
    looks: [
      ...[...none, ...looks(1500, 3000, [A(0.7), B(0.36)])],
      ...[...looks(3000, 9000, [A(0.7)]), ...looks(9000, 10500, [A(0.7), B(0.42)])],
    ],
    counts: ["S20", "S1"],
  },
  "a dart 15 mm from what was left out is another one": {
    looks: [
      ...[...none, ...looks(1500, 2500, [A(0.7), B(0.36)])],
      ...[...looks(2500, 3500, [A(0.7)]), ...looks(3500, 5000, [A(0.7), D(0.42)])],
    ],
    counts: ["S20", "S18"],
  },
  "one that comes a look later has to be surer over all the looks": {
    looks: [...none, ...looks(1500, 4500, (i) => (i ? [A(0.4), B(0.44)] : [A(0.4)]))],
    counts: ["S20"],
  },
  "an arm that hides the board again and again doesn't make the phone slow": {
    looks: [
      ...none,
      ...Array.from({ length: 14 }, (_, i) => 1500 + 400 * i).flatMap((at) => [
        ...[...looks(at, at + 100, []), ...hidden(at + 100, at + 400)],
      ]),
      ...looks(7100, 9000, [A(0.7), B(0.4)]),
    ],
    counts: ["S20"],
  },
  "a dart that was left out and is pulled last isn't the next player's": {
    looks: [
      ...[...none, ...looks(1500, 4500, [A(0.7), B(0.38)]), ...looks(4500, 6500, [B(0.38)])],
      ...[...looks(6500, 10_500, []), ...looks(10_500, 12_000, [C(0.6)])],
    ],
    counts: ["S20", "S5"],
  },
  "the same when it isn't seen in the look that ends the turn": {
    looks: [
      ...[...none, ...looks(1500, 4500, [A(0.7), B(0.38)]), ...looks(4500, 6500, (i) => (i === 4 ? [] : [B(0.38)]))],
      ...[...looks(6500, 10_500, []), ...looks(10_500, 12_000, [C(0.6)])],
    ],
    counts: ["S20", "S5"],
  },
  "what was left out and goes with its dart isn't in the way of the next player's": {
    looks: [
      ...[...none, ...looks(1500, 4500, [A(0.7), B(0.38)])],
      ...[...looks(4500, 7000, []), ...looks(7000, 8500, [B(0.7)])],
    ],
    counts: ["S20", "S1"],
  },
  "a weak trace of a new dart in the look that ends the turn doesn't make it an old one": {
    looks: [
      ...[...none, ...looks(1500, 4500, [A(0.7)])],
      ...[...looks(4500, 5000, (i) => (i === 4 ? [B(0.2)] : [])), ...looks(5000, 6500, [B(0.7)])],
    ],
    counts: ["S20", "S1"],
  },
  "one that never counted and is gone for a second leaves nothing out": {
    looks: [...none, ...looks(1500, 4000, (i) => [[A(0.31), B(0.74)], [B(0.74)], []][i] ?? [A(0.31)])],
    counts: ["S20"],
  },
  "on a slow phone the rule does nothing": {
    looks: [...looks(0, 8000, [], { every: 400 }), ...looks(8000, 12000, [A(0.7), B(0.4)], { every: 400 })],
    counts: ["S20", "S1"],
  },
};

const frameOf = ({ board, tips }: Look): FrameResult => ({ boardFound: board, darts: tips });
const segments = (events: readonly DetectorEvent[]) =>
  events.flatMap((e) => (e.type === "dart" ? [e.dart.segment] : []));

/** `limits`: null without the rule. */
function counted({ looks, noDart }: Case, limits: Limits | null = {}): string[] {
  const tracker = new TurnTracker();
  const together = limits && new Together(limits);
  let left = noDart;
  return looks.flatMap((look) => {
    if (left && left.at <= look.at) {
      const dart = { segment: "S1", x: left.x, y: left.y, confidence: 0.6 };
      tracker.noDart(dart);
      together?.noDart(dart);
      left = undefined;
    }
    const frame = together?.look(frameOf(look), look.at).frame ?? frameOf(look);
    const events = tracker.update(frame, look.at);
    const stay = together?.heard(events) ?? [];
    if (stay.length > 0) tracker.wasThere(false, stay);
    return segments(events);
  });
}

/** The loop that the camera page uses. */
async function camera() {
  let clock = -1000;
  let frame: FrameResult = { boardFound: true, darts: [] };
  let next: (() => void) | null = null;
  const events: DetectorEvent[] = [];
  const changes: LeftOut[] = [];
  const video = {
    requestVideoFrameCallback: (cb: () => void) => ((next = cb), 1),
    cancelVideoFrameCallback: () => undefined,
  };
  const model = fromFrameDetector<typeof video>({
    ...{ id: "model", label: "Model", maxFps: 1e6, now: () => clock },
    detector: { detect: () => Promise.resolve(frame) },
    onLeftOut: (change) => changes.push(change),
  });
  const signal = { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined };
  const start = () => model.start({ video, signal, emit: (e) => events.push(e) });
  await start();
  const see = async (all: Look[], more: Partial<FrameResult> = {}) => {
    for (const look of all) {
      clock = look.at;
      frame = { ...frameOf(look), ...more };
      const go: () => void = next!;
      next = null;
      go();
      for (let i = 0; i < 20 && !next; i++) await Promise.resolve();
    }
  };
  return { model, start, see, changes, segments: () => segments(events) };
}

describe("tips that come into view together", () => {
  it.each(Object.entries(CASES))("%s", async (_, c) => {
    expect(counted(c).sort()).toEqual([...c.counts].sort());

    const { model, see, segments } = await camera();
    const { noDart } = c;
    await see(c.looks.filter((l) => !noDart || l.at < noDart.at));
    if (noDart) {
      model.noDart!({ segment: "S1", x: noDart.x, y: noDart.y, confidence: 0.6 });
      await see(c.looks.filter((l) => l.at >= noDart.at));
    }
    await model.stop();
    expect(segments().sort()).toEqual([...c.counts].sort());
  });

  it.each<[string, Limits]>([
    ["within", { within: 200 }],
    ["within", { within: 900 }],
    ["fair", { fair: 0.55 }],
    ["fair", { fair: 0.39 }],
    ["sure", { sure: 0.95 }],
    ["sure", { sure: 0.65 }],
    ["surer", { surer: 0.02 }],
    ["surer", { surer: 0.5 }],
    ["alive", { alive: 60_000 }],
    ["stays", { stays: 0 }],
    ["stays", { stays: 1000 }],
    ["lost", { lost: 100 }],
    ["lost", { lost: 900 }],
    ["pause", { pause: 5000 }],
    ["exempt", { exempt: 0 }],
    ["slow", { slow: 1000 }],
    ["slow", { slow: 50 }],
  ])("needs its limit `%s`: another one gets a case wrong (%o)", (_, limits) => {
    const wrong = Object.values(CASES).filter((c) => counted(c, limits).sort().join() !== [...c.counts].sort().join());
    expect(wrong).not.toEqual([]);
  });

  it("solves something: without it a double point counts", () => {
    expect(counted(CASES["a double point in the same look is left out"]!, null)).toEqual(["S20", "S1"]);
  });

  it("lets a dart that comes alone wait for nothing", () => {
    const alone: Case = { looks: [...none, ...looks(1500, 1800, [A(0.35)])], counts: [] };
    expect([counted(alone), counted(alone, null)]).toEqual([["S20"], ["S20"]]);
  });
});

describe("what it says of them", () => {
  const LEFT = { segment: "S1", x: 18, y: -128 };
  const FIRST = { segment: "S20", x: 0, y: -120 };

  it("gives the tracker those that don't count as others, beside the ones that the model had there", () => {
    const together = new Together();
    for (const look of none) together.look(frameOf(look), look.at);
    const frame: FrameResult = { boardFound: true, darts: [A(0.7), B(0.4)], others: [C(0.2)], moved: true };
    const { frame: rest } = together.look(frame, 1500);
    expect(rest).toEqual({ boardFound: true, darts: [A(0.7)], others: [C(0.2), B(0.4)], moved: true });
    // The one of the model stays as it was: the log and the training pictures use it.
    expect(frame.darts).toHaveLength(2);
    const alone = { boardFound: true, darts: [A(0.7)] };
    expect(together.look(alone, 1600).frame).toBe(alone);
  });

  it("says once that one is left out and because of which one, and once that it counts after all", async () => {
    const { model, see, changes, segments } = await camera();
    await see([...none, ...looks(1500, 4500, [A(0.7), B(0.4)])]);
    expect(changes).toEqual([{ dart: { ...LEFT, confidence: 0.4 }, instead: { ...FIRST, confidence: 0.7 } }]);
    await see(looks(4500, 6000, [A(0.7), B(0.66)]));
    expect(changes.slice(1)).toEqual([{ dart: { ...LEFT, confidence: 0.66 } }]);
    expect(segments()).toEqual(["S20", "S1"]);
    await model.stop();
  });

  it("says nothing on a slow phone, where nothing is left out", async () => {
    const { model, see, changes } = await camera();
    await see(CASES["on a slow phone the rule does nothing"]!.looks);
    expect(changes).toEqual([]);
    await model.stop();
  });
});

describe("a camera that begins again", () => {
  /** Both land in the second after it, and nothing says that they came at the same moment. */
  it.each(["another start", "a frame that says so"])("leaves nothing out in the first second: %s", async (how) => {
    const { model, start, see, segments, changes } = await camera();
    await see(none);
    if (how === "another start") {
      await model.stop();
      await start();
    } else await see(looks(1500, 1600, []), { after: "again" });
    await see(looks(1600, 2200, [A(0.7), B(0.4)]));
    expect(segments()).toEqual(["S20", "S1"]);
    expect(changes).toEqual([]);
    await model.stop();
  });
});

describe("no dart", () => {
  it("only makes it forget what counted there, and needs a place", () => {
    const run = (dart: { segment: string; x?: number; y?: number }) => {
      const together = new Together();
      const outs: number[] = [];
      for (const { at, tips } of [...none, ...looks(1500, 3000, [A(0.7), B(0.4)])]) {
        const { frame } = together.look({ boardFound: true, darts: tips }, at);
        if (at === 2000) together.heard([{ type: "dart", dart: { segment: "S20", x: 0, y: -120 } }]);
        if (at === 2500) together.noDart(dart);
        outs.push(frame.others?.length ?? 0);
      }
      return outs.at(-1);
    };
    expect(run({ segment: "S20", x: 3, y: -120 })).toBe(0);
    // That one never counted.
    expect(run({ segment: "S1", x: 18, y: -128 })).toBe(1);
    expect(run({ segment: "S20" })).toBe(1);
  });
});
