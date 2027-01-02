import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHomography, boardView, CALIBRATION_MM, homography, isBoard, type Point } from "./board";
import {
  type BoardChoice,
  centreSquare,
  type Crop,
  cropsClose,
  Detector,
  ModelFailed,
  nextCrop,
  decodeOutputs,
} from "./detector";

const [W, H] = [1920, 1080];
const INPUT = 640;

/** The calibration points in the picture, for a phone `deg` degrees to the right and a board of `fill` x the height. */
function seen(deg: number, fill: number, { x = W / 2, y = H / 2, roll = 0 } = {}): Point[] {
  const [a, t] = [(deg * Math.PI) / 180, (roll * Math.PI) / 180];
  const distance = 1250;
  const focal = (fill * H * distance) / 340;
  return CALIBRATION_MM.map((p) => {
    const depth = distance - p.x * Math.sin(a);
    const [u, v] = [(focal * p.x * Math.cos(a)) / depth, (focal * p.y) / depth];
    return { x: x + u * Math.cos(t) - v * Math.sin(t), y: y + u * Math.sin(t) + v * Math.cos(t) };
  });
}

/** The points the stand-in model reports for a crop, in the frame's pixels, or null for none. */
type Model = (crop: Crop) => { points: Point[]; confidence?: number } | null;

let looks: Crop[] = [];
/** Which picture of the video each look was at. */
let pictures: (number | undefined)[] = [];
/** Every canvas there is, with the picture that is on it. */
let canvases: { width: number; height: number; picture: number | undefined }[] = [];

/** The ONNX Runtime of the last detector(). A copy of it is another one, with the same model. */
let runtime: object;
/** A Detector whose canvas remembers the crop, and whose model answers from it. */
async function detector(
  model: () => Model,
  trackBoard = true,
  busy: () => Promise<void> = () => Promise.resolve(),
  keepAtMost?: number,
): Promise<Detector> {
  let crop: Crop = { x: 0, y: 0, size: 1 };
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      /** Which picture of a video is on it. */
      picture: number | undefined;
      constructor(
        public width: number,
        public height: number,
      ) {
        canvases.push(this);
      }
      getContext = () => ({
        fillRect: () => {},
        clearRect: () => (this.picture = undefined),
        drawImage: (from: { picture?: number }, x: number, y: number, size: number) => {
          this.picture = from.picture;
          crop = { x, y, size };
        },
        getImageData: () => {
          pictures.push(this.picture);
          return { data: new Uint8ClampedArray(4 * INPUT * INPUT) };
        },
      });
    },
  );
  const g = INPUT / 4;
  const run = async () => {
    looks.push(crop);
    await busy();
    const peaks = new Float32Array(5 * g * g);
    const offsets = new Float32Array(2 * g * g);
    const answer = model()(crop);
    answer?.points.forEach((p, c) => {
      const [u, v] = [((p.x - crop.x) / crop.size) * g, ((p.y - crop.y) / crop.size) * g];
      const [i, j] = [Math.floor(u), Math.floor(v)];
      if (i < 0 || j < 0 || i >= g || j >= g) return;
      peaks[c * g * g + j * g + i] = answer.confidence ?? 0.9;
      offsets[j * g + i] = u - i;
      offsets[g * g + j * g + i] = v - j;
    });
    const tensor = (data: Float32Array) => ({ getData: () => Promise.resolve(data) });
    return { peaks: tensor(peaks), offsets: tensor(offsets) };
  };
  const ort = {
    Tensor: class {},
    InferenceSession: { create: () => Promise.resolve({ run, release: () => Promise.resolve() }) },
  };
  runtime = ort;
  return Detector.create({
    model: new Uint8Array(1),
    ort: ort as never,
    executionProviders: ["wasm"],
    warmup: false,
    trackBoard,
    ...(keepAtMost !== undefined && { keepAtMost }),
  });
}
const another = () => ({ model: new Uint8Array(1), ort: { ...runtime } as never, executionProviders: ["wasm"] });

/** Sees the board only where it is at least `min` pixels high in what the model gets, and in full. */
const needsPixels =
  (points: Point[], min: number): Model =>
  (crop) => {
    const long = Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y));
    const inside = points.every(
      (p) => p.x > crop.x && p.y > crop.y && p.x < crop.x + crop.size && p.y < crop.y + crop.size,
    );
    return inside && (long / crop.size) * INPUT >= min ? { points } : null;
  };

const frame = { width: W, height: H } as OffscreenCanvas;
const square = centreSquare(W, H);
const zoomOf = (c: Crop) => Math.round((square.size / c.size) * 100) / 100;

beforeEach(() => {
  looks = [];
  pictures = [];
  canvases = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("looking again when the centred square shows no board", () => {
  /** The middle of each square, as part of the picture, and how much it is enlarged. */
  const places = (w = W, h = H) =>
    looks.map((c) => [zoomOf(c), (c.x + c.size / 2) / w, (c.y + c.size / 2) / h].map((n) => Number(n.toFixed(2))));
  const middle = [1, 0.5, 0.5];

  it("looks once more per frame, in turn: closer by, at the whole picture, and at both ends of it", async () => {
    const d = await detector(() => () => null);
    for (let i = 0; i < 6; i++) expect((await d.detect(frame)).boardFound).toBe(false);
    const closer = [1.5, 0.5, 0.5];
    const others = [closer, [2, 0.5, 0.5], [0.56, 0.5, 0.5], [1, 0.28, 0.5], [1, 0.72, 0.5], closer];
    expect(places()).toEqual(others.flatMap((other) => [middle, other]));
  });

  it("looks above and below the middle in an upright picture, and only closer by in one that is almost square", async () => {
    const d = await detector(() => () => null);
    for (let i = 0; i < 5; i++) await d.detect({ width: H, height: W } as OffscreenCanvas);
    expect(places(H, W).filter((_, i) => i % 2)).toEqual([
      [1.5, 0.5, 0.5],
      [2, 0.5, 0.5],
      [0.56, 0.5, 0.5],
      [1, 0.5, 0.28],
      [1, 0.5, 0.72],
    ]);
    looks = [];
    const other = await detector(() => () => null);
    for (let i = 0; i < 3; i++) await other.detect({ width: H + 50, height: H } as OffscreenCanvas);
    expect(looks.map(zoomOf)).toEqual([1, 1.5, 1, 2, 1, 1.5]);
  });

  it("finds a small board that way, and then follows it with one look per frame", async () => {
    const points = seen(45, 0.32);
    const d = await detector(() => needsPixels(points, 300));
    // 32% of 640 is 205 pixels: too small. 1.5 times is 307, enough.
    const first = await d.detect(frame);
    expect(first.boardFound).toBe(true);
    first.calibration.forEach((p, i) => expect(Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y)).toBeLessThan(0.1));
    looks = [];
    for (let i = 0; i < 5; i++) expect((await d.detect(frame)).boardFound).toBe(true);
    expect(looks).toHaveLength(5);
    const fitted = nextCrop(points, W, H);
    for (const c of looks) {
      expect(c.size).toBeCloseTo(fitted.size, 0);
      expect(c.x).toBeCloseTo(fitted.x, 0);
    }
  });

  it("takes no extra look while it follows a board, also in the frame that loses it", async () => {
    let model: Model = needsPixels(seen(0, 0.6), 200);
    const d = await detector(() => model);
    await d.detect(frame);
    looks = [];
    await d.detect(frame);
    model = () => null;
    await d.detect(frame);
    expect(looks).toHaveLength(2);
  });

  it.each([
    ["larger", 2 * W, 2 * H],
    ["higher", W, 2 * H],
    ["wider", 2 * W, H],
    ["upright", H, W],
  ])(
    "starts in the middle again when the picture gets %s, and not in the square of before",
    async (_, width, height) => {
      const d = await detector(() => needsPixels(seen(0, 0.6, { x: W / 2 + 60 }), 200));
      for (let i = 0; i < 2; i++) expect((await d.detect(frame)).boardFound).toBe(true);
      looks = [];
      await d.detect({ width, height } as OffscreenCanvas);
      expect(looks[0]).toEqual(centreSquare(width, height));
    },
  );

  it("without tracking, tries both in the same call, so the result depends only on the frame", async () => {
    const points = seen(0, 0.25);
    const d = await detector(() => needsPixels(points, 300), false);
    for (let i = 0; i < 2; i++) {
      looks = [];
      expect((await d.detect(frame)).boardFound).toBe(true);
      expect(looks.slice(0, 3).map(zoomOf)).toEqual([1, 1.5, 2]);
    }
  });
});

describe("a board that is partly outside the middle square", () => {
  /** Large in the picture and 70 pixels to the side, so that the ring sticks out by about 20, or smaller and further. */
  const aside = [
    ["a little", seen(0, 0.95, { x: W / 2 + 70 })],
    ["far to the right", seen(0, 0.6, { x: W - 400 })],
    ["far to the left", seen(0, 0.6, { x: 400 })],
  ] as const;

  it.each(aside)("is found when the camera starts: %s", async (_, points) => {
    const d = await detector(() => needsPixels(points, 200));
    let found = false;
    for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame)).boardFound;
    expect(found).toBe(true);
  });

  it.each(aside)("is found again after somebody was in front of it: %s", async (_, points) => {
    let model: Model = needsPixels(seen(0, 0.6), 200);
    const d = await detector(() => model);
    expect((await d.detect(frame)).boardFound).toBe(true);
    // The phone gets bumped in steps, and it follows the board.
    const middle = (points[2]!.x + points[3]!.x) / 2;
    const fill = (points[1]!.y - points[0]!.y) / H;
    for (let i = 1; i <= 10; i++) {
      model = needsPixels(seen(0, 0.6 + ((fill - 0.6) * i) / 10, { x: W / 2 + ((middle - W / 2) * i) / 10 }), 200);
      expect((await d.detect(frame)).boardFound).toBe(true);
    }
    const last = model;
    model = () => null;
    for (let i = 0; i < 5; i++) expect((await d.detect(frame)).boardFound).toBe(false);
    model = last;
    let found = false;
    for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame)).boardFound;
    expect(found).toBe(true);
  });
});

