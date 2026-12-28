import { CALIBRATION_MM, type DetectionResult } from "@knurl/detector-onnx";
import { expect, it } from "vitest";
import { LightMeter, lightOf } from "./light";

const SIDE = 640;
/** Pixels for each mm. The bull is in the middle. */
const SCALE = 1.5;
const at = (mm: { x: number; y: number }, dx = 0) => ({ x: 320 + dx + mm.x * SCALE, y: 320 + mm.y * SCALE });

/**
 * A board of which the light segments have one value, the dark ones another, and what is outside them a third; `shift` goes
 * up and down by pixel.
 */
function board({ light = 170, dark = 30, ring = 12, shift = 0, wires = 0 } = {}): Uint8ClampedArray {
  const data = new Uint8ClampedArray(4 * SIDE * SIDE);
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) {
      const [dx, dy] = [x - 320, y - 320];
      const k = Math.floor(((Math.atan2(dx, -dy) * 180) / Math.PI + 369) / 18) % 20;
      const value =
        (Math.hypot(dx, dy) > 170 * SCALE ? ring : k % 2 === 1 ? light : dark) + ((x + y) % 2 ? shift : -shift);
      data.set([value, value, value, 255], 4 * (y * SIDE + x));
    }
  // A few darts and a logo: 5% of the picture.
  for (let i = 0; i < wires * SIDE * SIDE; i++)
    data.fill(255, 4 * ((i * 7919) % (SIDE * SIDE)), 4 * ((i * 7919) % (SIDE * SIDE)) + 3);
  return data;
}

it("measures the light and the dark segments, and how much the picture trembles", () => {
  const [now, before] = [board({ shift: 2 }), board({ shift: -2 })];
  expect(lightOf(now, before, SIDE, at)).toEqual({
    light: expect.closeTo(170, -1) as number,
    dark: expect.closeTo(30, -1) as number,
    noise: expect.closeTo(4 / 0.954, 5) as number,
    black: expect.closeTo(12, -1) as number,
  });
  // A few darts and a logo don't matter.
  const { light, dark } = lightOf(board({ wires: 0.05 }), board({ wires: 0.05 }), SIDE, at)!;
  expect([light, dark]).toEqual([170, 30]);
});

it("knows a dark board from a light one, and says nothing when half of it is out of the picture", () => {
  const dim = board({ light: 40, dark: 8 });
  expect(lightOf(dim, dim, SIDE, at)).toMatchObject({
    ...{ light: 40, dark: expect.closeTo(8, 5) as number, noise: 0 },
  });
  const out = (mm: { x: number; y: number }) => ({ x: at(mm).x + 400, y: at(mm).y });
  expect(lightOf(dim, dim, SIDE, out)).toBeNull();
});

it("finds the black between the numbers, also when some of it isn't black", () => {
  const black = (data: Uint8ClampedArray, to = at) => lightOf(data, data, SIDE, to)!.black;
  expect(black(board({ dark: 140, ring: 25 }))).toBeCloseTo(25, 5);
  // A white label over most of the ring.
  const label = board({ ring: 25 });
  label.fill(240, 0, 4 * SIDE * 480);
  expect(black(label)).toBeCloseTo(25, 5);
  // One black pixel isn't black.
  const lamp = board({ ring: 140 });
  const { x, y } = at({ x: 190 * Math.sin(Math.PI / 20), y: -190 * Math.cos(Math.PI / 20) });
  lamp.fill(0, 4 * (Math.round(y) * SIDE + Math.round(x)), 4 * (Math.round(y) * SIDE + Math.round(x)) + 3);
  expect(black(lamp)).toBeCloseTo(140, 5);
  // So close that the ring isn't in the picture, but the segments are.
  expect(black(board(), (mm) => ({ x: 320 + 2.4 * mm.x, y: 320 + 2.4 * mm.y }))).toBeNull();
});

type Look = Pick<DetectionResult, "boardFound" | "calibration" | "crop" | "frame">;
const look = (more: Partial<Look> & { dx?: number } = {}): Look => ({
  boardFound: true,
  calibration: CALIBRATION_MM.map((mm) => ({ ...at(mm, more.dx ?? 0), confidence: 0.9 })),
  crop: { x: 0, y: 0, size: 640 },
  frame: { width: 640, height: 640 },
  ...more,
});
const FRAME = {} as CanvasImageSource;

/** A meter with pictures that tremble, as those of a camera do. */
function meter(pictures: () => Uint8ClampedArray | null = () => board({ shift: ++nth % 2 ? 2 : -2 })) {
  const failures: unknown[] = [];
  let drawn = 0;
  const m = new LightMeter(
    () => (drawn++, pictures()),
    (e) => failures.push(e),
  );
  return { m, failures, drawn: () => drawn };
}
let nth = 0;

