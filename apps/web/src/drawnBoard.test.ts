import { CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { polar } from "@knurl/rules";
import { describe, expect, it, vi } from "vitest";
import { boardLines, hasRoom } from "./boardLines";
import { DrawnBoard, drawingLast } from "./drawnBoard";
import { SpotHints } from "./spotHints";

const FRAME = { width: 1920, height: 1080 };
const MIDDLE = { x: 960, y: 540 };

/**
 * A pinhole camera at `metres` from the bull and `angle` degrees to the side: where a point of the board is in its
 * picture. Worked out in space, without the homography that is being tested.
 */
const camera =
  (angle: number, { metres = 1, zoom = 1200, middle = MIDDLE, turned = 0 } = {}) =>
  (p: Point): Point => {
    const a = (angle * Math.PI) / 180;
    const t = (turned * Math.PI) / 180;
    const [x, y] = [p.x * Math.cos(t) - p.y * Math.sin(t), p.x * Math.sin(t) + p.y * Math.cos(t)];
    const depth = metres * 1000 + x * Math.sin(a);
    return { x: middle.x + (zoom * x * Math.cos(a)) / depth, y: middle.y + (zoom * y) / depth };
  };
const lines = (path: string): Point[][] =>
  path
    .split("M")
    .slice(1)
    .map((line) =>
      line
        .replace("Z", "")
        .split("L")
        .map((p) => {
          const [x, y] = p.split(" ").map(Number);
          return { x: x!, y: y! };
        }),
    );
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

describe("the lines", () => {
  const draw = (see: (p: Point) => Point, playing = false) => {
    const { path, twenty, label } = boardLines(homography(CALIBRATION_MM, CALIBRATION_MM.map(see))!, playing);
    return { drawn: lines(path), twenty: lines(twenty), label };
  };

  it.each([0, 25, 45, 60, -25, -45, -60])("lie on the rings and wires from %i degrees to the side", (angle) => {
    const see = camera(angle);
    const { drawn, twenty, label } = draw(see);
    const on = (line: Point[], real: Point[]) => {
      expect(line).toHaveLength(real.length);
      real.forEach((p, i) => expect(apart(line[i]!, see(p))).toBeLessThan(0.01));
    };
    expect(drawn).toHaveLength(3 + 18);
    // Past the double ring, on both sides of the real number.
    expect(twenty).toHaveLength(2);
    [170, 107.4, 15.9].forEach((r, i) =>
      on(
        drawn[i]!,
        Array.from({ length: 72 }, (_, k) => polar(k * 5, r)),
      ),
    );
    on(twenty[0]!, [polar(-9, 15.9), polar(-9, 225)]);
    on(twenty[1]!, [polar(9, 15.9), polar(9, 225)]);
    for (let i = 0; i < 18; i++) on(drawn[3 + i]!, [polar(27 + 18 * i, 115), polar(27 + 18 * i, 155)]);
    expect(apart(label!, see(polar(0, 134)))).toBeLessThan(0.01);
  });

  it("frames another number than the real 20 when the model has the board turned by one segment", () => {
    const real = camera(25);
    const { twenty, label } = draw(camera(25, { turned: 18 }));
    // All lines are still on real rings and wires, so only the 20 shows it.
    expect(apart(twenty[0]![1]!, real(polar(9, 225)))).toBeLessThan(0.01);
    expect(apart(twenty[1]![1]!, real(polar(27, 225)))).toBeLessThan(0.01);
    expect(apart(label!, real(polar(18, 134)))).toBeLessThan(0.01);
  });

  it("draws only the two large rings and the 20's wires in a game", () => {
    const { drawn, twenty, label } = draw(camera(0), true);
    expect(drawn.map((l) => l.length)).toEqual([72, 72]);
    expect(twenty).toHaveLength(2);
    expect(label).toBeNull();
  });

  it("leaves out the label while the ring around a dart is within 16 px of it, at every size of the picture", () => {
    const label = { x: 50, y: 20 };
    expect(hasRoom(label, [], 358)).toBe(true);
    expect(hasRoom(label, [{ x: 54, y: 20 }], 358)).toBe(false);
    expect(hasRoom(label, [{ x: 50, y: 15.4 }], 358)).toBe(true);
    // The same place on the board, on a smaller screen.
    expect(hasRoom(label, [{ x: 50, y: 15.4 }], 288)).toBe(false);
    expect(
      hasRoom(
        label,
        [
          { x: 80, y: 80 },
          { x: 50, y: 21 },
        ],
        358,
      ),
    ).toBe(false);
  });
});

/** The model's results, one every 100 ms unless told otherwise. */
function results() {
  const board = new DrawnBoard();
  let at = 1000;
  let draws = 0;
  board.subscribe(() => draws++);
  return {
    board,
    see: (view: ((p: Point) => Point) | null, { times = 1, ms = 100, frame = FRAME, scale = 0.33 } = {}) => {
      for (let i = 0; i < times; i++) {
        at += ms;
        const calibration = CALIBRATION_MM.map(view ?? camera(0));
        board.seen({ boardFound: view !== null, calibration }, frame, scale, at);
      }
    },
    lines: () => board.current().lines,
    visible: () => board.current().lines?.visible ?? false,
    draws: () => draws,
    /** How far the drawn points are from this view, in pixels of the frame. */
    off: (view: (p: Point) => Point) =>
      Math.max(...board.current().lines!.points.map((p, i) => apart(p, view(CALIBRATION_MM[i]!)))),
  };
}
const moved = (x: number) => camera(0, { middle: { x: MIDDLE.x + x, y: MIDDLE.y } });
/** Pixels in the frame for a mm on the board, from the front at 1 m. */
const PX = 1.2;

describe("when the lines show", () => {
  it("shows after two results in a row with a board", () => {
    const { see, visible } = results();
    see(camera(0));
    see(null);
    see(camera(0));
    expect(visible()).toBe(false);
    see(camera(0));
    expect(visible()).toBe(true);
  });

  it("stays when the board is missed once, or for less than 500 ms", () => {
    const { see, visible, draws } = results();
    see(camera(0), { times: 2 });
    const before = draws();
    // Slow phone: once, but for a long time.
    see(null, { ms: 900 });
    see(camera(0));
    see(null, { times: 5 });
    expect(visible()).toBe(true);
    see(camera(0));
    expect(draws()).toBe(before);
    see(null, { times: 6 });
    expect(visible()).toBe(false);
  });

  it("comes back in the new place, as new lines", () => {
    const { see, visible, lines, off } = results();
    see(camera(0), { times: 2 });
    const { nth } = lines()!;
    see(null, { times: 6 });
    // Fading out where they were.
    expect(off(camera(0))).toBe(0);
    see(moved(300));
    expect(visible()).toBe(false);
    see(moved(300));
    expect(visible()).toBe(true);
    expect(off(moved(300))).toBe(0);
    expect(lines()!.nth).toBe(nth + 1);
  });

  it.each(["paused", "error", "starting"] as const)("goes at once with %s, and starts again", (status) => {
    const { board, see, lines, visible } = results();
    see(camera(0), { times: 2 });
    board.event({ type: "status", status });
    expect(lines()).toBeNull();
    see(camera(0));
    expect(lines()).toBeNull();
    see(camera(0));
    expect(visible()).toBe(true);
  });

  it("stays when the detector says ready or no board, because it does so for every single picture", () => {
    const { board, see, visible } = results();
    see(camera(0), { times: 2 });
    board.event({ type: "status", status: "no-board" });
    board.event({ type: "status", status: "ready" });
    expect(visible()).toBe(true);
  });

  it("goes at once when the picture changes size", () => {
    const { see, lines } = results();
    see(camera(0), { times: 2 });
    const frame = { width: 1080, height: 1920 };
    see(camera(0), { frame });
    expect(lines()).toBeNull();
    see(camera(0), { frame });
    expect(lines()!.frame).toEqual(frame);
  });
});

it("can be taken away at once, with its hint, until the detector starts again", () => {
  const { board, see, lines, visible } = results();
  // Far away: 300 mm at 2.5 m is small in the picture.
  const far = camera(0, { metres: 2.5 });
  see(far, { times: 30 });
  expect(visible()).toBe(true);
  expect(board.hints.current()).toBe("far");
  board.takeAway();
  expect(lines()).toBeNull();
  expect(board.hints.current()).toBeNull();
  board.event({ type: "status", status: "no-board" });
  board.event({ type: "status", status: "ready" });
  see(far, { times: 30 });
  expect(lines()).toBeNull();
  expect(board.hints.current()).toBeNull();
  board.event({ type: "status", status: "starting" });
  see(far, { times: 2 });
  expect(visible()).toBe(true);
});

describe("where the lines are", () => {
  it("moves calmly within 10 mm: most of the way in 400 ms, and there within about a second and a half", () => {
    const { see, off } = results();
    see(camera(0), { times: 2 });
    see(moved(9 * PX), { times: 4 });
    expect(off(moved(9 * PX)) / PX).toBeCloseTo(9 * Math.exp(-1), 1);
    see(moved(9 * PX), { times: 12 });
    expect(off(moved(9 * PX)) * 0.33).toBeLessThanOrEqual(0.5);
  });

  it("measures those 10 mm on the board, so it's the same from the side and from further away", () => {
    for (const [angle, metres] of [
      [0, 1],
      [60, 1],
      [-45, 2],
    ] as const) {
      const see = camera(angle, { metres });
      const shifted = (mm: number) => (p: Point) => see({ x: p.x + mm, y: p.y });
      const near = results();
      near.see(see, { times: 2 });
      near.see(shifted(9.9), { scale: 2 });
      expect(near.off(see), `${angle} degrees`).toBeGreaterThan(0);
      const far = results();
      far.see(see, { times: 2 });
      far.see(shifted(10.1), { scale: 2 });
      expect(far.off(see), `${angle} degrees`).toBe(0);
    }
  });

  it("ignores one result that is further off, and follows two in a row", () => {
    const { see, off, draws } = results();
    see(camera(0), { times: 2 });
    const before = draws();
    see(moved(100));
    see(camera(0));
    see(moved(100));
    see(camera(0));
    expect(draws()).toBe(before);
    see(moved(100));
    see(moved(140));
    expect(off(moved(140))).toBe(0);
  });

  it("follows a phone that moves, also when it misses the board now and then", () => {
    const { see, off } = results();
    see(camera(0), { times: 2 });
    see(moved(100));
    see(null);
    see(moved(100));
    expect(off(moved(100))).toBe(0);
    // 200 mm per second. Drawn no more than 250 ms behind, just before each redraw.
    for (let i = 1; i <= 20; i++) {
      see(moved(100 + i * 20 * PX));
      if (i > 2) expect(off(moved(100 + i * 20 * PX)) / PX).toBeLessThanOrEqual(50);
    }
  });

  it("doesn't redraw for less than half a pixel on the screen", () => {
    const { see, draws } = results();
    see(camera(0), { times: 2 });
    const before = draws();
    see(moved(1.4), { times: 50 });
    expect(draws()).toBe(before);
    see(moved(2.5), { times: 50 });
    expect(draws()).toBe(before + 1);
  });

  it("doesn't change the model's own points", () => {
    const board = new DrawnBoard();
    const calibration = CALIBRATION_MM.map(camera(0));
    const copy = structuredClone(calibration);
    for (let at = 0; at < 1000; at += 100) board.seen({ boardFound: true, calibration }, FRAME, 1, at);
    expect(calibration).toEqual(copy);
  });
});

it("lets the room hear a dart before the drawing does, and also when the drawing fails", () => {
  const order: string[] = [];
  const event = drawingLast(
    (segment: string) => order.push(`room ${segment}`),
    (segment: string) => {
      order.push(`drawing ${segment}`);
      throw new Error("no drawing");
    },
    (e) => order.push(String(e)),
  );
  event("T20");
  event("S5");
  expect(order).toEqual([
    ...["room T20", "drawing T20", "Error: no drawing"],
    ...["room S5", "drawing S5", "Error: no drawing"],
  ]);
});

it("takes the drawing away when measuring the board fails, after the room got its result", () => {
  const { board, see, lines, visible } = results();
  see(camera(0), { times: 5 });
  expect(visible()).toBe(true);
  vi.spyOn(board.hints, "seen").mockImplementation(() => {
    throw new Error("no measurement");
  });
  const room: string[] = [];
  const result = drawingLast(
    () => room.push("result"),
    () => see(camera(0), { times: 1 }),
    () => board.takeAway(),
  );
  result();
  result();
  expect(room).toEqual(["result", "result"]);
  expect(lines()).toBeNull();
  expect(board.hints.current()).toBeNull();
});

describe("the darts", () => {
  const dart = (x?: number, y?: number) =>
    ({ type: "dart", dart: { segment: "S20", ...(x !== undefined && { x, y }) } }) as const;

  it("keeps the ones the phone counted until its takeout, also while the lines are gone", () => {
    const { board, see } = results();
    see(camera(0), { times: 2 });
    board.event(dart(3, -120));
    board.event(dart());
    board.event({ type: "status", status: "paused" });
    board.event(dart(-40, 20));
    expect(board.current().darts).toEqual([
      { x: 3, y: -120 },
      { x: -40, y: 20 },
    ]);
    board.event({ type: "takeout" });
    expect(board.current().darts).toEqual([]);
  });

  it("forgets them when the detector starts again", () => {
    const { board } = results();
    board.event(dart(3, -120));
    board.event({ type: "status", status: "starting" });
    expect(board.current().darts).toEqual([]);
  });
});

describe("a light that shines into the lens", () => {
  /** Measured each second, as before a game. */
  const lamp = () => {
    const h = new SpotHints();
    let at = 0;
    const measured = (light: number, dark: number, times: number, black: number | null = dark) => {
      for (let i = 0; i < times; i++) h.lit({ light, dark, noise: 1, black }, (at += 1100));
      return h.spot().glare;
    };
    return { h, measured };
  };

  it("is told after 2 seconds in a row, and goes after 3 seconds without", () => {
    const { measured } = lamp();
    expect(measured(200, 130, 2)).toBe("unknown");
    expect(measured(200, 130, 1)).toBe("better");
    expect(measured(200, 60, 3)).toBe("better");
    // It starts counting again.
    expect(measured(200, 130, 1)).toBe("better");
    expect(measured(200, 60, 3)).toBe("better");
    expect(measured(200, 60, 1)).toBe("good");
  });

  it("isn't told for somebody who walks past", () => {
    const { measured } = lamp();
    measured(200, 60, 4);
    for (let i = 0; i < 5; i++) {
      expect(measured(200, 130, 2)).toBe("good");
      expect(measured(200, 60, 1)).toBe("good");
    }
  });

  it("is a picture in which the dark segments are pale, not a dim one", () => {
    // Exactly 0.6 times as bright, a little more, and a little more but not bright.
    expect(lamp().measured(200, 120, 9)).toBe("good");
    expect(lamp().measured(200, 121, 9)).toBe("better");
    expect(lamp().measured(160, 100, 9)).toBe("good");
    expect(lamp().measured(160, 101, 9)).toBe("better");
    expect(lamp().measured(40, 30, 9)).toBe("good");
    // Between the two limits nothing changes.
    const { measured } = lamp();
    measured(200, 130, 3);
    expect(measured(200, 115, 9)).toBe("better");
    expect(measured(200, 109, 4)).toBe("good");
  });

  it("isn't a board with pale segments: the ring around them is still black", () => {
    expect(lamp().measured(200, 150, 9, 30)).toBe("good");
    expect(lamp().measured(200, 150, 9, 100)).toBe("good");
    expect(lamp().measured(200, 150, 9, 101)).toBe("better");
    // Without the ring in the picture nobody can tell.
    expect(lamp().measured(200, 150, 9, null)).toBe("good");
  });

  it("isn't a reason to move the phone during a game, and starts again with the others", () => {
    const { h, measured } = lamp();
    let told = 0;
    h.subscribe(() => told++);
    expect(measured(200, 130, 3)).toBe("better");
    expect([h.current(), told]).toEqual([null, 1]);
    h.restart();
    expect([h.spot().glare, told]).toEqual(["unknown", 2]);
    expect(measured(200, 130, 2)).toBe("unknown");
  });

  it("isn't told after something went wrong with the drawing", () => {
    const board = new DrawnBoard();
    const measured = () => {
      for (let at = 0; at < 5000; at += 1100) board.lit({ light: 200, dark: 130, noise: 1, black: 130 }, at);
      return board.hints.spot().glare;
    };
    expect(measured()).toBe("better");
    board.takeAway();
    expect(measured()).toBe("unknown");
  });
});

describe("hints for a better spot", () => {
  /** At `size` of the picture, seen from `angle` degrees, and so many pixels from the middle. */
  const hints = () => {
    const h = new SpotHints();
    let at = 0;
    return (size: number, angle: number, ms: number, [x, y] = [0, 0]) => {
      const metres = (1200 * 340) / 1080 / size / 1000;
      const middle = { x: MIDDLE.x + x, y: MIDDLE.y + y };
      for (let i = 0; i < ms; i += 100) {
        at += 100;
        h.seen(CALIBRATION_MM.map(camera(angle, { metres, middle })), FRAME, at);
      }
      return h.current();
    };
  };
  /** The same, and then each point. */
  const spots = () => {
    const h = new SpotHints();
    let at = 0;
    let told = 0;
    h.subscribe(() => told++);
    return {
      h,
      told: () => told,
      see: (size: number, angle: number, ms: number, [x, y] = [0, 0]) => {
        const middle = { x: MIDDLE.x + x, y: MIDDLE.y + y };
        for (let i = 0; i < ms; i += 100) {
          at += 100;
          const see = camera(angle, { metres: (1200 * 340) / 1080 / size / 1000, middle });
          h.seen(CALIBRATION_MM.map(see), FRAME, at);
        }
        const { "cut-off": cutOff, far, steep } = h.spot();
        return [cutOff, far, steep].join(" ");
      },
    };
  };

  it("knows of each point how it is, a moment after it began to look", () => {
    const { h, see, told } = spots();
    expect(see(0.6, 0, 1000)).toBe("unknown unknown unknown");
    expect(see(0.6, 0, 100)).toBe("good good good");
    // Nothing new.
    const before = h.spot();
    see(0.6, 0, 3000);
    expect(h.spot()).toBe(before);
    // More than one can be better, while there is one hint.
    expect(see(0.3, 50, 2100)).toBe("good better better");
    expect(h.current()).toBe("far");
    expect(see(0.6, 50, 1100)).toBe("good good better");
    expect(told()).toBe(3);
    h.restart();
    expect(see(0.6, 50, 100)).toBe("unknown unknown unknown");
    expect(h.current()).toBeNull();
  });

  it("doesn't call something good that is not", () => {
    const { see } = spots();
    // Not on the way to "can be better" either, and it starts again when it changes its mind.
    expect(see(0.3, 0, 2000)).toBe("good unknown good");
    expect(see(0.6, 0, 1000)).toBe("good unknown good");
    expect(see(0.3, 0, 2000)).toBe("good unknown good");
    expect(see(0.3, 0, 100)).toBe("good better good");
    // Between the two limits: as it was, or good when it wasn't known.
    expect(see(0.37, 0, 3000)).toBe("good better good");
    expect(spots().see(0.36, 0, 1100)).toBe("good good good");
  });

  it("shows after 2 seconds below the limit, and goes after 1 second well above it", () => {
    const see = hints();
    expect(see(0.34, 0, 2000)).toBeNull();
    expect(see(0.34, 0, 100)).toBe("far");
    // Between the two limits nothing changes.
    expect(see(0.37, 0, 5000)).toBe("far");
    expect(see(0.39, 0, 900)).toBe("far");
    expect(see(0.37, 0, 100)).toBe("far");
    expect(see(0.39, 0, 1000)).toBe("far");
    expect(see(0.39, 0, 100)).toBeNull();
    expect(see(0.36, 0, 5000)).toBeNull();
  });

  it("starts counting again after one result that is fine", () => {
    const see = hints();
    see(0.34, 0, 1900);
    see(0.5, 0, 100);
    expect(see(0.34, 0, 2000)).toBeNull();
  });

  it("says that the angle is steep below 0.70, until 0.74", () => {
    const see = hints();
    expect(see(0.6, 44, 5000)).toBeNull();
    expect(see(0.6, 46, 2100)).toBe("steep");
    expect(see(0.6, 43, 5000)).toBe("steep");
    expect(see(0.6, 41, 1100)).toBeNull();
  });

  it("says that the board is cut off once the ring sticks out of the picture on the page by 2%, until it is all in it", () => {
    // Of a ring of 0.6 there are 216 pixels to the edge of the square, and 2% is 22 pixels.
    for (const [x, y] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const see = hints();
      const aside = (px: number): [number, number] => [px * x, px * y];
      expect(see(0.6, 0, 5000, aside(234))).toBeNull();
      expect(see(0.6, 0, 2000, aside(241))).toBeNull();
      expect(see(0.6, 0, 100, aside(241))).toBe("cut-off");
      expect(see(0.6, 0, 5000, aside(220))).toBe("cut-off");
      expect(see(0.6, 0, 1000, aside(212))).toBe("cut-off");
      expect(see(0.6, 0, 100, aside(212))).toBeNull();
    }
  });

  it("doesn't mind the numbers outside the ring, but does mind a ring that is larger than the picture", () => {
    const see = hints();
    expect(see(0.98, 0, 5000)).toBeNull();
    expect(see(1.06, 0, 2100)).toBe("cut-off");
  });

  it("says that it is cut off before anything else, because moving closer would make that worse", () => {
    const see = hints();
    expect(see(0.3, 50, 2100, [500, 0])).toBe("cut-off");
    expect(see(0.3, 50, 1100)).toBe("far");
    expect(see(0.6, 50, 1100)).toBe("steep");
  });

  it("says one thing at a time, the distance first", () => {
    const see = hints();
    expect(see(0.6, 50, 2100)).toBe("steep");
    expect(see(0.3, 50, 2000)).toBe("steep");
    expect(see(0.3, 50, 100)).toBe("far");
    expect(see(0.6, 50, 1100)).toBe("steep");
  });
});

it("takes the rings away when a person ends the visit, and gives them back when that is undone", () => {
  const drawn = new DrawnBoard();
  const dart = (x: number) => ({ type: "dart", dart: { segment: "S20", x, y: -110 } }) as const;
  const rings = () => drawn.current().darts.map((p) => p.x);
  drawn.event(dart(1));
  drawn.event(dart(2));
  drawn.visitOver();
  drawn.visitOver();
  expect(rings()).toEqual([]);
  drawn.visitBack();
  expect(rings()).toEqual([1, 2]);
  drawn.visitOver();
  drawn.event(dart(3));
  drawn.visitBack();
  expect(rings()).toEqual([3]);
});

it("takes away the ring of what was never a dart, also when another camera measured it", () => {
  const drawn = new DrawnBoard();
  const dart = (x: number) => ({ type: "dart", dart: { segment: "S20", x, y: -110 } }) as const;
  const rings = () => drawn.current().darts.map((p) => p.x);
  for (const x of [0, 10, 60]) drawn.event(dart(x));
  drawn.noDart({ segment: "S20", x: 13, y: -110 });
  expect(rings()).toEqual([0, 60]);
  // None of these is there.
  drawn.noDart({ segment: "S20", x: 76, y: -110 });
  drawn.noDart({ segment: "S20" });
  expect(rings()).toEqual([0, 60]);
  drawn.noDart({ segment: "S20", x: 60, y: -110 });
  drawn.noDart({ segment: "S20", x: 0, y: -110 });
  drawn.noDart({ segment: "S20", x: 0, y: -110 });
  expect(rings()).toEqual([]);
});