describe("after it lost a board that it knew", () => {
  const board = seen(0, 0.6, { x: W / 2 + 150 });
  /** Follows that board, and loses it because somebody is in front of it. */
  async function lost() {
    let model: Model = needsPixels(board, 200);
    const d = await detector(() => model);
    await d.detect(frame);
    model = () => null;
    await d.detect(frame);
    looks = [];
    return { d, sees: (next: Model) => void (model = next) };
  }
  const where = nextCrop(board, W, H);
  const isThere = (c: Crop) => Math.abs(c.x - where.x) < 1 && Math.abs(c.size - where.size) < 1;
  const outside = (c: Crop) => c.size > square.size + 1 || (c.size === square.size && c.x !== square.x);

  it("looks where it was in the first picture, and then every other time", async () => {
    const { d } = await lost();
    for (let i = 0; i < 6; i++) await d.detect(frame);
    expect(looks).toHaveLength(12);
    expect(looks.filter((_, i) => i % 2).map(isThere)).toEqual([true, false, true, false, true, false]);
  });

  it.each(["known", "ours"] as const)("never takes another board beside it when that one is %s", async (choice) => {
    const { d, sees } = await lost();
    // Somebody is in front of the one it knew.
    sees(needsPixels(seen(0, 0.6, { x: 400 }), 200));
    for (let i = 0; i < 60; i++) expect((await d.detect(frame, { board: choice })).boardFound).toBe(false);
    expect(looks.some(outside)).toBe(false);
    sees(needsPixels(board, 200));
    let found = false;
    for (let i = 0; i < 2 && !found; i++) found = (await d.detect(frame, { board: choice })).boardFound;
    expect(found).toBe(true);
  });

  it("looks everywhere again when it may take any", async () => {
    const { d, sees } = await lost();
    sees(needsPixels(seen(0, 0.6, { x: 400 }), 200));
    let found = false;
    for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame)).boardFound;
    expect(found).toBe(true);
  });

  it("looks everywhere again for a picture of another size, and after a reset", async () => {
    for (const again of [
      (d: Detector) => d.detect({ width: 1280, height: 720 } as OffscreenCanvas),
      (d: Detector) => (d.resetCrop(), d.detect(frame)),
    ]) {
      const { d } = await lost();
      for (let i = 0; i < 5; i++) await again(d);
      expect(looks.some(isThere)).toBe(false);
    }
  });

  it("goes back to one look per picture once it is found", async () => {
    const { d, sees } = await lost();
    for (let i = 0; i < 3; i++) await d.detect(frame);
    sees(needsPixels(board, 200));
    for (let i = 0; i < 2; i++) await d.detect(frame);
    looks = [];
    for (let i = 0; i < 4; i++) expect((await d.detect(frame)).boardFound).toBe(true);
    expect(looks).toHaveLength(4);
  });
});

describe("another board in the middle, while it follows one outside it", () => {
  let now = 0;
  beforeEach(() => {
    now = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });
  afterEach(() => void vi.restoreAllMocks());
  const [beside, ours] = [seen(0, 0.55, { x: 330 }), seen(0, 0.55, { x: W / 2 })];
  const [seesBeside, seesOurs] = [needsPixels(beside, 200), needsPixels(ours, 200)];
  /** The model sees both, and takes the one that is in the picture it gets, ours first. */
  const both: Model = (crop) => seesOurs(crop) ?? seesBeside(crop);
  const isOurs = (r: { calibration: Point[] }) => Math.abs(r.calibration[0]!.x - ours[0]!.x) < 1;

  /** Somebody was in front of ours when the camera started. */
  async function follows() {
    let model: Model = seesBeside;
    const d = await detector(() => model);
    let found = false;
    for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame, { board: "known" })).boardFound;
    expect(found).toBe(true);
    model = both;
    looks = [];
    return d;
  }

  it.each(["any", "known", "sure"] as const)("takes that one within 2 seconds, and says so: %s", async (choice) => {
    const d = await follows();
    const found = [];
    for (let i = 0; i < 12; i++, now += 200) found.push(await d.detect(frame, { board: choice }));
    expect(found.filter((r) => r.other)).toHaveLength(1);
    expect(found.slice(0, 11).some((r) => r.other)).toBe(true);
    expect(isOurs(found.at(-1)!)).toBe(true);
    // Then it is an ordinary board, with one look per picture.
    looks = [];
    for (let i = 0; i < 20; i++, now += 200) expect((await d.detect(frame, { board: choice })).other).toBeUndefined();
    expect(looks).toHaveLength(20);
  });

  it("stays with the one it follows once a dart has counted, with one look per picture", async () => {
    const d = await follows();
    for (let i = 0; i < 30; i++, now += 200) expect(isOurs(await d.detect(frame, { board: "ours" }))).toBe(false);
    expect(looks).toHaveLength(30);
  });

  it("doesn't take the same board for another one, and looks for it every 2 seconds", async () => {
    // Large, and a little to the side. At first only the whole picture shows it, and later on the middle does too.
    const large = seen(0, 0.85, { x: W / 2 + 60 });
    let model: Model = (crop) => (crop.size > square.size ? { points: large } : null);
    const d = await detector(() => model);
    let found = false;
    for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame)).boardFound;
    model = () => ({ points: large });
    looks = [];
    for (let i = 0; i < 20; i++, now += 200) expect((await d.detect(frame)).other).toBeUndefined();
    expect(looks.filter((c) => c.x === square.x && c.size === square.size)).toHaveLength(2);
    expect(looks.length).toBeLessThanOrEqual(24);
  });

  it("goes on with the one it follows when the middle shows none", async () => {
    let model: Model = seesBeside;
    const d = await detector(() => model);
    let found = false;
    for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame)).boardFound;
    // It always gives points, but there it is far from sure of them.
    model = (crop) => seesBeside(crop) ?? { points: ours, confidence: 0.05 };
    for (let i = 0; i < 20; i++, now += 200) {
      const r = await d.detect(frame);
      expect(r).toMatchObject({ boardFound: true });
      expect(isOurs(r)).toBe(false);
    }
  });
});

