/**
 * What the camera page passes on for the rule about two tips in line with one dart (in-line.ts in packages/protocol), with
 * the real count behind it.
 */
import type * as Onnx from "@knurl/detector-onnx";
import type { DetectorEvent, LeftOut, PhonePlace } from "@knurl/protocol/detector";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Runtime from "./onnxRuntime";
import type * as Note from "./openNote";
import type { Twenty } from "./twenty";

const SIDE: PhonePlace = { x: 720, y: 360, z: 940 };
const FRAME = { width: 1080, height: 1920 };
/** The four points of the board as a phone sees them that stands there and looks at the bull. */
function pointsFrom(at: PhonePlace) {
  const size = Math.hypot(at.x, at.y, at.z);
  const ahead = [-at.x / size, -at.y / size, -at.z / size] as const;
  const flat = Math.hypot(ahead[0], ahead[2]);
  const right = [-ahead[2] / flat, 0, ahead[0] / flat] as const;
  const up = [-right[2] * ahead[1], right[2] * ahead[0] - right[0] * ahead[2], right[0] * ahead[1]] as const;
  return [81, 261, 171, 351].map((angle) => {
    const [a, r] = [((angle + 18) * Math.PI) / 180, 170];
    const v = [r * Math.cos(a) - at.x, r * Math.sin(a) - at.y, -at.z] as const;
    const [x, y, z] = [right, up, ahead].map((w) => w[0] * v[0] + w[1] * v[1] + w[2] * v[2]) as [
      number,
      number,
      number,
    ];
    const k = (0.7 * FRAME.height) / z;
    return { x: FRAME.width / 2 + x * k, y: FRAME.height / 2 - y * k, confidence: 0.9 };
  });
}
type Tip = [number, number, string, number];
const T20: Tip = [0, -103, "T20", 0.8];
/** In line with the one in the treble, from that side. */
const BARREL: Tip = [-19.9, -101.4, "S5", 0.55];