it("compares two looks after each other about every ten seconds, and draws nothing in between", () => {
  const { m, drawn } = meter();
  const measured: number[] = [];
  for (let t = 0; t <= 25_000; t += 100) if (m.look(look(), FRAME, true, t)) measured.push(t);
  expect(measured).toEqual([100, 10_200, 20_300]);
  expect(drawn()).toBe(6);
});

it("measures every second for a tip, also when the phone smooths all of the noise away", () => {
  const still = board();
  const often = new LightMeter(() => still, undefined, true);
  const measured: number[] = [];
  for (let t = 0; t <= 3500; t += 100) if (often.look(look(), FRAME, true, t)) measured.push(t);
  expect(measured).toEqual([100, 1200, 2300, 3400]);
});

it("measures soon after someone changed a dart", () => {
  const { m } = meter();
  for (const t of [0, 100]) m.look(look(), FRAME, true, t);
  expect(m.look(look(), FRAME, true, 200)).toBeNull();
  m.soon();
  expect(m.look(look(), FRAME, true, 300)).toBeNull();
  expect(m.look(look(), FRAME, true, 400)).toMatchObject({ light: expect.any(Number) as number });
});

it("only compares looks that belong together, and tries again a second later", () => {
  for (const [what, second, when] of [
    ["the board moved", look({ dx: 8 }), 100],
    ["the camera's picture has another size", look({ frame: { width: 1280, height: 720 } }), 100],
    ["it took too long", look(), 2500],
  ] as const) {
    const { m } = meter();
    m.look(look(), FRAME, true, 0);
    expect(m.look(second, FRAME, true, when), what).toBeNull();
    expect(m.look(look(), FRAME, true, when + 900), what).toBeNull();
    expect(m.look(look(), FRAME, true, when + 950), what).toBeNull();
    m.look(look(), FRAME, true, when + 1000);
    expect(m.look(look(), FRAME, true, when + 1100), what).not.toBeNull();
  }
  // The model's points tremble a little.
  const { m } = meter();
  m.look(look(), FRAME, true, 0);
  expect(m.look(look({ dx: 2 }), FRAME, true, 100)).not.toBeNull();
});

it("measures nothing without the board, its picture, or knowing which number is the 20", () => {
  for (const [first, frame, sure] of [
    [look({ boardFound: false }), FRAME, true],
    [look(), null, true],
    [look(), FRAME, false],
  ] as const) {
    const { m, drawn } = meter();
    m.look(first, frame, sure, 0);
    expect(drawn()).toBe(0);
    // Neither as the second of the two.
    m.look(look(), FRAME, true, 100);
    expect(m.look(first, frame, sure, 200)).toBeNull();
    expect(m.look(look(), FRAME, true, 300)).toBeNull();
  }
});

it("takes the same picture twice for nothing: without any noise it says nothing about the camera", () => {
  const same = board();
  const { m } = meter(() => same);
  m.look(look(), FRAME, true, 0);
  expect(m.look(look(), FRAME, true, 100)).toBeNull();
});

it("measures where the model looked, in the size that the model gets", () => {
  // The same board in a larger picture, of which the model gets a part.
  const large = look({
    calibration: look().calibration.map((p) => ({ ...p, x: 600 + 2 * p.x, y: 100 + 2 * p.y })),
    crop: { x: 600, y: 100, size: 1280 },
    frame: { width: 2560, height: 1440 },
  });
  const { m } = meter();
  m.look(large, FRAME, true, 0);
  const { light, dark } = m.look(large, FRAME, true, 100)!;
  expect([light, dark].map((v) => Math.round(v / 10))).toEqual([17, 3]);
});

it("doesn't take what is outside the camera's picture for black", () => {
  // The model gets a square that is wider than the picture: what is beside it is filled with black.
  const lamp = board({ light: 200, dark: 140, ring: 140 });
  const side = 175 * SCALE;
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++)
      if (Math.abs(x - 320) >= side) lamp.fill(0, 4 * (y * SIDE + x), 4 * (y * SIDE + x) + 3);
  const narrow = look({
    calibration: look().calibration.map((p) => ({ ...p, x: p.x - 320 + side })),
    crop: { x: side - 320, y: 0, size: 640 },
    frame: { width: 2 * side, height: 640 },
  });
  const m = new LightMeter(() => {
    nth++;
    return lamp.map((v, i) => (i % 4 === 3 || v === 0 ? v : v + (nth % 2)));
  });
  m.look(narrow, FRAME, true, 0);
  expect(m.look(narrow, FRAME, true, 100)!.black).toBeGreaterThanOrEqual(140);
});

it("stops when it fails, says so once, and never holds up the camera", () => {
  const { m, failures, drawn } = meter(() => {
    throw new Error("no canvas");
  });
  for (let t = 0; t < 30_000; t += 1000) expect(m.look(look(), FRAME, true, t)).toBeNull();
  expect([failures.length, drawn()]).toEqual([1, 1]);
  const none = meter(() => null);
  for (let t = 0; t < 3000; t += 1000) expect(none.m.look(look(), FRAME, true, t)).toBeNull();
  expect(none.failures).toEqual([]);
});