describe.each(["sure", "ours"] as const)(
  "somebody in front of our board, with another one in the middle: %s",
  (choice) => {
    let now = 0;
    beforeEach(() => {
      now = 10_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
    });
    afterEach(() => void vi.restoreAllMocks());
    const [ours, theirs] = [seen(0, 0.5, { x: W / 2 - 400 }), seen(0, 0.5, { x: W / 2 + 240 })];
    const [seesOurs, seesTheirs] = [needsPixels(ours, 150), needsPixels(theirs, 150)];
    const both: Model = (crop) => seesTheirs(crop) ?? seesOurs(crop);

    /** It is sure of ours, or a dart in it has counted. */
    async function follows(ourModel = seesOurs) {
      let model: Model = ourModel;
      const d = await detector(() => model);
      /** Looks at pictures, 5 a second, and says which board it gives: "o", "t", or "." for none; in capitals with `elsewhere`. */
      const look = async (seconds: number, sees: Model) => {
        model = sees;
        let out = "";
        for (let i = 0; i < seconds * 5; i++, now += 200) {
          const r = await d.detect(frame, { board: choice });
          const near = (p: Point[]) => Math.hypot(r.calibration[0]!.x - p[0]!.x, r.calibration[0]!.y - p[0]!.y) < 30;
          const which = !r.boardFound ? "." : near(ours) ? "o" : near(theirs) ? "t" : "?";
          out += r.elsewhere ? which.toUpperCase() : which;
        }
        return out;
      };
      let found = false;
      for (let i = 0; i < 12 && !found; i++) found = (await d.detect(frame)).boardFound;
      expect(await look(1, ourModel)).toBe("ooooo");
      return { d, look };
    }

    it("gives no board at first, and is back at ours in the first or second picture after that person left", async () => {
      for (const seconds of [0.4, 3, 9]) {
        const { look } = await follows();
        expect(await look(seconds, seesTheirs)).toMatch(/^\.+$/);
        expect(await look(1, both)).toMatch(/^\.?o{4,}$/);
      }
    });

    it("gives the other one after 10 seconds, says so, and goes back to ours within 2 seconds", async () => {
      const { look } = await follows();
      expect(await look(20, seesTheirs)).toMatch(/^\.{49,51}T+$/);
      expect(await look(4, both)).toMatch(/^T{0,10}o+$/);
      // One look per picture again. Until a dart has counted, also one in the middle every 2 seconds, and a closer one at
      // the board that it sees there. That one isn't clearly nearer to the middle.
      looks = [];
      expect(await look(10, both)).toBe("o".repeat(50));
      expect(looks).toHaveLength(choice === "ours" ? 50 : 60);
    });

    it("looks where ours was every 2 seconds only", async () => {
      const { look } = await follows();
      await look(12, seesTheirs);
      looks = [];
      await look(10, seesTheirs);
      expect(looks).toHaveLength(50 + 5);
    });

    it("stays there when a person says that it is ours: somebody moved the phone", async () => {
      const { d, look } = await follows();
      await look(12, seesTheirs);
      d.takeThisBoard();
      expect(await look(4, both)).toBe("t".repeat(20));
      // From now on this is the place that counts.
      expect(await look(3, seesOurs)).toMatch(/^\.+$/);
      expect(await look(1, both)).toMatch(/^\.?t{4,}$/);
    });

    it("follows a board that is bumped less than half a board, as always", async () => {
      const { look } = await follows();
      const bumped = needsPixels(seen(0, 0.5, { x: W / 2 - 400 + 180 }), 150);
      expect(await look(2, bumped)).not.toMatch(/[A-Z]/);
      expect(await look(1, bumped)).toBe("?????");
    });

    it("begins again with any board after a reset", async () => {
      const { d, look } = await follows();
      await look(12, seesTheirs);
      d.resetCrop();
      expect(await look(1, seesTheirs)).toBe("ttttt");
    });
  },
);