let seen: { tips: Tip[]; from: PhonePlace | null };
let goes: "on" | "again";
let moved: boolean;
let counts: boolean;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  seen = { tips: [], from: SIDE };
  [goes, moved, counts] = ["on", false, true];
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("location", { href: "https://knurl.test/r/ABC/camera", search: "" });
  vi.resetModules();
  const detect = () => {
    const darts = seen.tips.map(([boardX, boardY, segment, confidence]) => ({ boardX, boardY, segment, confidence }));
    const calibration = pointsFrom(seen.from ?? SIDE);
    return Promise.resolve({ boardFound: seen.from !== null, calibration, frame: FRAME, darts, others: [] });
  };
  vi.doMock("@knurl/detector-onnx", async (real) => ({
    ...(await real<typeof Onnx>()),
    Detector: {
      create: () =>
        Promise.resolve({ backend: "webgpu", detect, resetCrop: () => undefined, release: () => undefined }),
    },
    isBroken: () => false,
  }));
  vi.doMock("./onnxRuntime", async (real) => ({
    ...(await real<typeof Runtime>()),
    loadRuntime: () => Promise.resolve({}),
    missesCard: () => Promise.resolve(false),
    startAny: (start: (anew: boolean) => Promise<unknown>) => start(false),
  }));
  vi.doMock("./modelFiles", () => ({
    modelFile: (url: string) => Promise.resolve(url),
    keepOnly: () => Promise.resolve(),
  }));
  vi.doMock("./newVersion", () => ({ newVersionFirst: () => Promise.resolve() }));
  vi.doMock("./openNote", async (real) => ({ ...(await real<typeof Note>()), lastPageKnown: () => Promise.resolve() }));
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
});
afterEach(() => {
  for (const name of ["@knurl/detector-onnx", "./onnxRuntime", "./modelFiles", "./newVersion", "./openNote"])
    vi.doUnmock(name);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The camera page's count, ten looks a second. */
async function camera() {
  const { cameraModelDetector } = await import("./cameraModel");
  const events: string[] = [];
  const out: LeftOut[] = [];
  /** What each look said about the place of the phone. */
  const places: (PhonePlace | null | undefined)[] = [];
  const twenty = {
    look: () => (counts ? "counts" : "waits"),
    goesOn: () => goes,
    hasMoved: () => moved,
    wasAsked: () => false,
    wantsBeside: () => false,
    cameraStarts: () => undefined,
    isUnknown: () => false,
  } as unknown as Twenty;
  const model = cameraModelDetector(
    () => undefined,
    (_r, _v, _f, _c, phone) => void places.push(phone),
    () => undefined,
    twenty,
    undefined,
    null,
    undefined,
    (change) => void out.push(change),
  );
  let pictures = 0;
  const video = { getVideoPlaybackQuality: () => ({ totalVideoFrames: ++pictures }) } as unknown as HTMLVideoElement;
  const emit = (e: DetectorEvent) => {
    if (e.type === "dart") events.push(e.dart.segment);
    if (e.type === "takeout") events.push("out");
  };
  const start = () => model.start({ video, emit, signal: new AbortController().signal });
  await start();
  /** So many looks at this. */
  const looks = async (n: number, tips: Tip[] = []) => {
    seen.tips = tips;
    const until = places.length + n;
    while (places.length < until) await vi.advanceTimersByTimeAsync(20);
  };
  return { model, looks, out, places, start, events: () => events.splice(0).join() };
}

it("counts one of two in line when the phone stands to the side, and both after a person touched the turn", async () => {
  const c = await camera();
  await c.looks(15);
  await c.looks(12, [T20, BARREL]);
  expect(c.events()).toBe("T20");
  expect(c.out).toMatchObject([{ dart: { segment: "S5" }, instead: { segment: "T20" }, inLine: true }]);
  // The turn goes on while only that one is in view.
  await c.looks(15, [BARREL]);
  expect(c.events()).toBe("");
  // And it isn't the next player's.
  c.model.visitOver();
  await c.looks(12, [T20, BARREL]);
  expect(c.events()).toBe("");
  await c.looks(20);
  c.model.touched();
  // In another place: what was in the first one is old for a while.
  await c.looks(12, [
    [0, 0, "DB", 0.8],
    [-19.5, 4.3, "S11", 0.55],
  ]);
  expect(c.events().replace("out,", "")).toBe("DB,S11");
});

it("counts both straight in front, and when the points don't say where the phone is", async () => {
  const c = await camera();
  seen.from = { x: 0, y: 0, z: 1200 };
  await c.looks(15);
  await c.looks(12, [T20, BARREL]);
  expect(c.events()).toBe("T20,S5");

  const other = await camera();
  seen.from = SIDE;
  // Fewer looks than it needs to know the place.
  await other.looks(1);
  expect(other.places).toEqual([null]);
});

it("hears that a dart which is just landing is of the turn that begins", async () => {
  const c = await camera();
  for (const landing of [true, false]) {
    await c.looks(15);
    await c.looks(1, [T20]);
    c.model.visitOver(false, landing);
    await c.looks(8, [T20]);
    expect(c.events().replace("out", ""), String(landing)).toBe(landing ? "T20" : "");
  }
});

it("says where the phone is as one and the same object, until it may be somewhere else", async () => {
  const c = await camera();
  const last = () => c.places.at(-1);
  await c.looks(10);
  expect(c.places.slice(0, 4)).toEqual([null, null, null, null]);
  const at = last()!;
  expect(Math.hypot(at.x - SIDE.x, at.y - SIDE.y, at.z - SIDE.z)).toBeLessThan(3);
  expect(new Set(c.places.slice(4))).toEqual(new Set([at]));
  // Without the board, or while it isn't sure of the 20, a look says nothing about it.
  seen.from = null;
  await c.looks(1);
  expect(last()).toBeUndefined();
  seen.from = SIDE;
  counts = false;
  await c.looks(1);
  expect(last()).toBeUndefined();
  counts = true;
  await c.looks(1);
  expect(last()).toBe(at);

  for (const [what, begin, over] of [
    ["the board moved", () => (moved = true), () => (moved = false)],
    ["it begins again", () => (goes = "again"), () => (goes = "on")],
  ] as const) {
    begin();
    await c.looks(1);
    expect(last(), what).toBeNull();
    over();
    await c.looks(5);
    expect(last(), what).toEqual(at);
  }
  await c.model.stop();
  await c.start();
  await c.looks(1);
  expect(last()).toBeNull();
});