describe("another board while somebody was in front of ours, before a dart has counted", () => {
  let now = 0;
  beforeEach(() => {
    now = 100_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });
  afterEach(() => void vi.restoreAllMocks());
  const at = (x: number) => seen(0, 0.3, { x: W / 2 + x });
  const none: Model = () => null;

  /** Boards at these places. Gives which one it follows, 5 pictures a second: its place in the list, or "." for none. */
  async function setup(...places: number[]) {
    const boards = places.map(at);
    let model: Model = none;
    const d = await detector(() => model);
    const told = { other: 0, elsewhere: 0 };
    const look = async (seconds: number, board: BoardChoice, ...inView: number[]) => {
      model = (crop) => inView.map((i) => needsPixels(boards[i]!, 100)(crop)).find((found) => found) ?? null;
      let out = "";
      for (let i = 0; i < seconds * 5; i++, now += 200) {
        const r = await d.detect(frame, { board });
        const near = (p: Point[]) => Math.abs(r.calibration[0]!.x - p[0]!.x) < 30;
        out += r.boardFound ? String(boards.findIndex(near)) : ".";
        if (r.other) told.other++;
        if (r.elsewhere) told.elsewhere++;
      }
      return out;
    };
    return { d, look, told };
  }

  it.each([
    ["between two games", "any"],
    ["until the game knows it", "known"],
    ["until a dart has counted", "sure"],
  ] as const)("goes back to ours within 2 seconds after that person left: %s", async (_, choice) => {
    // Ours in the middle, or as far from it as the other one.
    for (const [ours, theirs] of [
      [0, 615],
      [-500, 463],
    ] as const) {
      const { look, told } = await setup(ours, theirs);
      expect(await look(12, "any", 0)).toMatch(/0{40}$/);
      expect(await look(15, "any", 1)).toMatch(/^\.+1{40,}$/);
      expect(await look(3, choice, 1)).toBe("1".repeat(15));
      expect(told).toEqual({ other: 0, elsewhere: 0 });
      expect(await look(4, choice, 1, 0)).toMatch(/^1{0,10}0+$/);
      expect(told).toEqual({ other: 1, elsewhere: 0 });
      // And stays there, with one look per picture.
      await look(2, choice, 1, 0);
      looks = [];
      expect(await look(10, choice, 1, 0)).toBe("0".repeat(50));
      expect(looks).toHaveLength(50);
    }
  });

  it("also when both were out of view for a while, or when it saw half a board somewhere else for a moment", async () => {
    const { look } = await setup(-500, 463, 0);
    await look(12, "any", 0);
    expect(await look(1, "any", 2)).toMatch(/2/);
    await look(1, "any");
    expect(await look(6, "any", 1)).toMatch(/1{10}$/);
    await look(3, "known", 1);
    await look(3, "known");
    expect(await look(3, "known", 0)).toMatch(/^\.{0,8}0+$/);
  });

  it("asks during a game when it lost the one that it followed, and there is one where it was before that", async () => {
    // Which of the two is ours, and who is in front of what, can be either way round.
    const { look, told } = await setup(-500, 463);
    await look(12, "any", 0);
    await look(6, "any", 1);
    await look(1, "sure", 1);
    expect(await look(9, "sure", 0)).toBe(".".repeat(45));
    expect(told).toEqual({ other: 0, elsewhere: 0 });
    expect(await look(3, "sure", 0)).toMatch(/^\.{0,8}0+$/);
    expect(told.elsewhere).toBeGreaterThan(0);
    // The one that it lost is back.
    expect(await look(3, "sure", 1)).toMatch(/^\.{0,3}1+$/);
  });

  it("has nothing left to look for after it went back, also when the board shifts then", async () => {
    const { look } = await setup(-500, 463, -460, -420, -380, -340, -300);
    await look(12, "any", 0);
    await look(6, "any", 1);
    expect(await look(4, "any", 0)).toMatch(/0{10}$/);
    for (const place of [2, 3, 4, 5, 6]) expect(await look(1, "any", place)).not.toContain(".");
    looks = [];
    expect(await look(10, "any", 6)).not.toContain(".");
    expect(looks).toHaveLength(50);
  });

  it("goes back to where it was last, when people aimed the phone before somebody was in front of it", async () => {
    const { look } = await setup(-500, 560, 300);
    await look(12, "any", 0);
    // The phone was moved, and stood there for a while.
    expect(await look(14, "any", 2)).toMatch(/2{50}$/);
    expect(await look(6, "any", 1)).toMatch(/1{10}$/);
    expect(await look(4, "sure", 1, 2)).toMatch(/^1{0,10}2+$/);
  });

  it("no longer goes back once a dart has counted", async () => {
    const { look } = await setup(-500, 463);
    await look(12, "any", 0);
    await look(6, "any", 1);
    await look(1, "ours", 1);
    looks = [];
    expect(await look(10, "ours", 0, 1)).toBe("1".repeat(50));
    expect(looks).toHaveLength(50);
    expect(await look(5, "sure", 0, 1)).toBe("1".repeat(25));
  });

  it("follows people who aim the phone, and never asks or begins again without a second board", async () => {
    const { look, told } = await setup(-500, 463, -200, 0);
    await look(12, "any", 0);
    for (const place of [1, 2, 1, 0, 2, 1])
      expect(await look(4, "any", place)).toMatch(new RegExp(`^\\.*${place}{8,}$`));
    looks = [];
    await look(10, "any", 1);
    expect(looks.length).toBeLessThanOrEqual(55 + 5);
    // In the middle there is nothing left to look for.
    await look(4, "any", 3);
    looks = [];
    expect(await look(10, "any", 3)).toBe("3".repeat(50));
    expect(looks).toHaveLength(50);
    expect(told.elsewhere).toBe(0);
  });

  it("stays with the board in the middle when people aimed at that one and another one is still in view", async () => {
    const { look, told } = await setup(615, 0);
    await look(12, "any", 0);
    await look(1, "any");
    expect(await look(1, "any", 1)).toMatch(/1$/);
    expect(await look(10, "any", 0, 1)).toBe("1".repeat(50));
    expect(told).toEqual({ other: 0, elsewhere: 0 });
  });

  it("never goes to a board that people aimed away from, with somebody in front of ours", async () => {
    const { look } = await setup(615, 0);
    await look(12, "any", 0);
    await look(1, "any");
    expect(await look(4, "any", 0, 1)).toMatch(/1{15}$/);
    await look(1, "sure", 0, 1);
    expect(await look(30, "sure", 0)).toBe(".".repeat(150));
    expect(await look(1, "sure", 0, 1)).toMatch(/1$/);
  });

  describe("in the next game", () => {
    /** They played on the first one. */
    async function played(...places: number[]) {
      const s = await setup(...places);
      await s.look(12, "any", 0);
      await s.look(1, "sure", 0);
      await s.look(2, "ours", 0);
      return s;
    }

    it("asks when it follows another board, 10 seconds after it last saw ours, and goes back to that one", async () => {
      const { look, told } = await played(-500, 463);
      await look(6, "any", 1);
      expect(told.elsewhere).toBe(0);
      expect(await look(8, "sure", 1)).toMatch(/^\.{15,21}1+$/);
      expect(told).toMatchObject({ other: 0 });
      expect(told.elsewhere).toBeGreaterThan(15);
      expect(await look(3, "sure", 0, 1)).toMatch(/^1{0,10}0+$/);
      told.elsewhere = 0;
      expect(await look(6, "sure", 0, 1)).toBe("0".repeat(30));
      expect(told.elsewhere).toBe(0);
    });

    it("asks at once when it hasn't seen ours for longer, until a person says that this is ours", async () => {
      const { d, look, told } = await played(-500, 463);
      await look(14, "any", 1);
      expect(await look(2, "sure", 1)).toBe("1".repeat(10));
      expect(told.elsewhere).toBe(10);
      d.takeThisBoard();
      told.elsewhere = 0;
      await look(2, "ours", 1);
      await look(3, "any", 1);
      expect(await look(3, "sure", 1)).toBe("1".repeat(15));
      expect(told.elsewhere).toBe(0);
    });

    it("goes back to ours without a question when it is in view as the game begins", async () => {
      const { look, told } = await played(-500, 100);
      // Every 2 seconds it looks in the middle, when it found ours outside it.
      expect(await look(14, "any", 0, 1)).toMatch(/1$/);
      expect(await look(10, "sure", 0, 1)).toBe("0".repeat(50));
      expect(told.elsewhere).toBe(0);
    });

    it("asks nothing when the phone moved and the board stayed in view, or was gone for a moment", async () => {
      const { look, told } = await played(-500, -460, -420, -380, -340, -300, -260);
      for (const place of [1, 2, 3, 4, 5]) await look(1, "any", place);
      await look(2, "any");
      await look(3, "any", 6);
      expect(await look(3, "sure", 6)).not.toContain(".");
      expect(told).toEqual({ other: 0, elsewhere: 0 });
    });

    it("forgets the boards that it followed between the games", async () => {
      const { look, told } = await played(-500, 463, 250);
      await look(14, "any", 1);
      await look(14, "any", 2);
      expect(await look(4, "sure", 2, 0)).toMatch(/0$/);
      told.elsewhere = 0;
      expect(await look(6, "sure", 0, 1)).toBe("0".repeat(30));
      expect(told).toEqual({ other: 0, elsewhere: 0 });
    });

    it("asks nothing after the camera started again", async () => {
      const { d, look, told } = await played(-500, 463);
      d.resetCrop();
      await look(4, "any", 1);
      expect(await look(12, "sure", 1)).toBe("1".repeat(60));
      expect(told).toEqual({ other: 0, elsewhere: 0 });
    });
  });

  it("knows nothing of the one before after an answer, after a reset, or in a picture of another size", async () => {
    /** It followed the first one, and now the second. */
    async function changed() {
      const s = await setup(-500, 560, 300);
      await s.look(12, "any", 0);
      expect(await s.look(6, "any", 1)).toMatch(/1{10}$/);
      return s;
    }
    const answered = await changed();
    expect(await answered.look(12, "sure", 2)).toMatch(/2$/);
    expect(answered.told.elsewhere).toBeGreaterThan(0);
    answered.d.takeThisBoard();
    expect(await answered.look(6, "sure", 0, 2)).toBe("2".repeat(30));

    const reset = await changed();
    reset.d.resetCrop();
    await reset.look(3, "any", 1);
    expect(await reset.look(6, "sure", 0, 1)).toBe("1".repeat(30));

    const turned = await changed();
    await turned.look(1, "any");
    looks = [];
    for (let i = 0; i < 12; i++) await turned.d.detect({ width: 1280, height: 720 } as OffscreenCanvas);
    const old = nextCrop(at(-500), W, H);
    expect(looks.filter((c) => Math.abs(c.x - old.x) < 1 && Math.abs(c.size - old.size) < 1)).toEqual([]);
  });

  it("asks once at most when people start the game first and then put the phone in its place", async () => {
    const { d, look, told } = await setup(-500, 200);
    await look(12, "any", 0);
    await look(1, "sure", 0);
    expect(await look(12, "sure", 1)).toMatch(/^\.{45,51}1+$/);
    expect(told.elsewhere).toBeGreaterThan(0);
    d.takeThisBoard();
    told.elsewhere = 0;
    expect(await look(20, "sure", 1)).toBe("1".repeat(100));
    expect(told).toEqual({ other: 0, elsewhere: 0 });
  });
});

describe("a first find that a closer look doesn't confirm", () => {
  // Plausible points, but only from the centred square: nothing there in the fitted square.
  const mistake = seen(20, 0.3, { x: 800 });
  const real = seen(0, 0.32);
  const mistaken: Model = (c) => (zoomOf(c) === 1 ? { points: mistake, confidence: 0.4 } : needsPixels(real, 300)(c));

  it("is no board, and doesn't stop the extra looks from finding the real one", async () => {
    const d = await detector(() => mistaken);
    for (let i = 0; i < 4; i++) {
      const r = await d.detect(frame);
      expect(r.boardFound).toBe(true);
      r.calibration.forEach((p, k) => expect(Math.hypot(p.x - real[k]!.x, p.y - real[k]!.y)).toBeLessThan(0.1));
    }
  });

  it("never comes back every other frame when there is no board at all", async () => {
    const d = await detector(() => (c) => (zoomOf(c) === 1 ? { points: mistake } : null));
    for (let i = 0; i < 6; i++) expect(await d.detect(frame)).toMatchObject({ boardFound: false, darts: [] });
  });

  it("is dropped at once when the phone moves while it follows a board", async () => {
    let model: Model = () => ({ points: real });
    const d = await detector(() => model);
    await d.detect(frame);
    const moved = seen(0, 0.6, { x: 1100 });
    model = needsPixels(moved, 200);
    await d.detect(frame);
    const r = await d.detect(frame);
    expect(r.boardFound).toBe(true);
    expect(boardView(r.calibration, W, H)!.fill).toBeCloseTo(0.6, 1);
  });
});

describe("the crop around a found board", () => {
  it("keeps all of the double ring inside from 60 degrees to the side", () => {
    for (const deg of [-60, -45, 0, 45, 60]) {
      const points = seen(deg, 0.5);
      const h = homography(CALIBRATION_MM, points)!;
      const c = nextCrop(points, W, H);
      for (let a = 0; a < 360; a += 5) {
        const r = (a * Math.PI) / 180;
        const p = applyHomography(h, { x: 170 * Math.cos(r), y: 170 * Math.sin(r) });
        // Room for the numbers around it too, as in the training crops.
        for (const v of [p.x - c.x, p.y - c.y, c.x + c.size - p.x, c.y + c.size - p.y]) {
          expect(v / c.size).toBeGreaterThan(0.08);
        }
      }
    }
  });
});

describe("points that can't be a board", () => {
  const good = seen(20, 0.6);
  const [top, bottom, left, right] = good as [Point, Point, Point, Point];

  it.each([
    ["mirrored", [top, bottom, right, left]],
    ["with the right point at the left", [top, bottom, left, { x: left.x + 2, y: left.y + 5 }]],
    ["with the top point at the bottom", [{ x: bottom.x + 5, y: bottom.y - 2 }, bottom, left, right]],
    ["seen from 75 degrees", seen(75, 0.6)],
  ])("%s: no board, no darts, and the next frame starts over", async (_, points) => {
    let model: Model = () => ({ points });
    const d = await detector(() => model);
    const r = await d.detect(frame);
    expect(r).toMatchObject({ boardFound: false, darts: [] });
    looks = [];
    model = () => ({ points: good });
    expect((await d.detect(frame)).boardFound).toBe(true);
    expect(looks[0]).toEqual(square);
  });

  it("accepts a board from up to 65 degrees on either side, and turned a little", () => {
    for (const deg of [-65, -45, 0, 45, 65])
      for (const roll of [-15, 0, 15]) expect(isBoard(seen(deg, 0.5, { roll }))).toBe(true);
  });
});

describe("boardView", () => {
  it("gives the flatness of the oval and how much of the picture the double ring fills", () => {
    for (const [deg, oval] of [
      [0, 1],
      [25, 0.906],
      [30, 0.866],
      [45, 0.707],
      [-45, 0.707],
      [60, 0.5],
    ] as const) {
      const v = boardView(seen(deg, 0.47), W, H)!;
      expect(v.oval).toBeCloseTo(oval, 2);
      expect(v.fill).toBeGreaterThan(0.46);
      expect(v.fill).toBeLessThan(0.49);
    }
  });

  it("measures against the short side, whichever way the phone is held", () => {
    const upright = seen(0, 0.5).map((p) => ({ x: p.x - 420, y: p.y + 420 }));
    expect(boardView(upright, H, W)!.fill).toBeCloseTo(0.5, 2);
  });
});

describe("between two looks at a frame", () => {
  const small = seen(0, 0.32);
  const nowhere: Model = () => null;
  /** What happened, in order: looks, and a tap that comes in during each of them. */
  const order = (model: Model) => {
    const happened: string[] = [];
    const log = () => (crop: Crop) => {
      happened.push("look");
      setTimeout(() => happened.push("tap"));
      return model(crop);
    };
    return { happened, log };
  };

  it("says where the time of all its looks went", async () => {
    const d = await detector(
      () => needsPixels(small, 200),
      true,
      () => new Promise((done) => setTimeout(done, 20)),
    );
    for (const looks of [2, 1]) {
      const { times, inferenceMs, totalMs } = await d.detect(frame);
      const { copy, picture, network, points } = times!;
      expect(network).toBeCloseTo(inferenceMs);
      // A timer can be a little early.
      expect(network).toBeGreaterThan(18 * looks);
      expect(Math.min(copy, picture, points)).toBeGreaterThanOrEqual(0);
      expect(picture + network + points).toBeLessThanOrEqual(totalMs);
    }
  });

  it("lets the page handle a tap before the extra look", async () => {
    const { happened, log } = order(nowhere);
    const d = await detector(log);
    await d.detect(frame);
    expect(happened).toEqual(["look", "tap", "look"]);
  });

  it("lets the page handle a tap before the closer look", async () => {
    const { happened, log } = order(needsPixels(small, 200));
    const d = await detector(log);
    expect((await d.detect(frame)).boardFound).toBe(true);
    expect(happened).toEqual(["look", "tap", "look"]);
  });

  it("doesn't wait while it follows a board", async () => {
    const d = await detector(() => needsPixels(small, 200));
    await d.detect(frame);
    let tapped = false;
    setTimeout(() => (tapped = true));
    await d.detect(frame);
    expect(tapped).toBe(false);
  });

  /** A video that shows its next picture during every look. */
  class Video {
    picture = 1;
    videoWidth = W;
    videoHeight = H;
  }
  const playing = async (model: Model) => {
    vi.stubGlobal("HTMLVideoElement", Video);
    const video = new Video();
    const d = await detector(() => (crop) => {
      video.picture++;
      return model(crop);
    });
    return { d, video: video as unknown as HTMLVideoElement, live: video };
  };

  it.each([
    ["the extra look", nowhere],
    ["the closer look", needsPixels(small, 200)],
  ])("keeps the same picture of a video for %s", async (_, model) => {
    const { d, video } = await playing(model);
    await d.detect(video);
    expect(pictures).toEqual([1, 1]);
    pictures = [];
    await d.detect(video);
    // And a new one for the next frame.
    expect(new Set(pictures)).toEqual(new Set([3]));
  });

  it("copies no more of a large video than it's asked to, and says where everything is in that copy", async () => {
    vi.stubGlobal("HTMLVideoElement", Video);
    const copyOf = async (width: number, height: number) => {
      const video = Object.assign(new Video(), { videoWidth: width, videoHeight: height });
      const d = await detector(() => nowhere, true, undefined, 1440);
      const r = await d.detect(video as unknown as HTMLVideoElement);
      expect(d.lookedAt).toMatchObject(r.frame);
      return r.frame;
    };
    expect(await copyOf(2160, 3840)).toEqual({ width: 1440, height: 2560 });
    expect(await copyOf(3840, 2160)).toEqual({ width: 2560, height: 1440 });
    // Never larger than the video.
    expect(await copyOf(1080, 1920)).toEqual({ width: 1080, height: 1920 });
  });

  it("gives the size of the frame it looked at, also when the video has another one by then", async () => {
    const { d, video, live } = await playing((crop) => {
      [live.videoWidth, live.videoHeight] = [H, W];
      return needsPixels(small, 200)(crop);
    });
    expect((await d.detect(video)).frame).toEqual({ width: W, height: H });
  });

  it("runs one look at a time, also when a new frame is asked for before the last one is done", async () => {
    let running = 0;
    let most = 0;
    const d = await detector(
      () => nowhere,
      true,
      async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        running--;
      },
    );
    await Promise.all([d.detect(frame), d.detect(frame), d.detect(frame)]);
    expect(looks).toHaveLength(6);
    expect(most).toBe(1);
  });

  it.each([
    ["during a look", 1],
    ["in the pause after it", 0],
  ])("gives no result after a stop %s, and the next start works", async (_, looksLeft) => {
    let stopped = false;
    const d = await detector(() => (crop) => {
      if (looksLeft) stopped = true;
      else setTimeout(() => (stopped = true));
      return nowhere(crop);
    });
    await expect(d.detect(frame, { stopped: () => stopped })).rejects.toThrow("stopped");
    expect(looks).toHaveLength(1);
    await expect(d.detect(frame, { stopped: () => false })).resolves.toMatchObject({ boardFound: false });
  });

  it("still follows the board after a restart in another ONNX Runtime", async () => {
    const d = await detector(() => needsPixels(small, 200));
    await d.detect(frame);
    looks = [];
    await d.detect(frame);
    const [followed] = looks;
    await d.restart(another());
    looks = [];
    await expect(d.detect(frame)).resolves.toMatchObject({ boardFound: true });
    expect([looks.length, cropsClose(looks[0]!, followed!)]).toEqual([1, true]);
  });

  it("says when it was the model that failed", async () => {
    const d = await detector(
      () => nowhere,
      true,
      () => Promise.reject(new Error("memory access out of bounds")),
    );
    const failed = await d.detect(frame).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ModelFailed);
    expect((failed as Error).message).toBe("memory access out of bounds");
    await expect(d.detect(frame, { stopped: () => true })).rejects.not.toBeInstanceOf(ModelFailed);
  });

  it("gives no result when it is stopped during the only look at a board it follows", async () => {
    let stopped = false;
    let during = () => {};
    const d = await detector(() => (crop) => {
      during();
      return needsPixels(small, 200)(crop);
    });
    await d.detect(frame);
    during = () => (stopped = true);
    looks = [];
    await expect(d.detect(frame, { stopped: () => stopped })).rejects.toThrow("stopped");
    expect(looks).toHaveLength(1);
  });
  it("doesn't look at all when it was stopped while it waited for its turn", async () => {
    let stopped = false;
    const d = await detector(() => nowhere);
    const first = d.detect(frame);
    const second = d.detect(frame, { stopped: () => stopped });
    stopped = true;
    await first;
    await expect(second).rejects.toThrow("stopped");
    expect(looks).toHaveLength(2);
  });
});

describe("a look that never ends", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** The first look hangs until `end` is called; the others are done at once. */
  const hanging = async () => {
    let end!: () => void;
    const first = new Promise<void>((resolve) => (end = resolve));
    let nth = 0;
    const d = await detector(
      () => () => null,
      true,
      () => (nth++ === 0 ? first : Promise.resolve()),
    );
    return { d, end };
  };
  /** What became of a promise so far. */
  const follow = (p: Promise<unknown>) => {
    const f = { state: "waiting" };
    p.then(
      () => (f.state = "result"),
      (e: Error) => (f.state = e.message),
    );
    return f;
  };

  it("is waited for after a stop too: two at once damage the memory of ONNX Runtime", async () => {
    const { d, end } = await hanging();
    let stopped = false;
    const old = follow(d.detect(frame, { stopped: () => stopped }));
    await vi.advanceTimersByTimeAsync(10_000);
    stopped = true;
    const next = follow(d.detect(frame));
    await vi.advanceTimersByTimeAsync(60_000);
    expect([next.state, looks.length]).toEqual(["waiting", 1]);
    end();
    await vi.advanceTimersByTimeAsync(10);
    expect([old.state, next.state]).toEqual(["stopped", "result"]);
  });

  it("isn't waited for any more after a restart in another ONNX Runtime, and nothing comes from it", async () => {
    const { d, end } = await hanging();
    const old = follow(d.detect(frame));
    const inLine = follow(d.detect(frame));
    await vi.advanceTimersByTimeAsync(10_000);
    await d.restart(another());
    const next = follow(d.detect(frame));
    await vi.advanceTimersByTimeAsync(10);
    expect([old.state, inLine.state, next.state]).toEqual(["waiting", "waiting", "result"]);
    end();
    await vi.advanceTimersByTimeAsync(10);
    expect([old.state, inLine.state]).toEqual(["stopped", "stopped"]);
  });

  it("is waited for as long as it takes when nobody stopped it", async () => {
    const { d, end } = await hanging();
    const slow = follow(d.detect(frame));
    const stoppedInLine = follow(d.detect(frame, { stopped: () => true }));
    const next = follow(d.detect(frame));
    await vi.advanceTimersByTimeAsync(30_000);
    expect([slow.state, stoppedInLine.state, next.state]).toEqual(["waiting", "waiting", "waiting"]);
    expect(looks).toHaveLength(1);
    end();
    await vi.advanceTimersByTimeAsync(10);
    expect([slow.state, stoppedInLine.state, next.state]).toEqual(["result", "stopped", "result"]);
  });
});

describe("the picture of the camera", () => {
  class Video {
    picture = 7;
    videoWidth = W;
    videoHeight = H;
  }
  const video = () => {
    vi.stubGlobal("HTMLVideoElement", Video);
    return new Video() as unknown as HTMLVideoElement;
  };
  const left = () => canvases.filter((c) => c.width > 0 && c.picture !== undefined);

  it("is gone after a pass that was stopped", async () => {
    let stopped = false;
    const d = await detector(() => () => {
      stopped = true;
      return null;
    });
    await expect(d.detect(video(), { stopped: () => stopped })).rejects.toThrow("stopped");
    expect(left()).toEqual([]);
  });

  it("is gone when it is released between two passes, and the next pass works", async () => {
    const d = await detector(() => () => null);
    const v = video();
    await d.detect(v);
    expect(left().length).toBeGreaterThan(0);
    d.release();
    expect(left()).toEqual([]);
    pictures = [];
    await d.detect(v);
    expect(pictures).toEqual([7, 7]);
  });

  it("of the next start is a new one, and stays, when a pass from before the stop ends late", async () => {
    vi.useFakeTimers();
    let end!: () => void;
    const first = new Promise<void>((resolve) => (end = resolve));
    let nth = 0;
    const d = await detector(
      () => () => null,
      true,
      () => (nth++ === 0 ? first : Promise.resolve()),
    );
    const v = video();
    const old = expect(d.detect(v, { stopped: () => nth > 0 })).rejects.toThrow("stopped");
    await vi.advanceTimersByTimeAsync(10);
    const next = d.detect(v);
    await vi.advanceTimersByTimeAsync(5000);
    (v as unknown as Video).picture = 8;
    end();
    await vi.advanceTimersByTimeAsync(10);
    await old;
    await next;
    expect(pictures).toEqual([7, 8, 8]);
    vi.useRealTimers();
  });
});

describe("Tips that don't count", () => {
  const g = 160;
  const plane = g * g;
  /** The board in the middle, with tips at these places of the output, by confidence. */
  function outputs(tips: [number, number, number][]) {
    const peaks = new Float32Array(5 * plane);
    const [c, r] = [80, 60];
    [-9, 171, 261, 81].forEach((deg, i) => {
      const a = (deg * Math.PI) / 180;
      peaks[i * plane + Math.round(c - r * Math.cos(a)) * g + Math.round(c + r * Math.sin(a))] = 0.9;
    });
    for (const [x, y, confidence] of tips) peaks[4 * plane + y * g + x] = confidence;
    return decodeOutputs(peaks, new Float32Array(2 * plane), g, 1, { x: 0, y: 0, size: 640 }, 0.3, 0.2, 3);
  }
  const at = (list: { confidence: number }[]) => list.map((d) => Number(d.confidence.toFixed(2)));

  it("are kept apart: too weak, or more than fit in a visit", () => {
    const r = outputs([
      [60, 60, 0.25],
      [70, 60, 0.9],
      [80, 60, 0.5],
      [90, 60, 0.4],
      [100, 60, 0.35],
      [60, 90, 0.05],
    ]);
    expect(at(r.darts)).toEqual([0.9, 0.5, 0.4]);
    expect(at(r.others)).toEqual([0.35, 0.25]);
  });

  it("are at most five, the most confident first", () => {
    const r = outputs(Array.from({ length: 9 }, (_, i) => [40 + 8 * i, 90, 0.11 + 0.01 * i]));
    expect(r.darts).toEqual([]);
    expect(at(r.others)).toEqual([0.19, 0.18, 0.17, 0.16, 0.15]);
  });
});

describe("whether a second model takes the same number for the 20", () => {
  /** How far each copy was turned, in degrees. */
  let turns: number[] = [];
  /** Which model looked at which picture, and where two places beside the bull were in what it saw. */
  let runs: { by: "first" | "second"; picture: number | undefined; saw: Point[] }[] = [];

  /** It knows where each point of the camera's picture is on it, also when that came by way of another canvas. */
  class Canvas {
    picture: number | undefined;
    turned = 0;
    at = (p: Point): Point => p;
    constructor(
      public width: number,
      public height: number,
    ) {
      canvases.push(this);
    }
    getContext = () => {
      let turn = 0;
      return {
        fillRect: () => {},
        clearRect: () => {},
        save: () => {},
        restore: () => (turn = 0),
        translate: () => {},
        rotate: (a: number) => (turn = a),
        drawImage: (from: Canvas, ...to: number[]) => {
          const before = from.at ?? ((p: Point) => p);
          const [sx, sy, sw, sh, x, y, w, h] = (to.length === 8 ? to : [0, 0, from.width, from.height, ...to]) as [
            ...[number, number, number, number],
            ...[number, number, number, number],
          ];
          const [a, middle] = [turn, turn === 0 ? 0 : this.width / 2];
          this.at = (p) => {
            const q = before(p);
            const [u, v] = [((q.x - sx) * w) / sw + x, ((q.y - sy) * h) / sh + y];
            return { x: middle + u * Math.cos(a) - v * Math.sin(a), y: middle + u * Math.sin(a) + v * Math.cos(a) };
          };
          this.picture = from.picture;
          this.turned = (a * 180) / Math.PI;
          draws(this);
        },
        getImageData: () => ({ data: new Uint8ClampedArray(4 * INPUT * INPUT) }),
      };
    };
  }
  let drawnOn: Canvas;
  const draws = (on: Canvas) => (drawnOn = on);

  /**
   * Two models that hold on to the real 20 for as long as that is at most `keeps` degrees from the top, the second one much
   * longer. Further on they take wires with the same colours that are nearer to the top, and they don't change them exactly
   * halfway, as the real ones.
   */
  async function looking(roll: number, keeps: number) {
    let holds = keeps;
    vi.stubGlobal("OffscreenCanvas", Canvas);
    const g = INPUT / 4;
    const run = () => {
      const { turned: turn, picture } = drawnOn;
      if (turn !== 0) turns.push(turn);
      const saw = [100, 300].map((x) => drawnOn.at({ x: W / 2 + x, y: H / 2 }));
      runs.push({ by: holds === keeps ? "first" : "second", picture, saw });
      const hangs = roll + turn;
      const from = Math.abs(hangs) <= holds ? 0 : -36 * Math.ceil((hangs - 15) / 36);
      const points = seen(0, 0.6, { roll: roll + from }).map(drawnOn.at);
      const [peaks, offsets] = [new Float32Array(5 * g * g), new Float32Array(2 * g * g)];
      points.forEach((p, c) => {
        const [i, j] = [Math.floor(p.x / 4), Math.floor(p.y / 4)];
        if (i < 0 || j < 0 || i >= g || j >= g) return;
        peaks[c * g * g + j * g + i] = 0.9;
        offsets[j * g + i] = p.x / 4 - i;
        offsets[g * g + j * g + i] = p.y / 4 - j;
      });
      const tensor = (data: Float32Array) => ({ getData: () => Promise.resolve(data) });
      return Promise.resolve({ peaks: tensor(peaks), offsets: tensor(offsets) });
    };
    const ort = { Tensor: class {}, InferenceSession: { create: () => Promise.resolve({ run }) } };
    const d = await Detector.create({
      ...{ model: new Uint8Array(1), ort: ort as never, executionProviders: ["wasm"], warmup: false, trackBoard: true },
    });
    const r = await d.detect(frame);
    const second = async () => {
      holds = 80;
      const { peaks, offsets } = await run();
      holds = keeps;
      return { peaks: await peaks.getData(), offsets: await offsets.getData() };
    };
    return { d, r, second, check: await d.checkTwenty(r, second, { frame }) };
  }
  beforeEach(() => ([turns, runs] = [[], []]));

  it("is a question for this computer only, also after a picture that another one looked at", async () => {
    const { d, second } = await looking(0, 15);
    let asked = 0;
    const r = await d.detect(frame, { there: () => (asked++, Promise.resolve(null)) });
    expect(asked).toBe(1);
    await d.checkTwenty(r, second, { frame });
    expect(asked).toBe(1);
  });

  it.each([3, 8, -8])("turns the picture so that the 20 is where it should be: board at %i degrees", async (roll) => {
    const { check } = await looking(roll, 25);
    // More precise than its points are, because of the cells they are in.
    const at = [-35, 0, 35, 145, 180, 215].map((to) => expect.closeTo(to - roll, 0) as number);
    expect(turns).toEqual(at);
    expect(check.agrees).toBe(true);
    for (const slant of [check.slant, ...check.turned.slice(0, 3)]) expect(slant).toBeCloseTo(roll, 0);
    expect(check.sure).toEqual(Array(6).fill(expect.closeTo(0.9, 5)));
  });

  it.each([
    ["turned by 30 degrees, so that it takes other wires", 30, "another"],
    ["upside down", 178, "another"],
    // There are no wires near enough to the top.
    ["on its side", 90, "slanted"],
    ["on its other side", -90, "slanted"],
  ])("doesn't agree when the board is %s", async (_, roll, why) => {
    const { check } = await looking(roll, 15);
    expect([check.agrees, check.why]).toEqual([false, why]);
  });

  it("doesn't look again at a board that hangs more than 12 degrees slanted", async () => {
    const { check } = await looking(13, 25);
    expect([check.agrees, check.turned, turns]).toEqual([false, [], []]);
    expect((await looking(11, 25)).check.agrees).toBe(true);
  });

  it("can only say something about such a board without a second model", async () => {
    const { d, r } = await looking(13, 25);
    expect((await d.checkTwenty(r, null, { frame })).why).toBe("slanted");
    const straight = await looking(4, 25);
    await expect(straight.d.checkTwenty(straight.r, null, { frame })).rejects.toThrow("no second model");
  });

  it("takes the points when all four are sure enough, also when they can't be a real board", async () => {
    const { d, r } = await looking(4, 25);
    const g = INPUT / 4;
    const at = (sure: number) => () => {
      const peaks = new Float32Array(5 * g * g);
      // Mirrored: the left and the right have changed places.
      [80 * g + 80, 120 * g + 80, 100 * g + 120, 100 * g + 40].forEach(
        (i, c) => (peaks[c * g * g + i] = c ? 0.8 : sure),
      );
      return Promise.resolve({ peaks, offsets: new Float32Array(2 * g * g) });
    };
    expect((await d.checkTwenty(r, at(0.2), { frame })).sure).toEqual([expect.closeTo(0.65, 5)]);
    expect((await d.checkTwenty(r, at(0.19), { frame })).sure).toEqual([null]);
  });

  it("does nothing to the picture that the result is about, or to the next look", async () => {
    const { d, r, second } = await looking(4, 25);
    const next = await d.detect(frame);
    next.calibration.forEach((p, i) =>
      expect(Math.hypot(p.x - r.calibration[i]!.x, p.y - r.calibration[i]!.y)).toBeLessThan(1),
    );
    await expect(d.checkTwenty({ ...r, boardFound: false }, second, { frame })).rejects.toThrow("no board");
  });

  it("adds nothing to the times of the look before it", async () => {
    const { d, r, second } = await looking(4, 25);
    const before = { ...r.times };
    const slow = () => new Promise<void>((done) => setTimeout(done, 5)).then(second);
    for (const beside of [false, true]) expect((await d.checkTwenty(r, slow, { frame, beside })).agrees).toBe(true);
    expect(r.times).toEqual(before);
  });

  it("gives up when the camera stops meanwhile", async () => {
    const { d, r, second } = await looking(4, 25);
    await expect(d.checkTwenty(r, second, { frame, stopped: () => true })).rejects.toThrow("stopped");
  });

  describe("beside the counting", () => {
    /** The most looks of the second model in a row. */
    const inARow = () => Math.max(...runs.map((_, i) => runs.slice(i).findIndex((r) => r.by === "first")));
    /** A picture that changes, as that of a video. */
    const changing = () => Object.assign(new Canvas(W, H), { picture: 1 });
    const asFrame = (c: Canvas) => c as unknown as OffscreenCanvas;

    it.each([
      [4, 25],
      [-8, 25],
      [30, 15],
      [178, 15],
      [90, 15],
    ])("finds the same as one that holds up the counting: board at %i degrees", async (roll, keeps) => {
      const { d, r, second, check } = await looking(roll, keeps);
      const saw = () => runs.splice(0).flatMap((x) => (x.by === "second" ? x.saw : []));
      const usual = saw();
      const beside = await d.checkTwenty(r, second, { frame, beside: true });
      // It gets the same part of the picture, as large as always.
      saw().forEach((p, i) => expect(Math.hypot(p.x - usual[i]!.x, p.y - usual[i]!.y)).toBeLessThan(1));
      const near = (all: (number | null)[]) => all.map((n) => (n === null ? null : (expect.closeTo(n, 0) as number)));
      expect(beside).toEqual({ ...check, turned: near(check.turned), sure: near(check.sure) });
    });

    it("lets the camera look between its own looks", async () => {
      const { d, r, second } = await looking(4, 25);
      const during = async (beside: boolean) => {
        runs = [];
        let isDone = false;
        const check = d.checkTwenty(r, second, { frame, beside }).finally(() => (isDone = true));
        while (!isDone) await d.detect(frame);
        expect((await check).agrees).toBe(true);
        expect(runs.filter((x) => x.by === "second")).toHaveLength(6);
        return inARow();
      };
      expect([await during(true), await during(false)]).toEqual([1, 6]);
    });

    it("does its own looks here, also when another computer does the camera's looks", async () => {
      const { d, r, second } = await looking(4, 25);
      runs = [];
      const asked: Crop[] = [];
      const there = (_: unknown, crop: Crop) => (asked.push(crop), Promise.resolve(null));
      let isDone = false;
      const check = d.checkTwenty(r, second, { frame, beside: true }).finally(() => (isDone = true));
      while (!isDone) await d.detect(frame, { there });
      expect((await check).agrees).toBe(true);
      expect(runs.filter((x) => x.by === "second")).toHaveLength(6);
      // Each look of the camera was asked for once, and nothing else.
      expect(asked).toHaveLength(runs.filter((x) => x.by === "first").length);
    });

    it("goes on with the picture that it began with, which it lets go of at the end", async () => {
      const { d, second } = await looking(4, 25);
      const video = changing();
      const r = await d.detect(asFrame(video));
      const before = canvases.length;
      const check = d.checkTwenty(r, second, { beside: true });
      runs = [];
      video.picture = 2;
      while (runs.filter((x) => x.by === "second").length < 6) await d.detect(asFrame(video));
      await check;
      const by = (who: string) => new Set(runs.filter((x) => x.by === who).map((x) => x.picture));
      expect([by("second"), by("first")]).toEqual([new Set([1]), new Set([2])]);
      expect(canvases.slice(before).map((c) => c.width)).toEqual([0]);
    });

    it("copies no more of a large picture than its looks need", async () => {
      const { d, r, second } = await looking(4, 25);
      const before = canvases.length;
      const check = d.checkTwenty(r, second, { frame, beside: true });
      const [copy] = canvases.slice(before);
      expect(copy!.width).toBeGreaterThan(INPUT);
      expect(copy!.width).toBeLessThanOrEqual(2 * INPUT);
      expect(copy!.height).toBe(copy!.width);
      await check;
    });

    it("gives up when the camera stops, and lets go of its picture then too", async () => {
      const { d, r, second } = await looking(4, 25);
      const before = canvases.length;
      runs = [];
      const stopped = () => runs.length >= 2;
      await expect(d.checkTwenty(r, second, { frame, beside: true, stopped })).rejects.toThrow("stopped");
      expect(runs).toHaveLength(2);
      expect(canvases.slice(before).map((c) => c.width)).toEqual([0]);
      // The next look isn't held up by it.
      expect((await d.detect(frame)).boardFound).toBe(true);
    });

    it("needs a board and a second model, and copies nothing without", async () => {
      const { d, r, second } = await looking(4, 25);
      const before = canvases.length;
      await expect(d.checkTwenty(r, null, { frame, beside: true })).rejects.toThrow("no second model");
      const none = { ...r, boardFound: false };
      await expect(d.checkTwenty(none, second, { frame, beside: true })).rejects.toThrow("no board");
      expect(canvases).toHaveLength(before);
    });
  });
});

describe("another computer that looks", () => {
  const far = { make: 1, send: 2, open: 3, look: 4 };
  const board = seen(0, 0.5);
  /** One on the computer, with the same model. `asked`: the squares that it got. */
  const two = async () => {
    const there = await detector(() => needsPixels(board, 100), false);
    const here = await detector(() => needsPixels(board, 100));
    const asked: Crop[] = [];
    const ask = async (picture: unknown, crop: Crop) => {
      asked.push(crop);
      return { ...(await there.find(picture as OffscreenCanvas, crop)), far };
    };
    return { here, there, ask, asked };
  };

  it("finds the same as this one, which goes on with it", async () => {
    const { here, ask, asked } = await two();
    const own = await detector(() => needsPixels(board, 100));
    for (let i = 0; i < 3; i++) {
      const [a, b] = [await here.detect(frame, { there: ask }), await own.detect(frame)];
      expect(a.far).toEqual(far);
      expect(b.far).toBeUndefined();
      for (const k of ["calibration", "boardFound", "darts", "others", "crop", "frame"] as const)
        expect(a[k], k).toEqual(b[k]);
    }
    // Twice in the first picture, for a square that fits the board. After that it follows the board.
    expect(asked).toHaveLength(4);
    expect(cropsClose(asked.at(-1)!, asked[1]!)).toBe(true);
    // And so does this one by itself after that.
    looks = [];
    await here.detect(frame);
    expect(looks.map((c) => cropsClose(c, asked[1]!))).toEqual([true]);
  });

  it("keeps nothing of a picture after it looked", async () => {
    const { there } = await two();
    const release = vi.spyOn(there, "release");
    await there.find(frame, { x: 0, y: 0, size: W });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("is only asked for the looks of this call, and this one looks itself after no answer", async () => {
    const { here, asked } = await two();
    await here.detect(frame);
    looks = [];
    const no = (_: unknown, crop: Crop) => (asked.push(crop), Promise.resolve(null));
    const r = await here.detect(frame, { there: no });
    expect(r.boardFound).toBe(true);
    expect(r.far).toBeUndefined();
    // At the same square.
    expect(looks).toEqual(asked);
    expect(looks).toHaveLength(1);
    await here.detect(frame);
    expect(asked).toHaveLength(1);
  });

  it("gives nothing after a stop, and its failure is this look's failure only", async () => {
    const { here, ask } = await two();
    let isOver = false;
    const stopped = { stopped: () => isOver, there: (p: unknown, c: Crop) => ((isOver = true), ask(p, c)) };
    await expect(here.detect(frame, stopped)).rejects.toThrow("stopped");
    // Nor does it draw on the canvas, which a newer look can be using by then.
    [isOver, looks] = [false, []];
    const late = { stopped: () => isOver, there: () => ((isOver = true), Promise.resolve(null)) };
    await expect(here.detect(frame, late)).rejects.toThrow("stopped");
    expect(looks).toEqual([]);
    const breaks = { there: () => Promise.reject(new Error("no picture")) };
    await expect(here.detect(frame, breaks)).rejects.toThrow("no picture");
    expect((await here.detect(frame)).boardFound).toBe(true);
  });
});
