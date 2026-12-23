/**
 * The detector keeps a copy of each video frame, and everything it finds is a place in that copy. A copy that is a few
 * pixels off would score every dart in the wrong place without any error. So this uses real canvases and a real video,
 * and a stand-in for the model that finds coloured marks in the pixels it gets.
 */
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { Detector as RealDetector } from "@knurl/detector-onnx";
import { build, type Rolldown } from "vite";

const DETECTOR = "/detector-under-test.js";

type XY = [x: number, y: number];
interface Size {
  width: number;
  height: number;
}
interface Compared {
  copy: Size;
  video: Size;
  /** The largest difference in any colour of any pixel, 0 to 255: anywhere, and in the outer 3 pixels per side. */
  most: number;
  edges: Record<"top" | "bottom" | "left" | "right", number>;
  /** How many looks there were, all of them drawn from the same copy. */
  looks: number;
  /** Top, bottom, left, right, and two tips: as drawn, as the detector says, and where they are in the copy. */
  drawn: XY[];
  found: XY[];
  inCopy: XY[];
}
interface TestPage {
  start: () => Promise<void>;
  show: (size: Size) => Promise<void>;
  look: () => Promise<Compared>;
}

let source: string;

test.beforeAll(async () => {
  const entry = fileURLToPath(new URL("../../../packages/detector-onnx/src/index.ts", import.meta.url));
  const [bundle] = (await build({
    configFile: false,
    logLevel: "error",
    build: { write: false, minify: false, lib: { entry, formats: ["es"], fileName: "detector" } },
  })) as Rolldown.RolldownOutput[];
  source = bundle!.output[0].code;
});

/** An empty page with a video in it, and the detector's own code. */
async function open(page: Page) {
  await page.route(`**${DETECTOR}`, (route) => route.fulfill({ contentType: "text/javascript", body: source }));
  await page.route("**/empty", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><video muted playsinline></video>" }),
  );
  await page.goto("/empty");
  await page.evaluate((url) => {
    // Red, green, blue and yellow for the calibration points, magenta and cyan for two tips. How much a pixel has of it.
    const marks: { css: string; much: (r: number, g: number, b: number) => number }[] = [
      { css: "#f00", much: (r, g, b) => r - Math.max(g, b) },
      { css: "#0f0", much: (r, g, b) => g - Math.max(r, b) },
      { css: "#00f", much: (r, g, b) => b - Math.max(r, g) },
      { css: "#ff0", much: (r, g, b) => Math.min(r, g) - b },
      { css: "#f0f", much: (r, g, b) => Math.min(r, b) - g },
      { css: "#0ff", much: (r, g, b) => Math.min(g, b) - r },
    ];
    const MARK = 14;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    const video = document.querySelector("video")!;
    let drawn: [number, number][] = [];

    /** Grey blocks of 5 pixels up to the edges, so that any shift shows, and the marks where a board has them. */
    const draw = () => {
      const { width, height } = canvas;
      let seed = 1;
      for (let y = 0; y < height; y += 5) {
        for (let x = 0; x < width; x += 5) {
          seed = (seed * 48271) % 2147483647;
          context.fillStyle = `hsl(0 0% ${15 + (seed % 70)}%)`;
          context.fillRect(x, y, 5, 5);
        }
      }
      drawn.forEach(([x, y], i) => {
        context.fillStyle = marks[i]!.css;
        context.fillRect(x - MARK / 2, y - MARK / 2, MARK, MARK);
      });
    };

    /** The middle of each mark in a picture, or null when it isn't there. */
    const find = (width: number, height: number, at: (x: number, y: number) => [number, number, number]) => {
      const sums = marks.map(() => [0, 0, 0] as [number, number, number]);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const [r, g, b] = at(x, y);
          marks.forEach(({ much }, i) => {
            const w = Math.max(0, much(r, g, b) - 60);
            sums[i]![0] += w;
            sums[i]![1] += w * (x + 0.5);
            sums[i]![2] += w * (y + 0.5);
          });
        }
      }
      return sums.map(([w, x, y]) => (w > 500 ? ([x / w, y / w] as [number, number]) : null));
    };

    // What the looks are drawn from: whatever is drawn on the model's own 640 x 640 pixels.
    const looks: CanvasImageSource[] = [];
    const proto = OffscreenCanvasRenderingContext2D.prototype as {
      canvas: OffscreenCanvas;
      drawImage: (...args: unknown[]) => void;
    };
    const real = proto.drawImage;
    proto.drawImage = function (...args) {
      if (this.canvas.width === 640 && this.canvas.height === 640) looks.push(args[0] as CanvasImageSource);
      real.apply(this, args);
    };

    /** Stands in for the model: finds the marks in its input. */
    const run = ({ image }: { image: { data: Float32Array } }) => {
      const plane = 640 * 640;
      const { data } = image;
      const found = find(640, 640, (x, y) => {
        const i = y * 640 + x;
        return [data[i]! * 255, data[i + plane]! * 255, data[i + 2 * plane]! * 255];
      });
      const [peaks, offsets] = [new Float32Array(5 * 160 * 160), new Float32Array(2 * 160 * 160)];
      found.forEach((p, i) => {
        if (!p) return;
        const [u, v] = [p[0] / 4, p[1] / 4];
        const cell = Math.floor(v) * 160 + Math.floor(u);
        // The first tip is the surest, so they come back in this order.
        peaks[Math.min(i, 4) * 160 * 160 + cell] = i === 5 ? 0.8 : 0.9;
        offsets[cell] = u % 1;
        offsets[160 * 160 + cell] = v % 1;
      });
      const answer = (values: Float32Array) => ({ getData: () => Promise.resolve(values) });
      return Promise.resolve({ peaks: answer(peaks), offsets: answer(offsets) });
    };

    let detector: RealDetector;
    const shows = (width: number, height: number) => video.videoWidth === width && video.videoHeight === height;
    const pixels = (from: CanvasImageSource, width: number, height: number) => {
      const c = new OffscreenCanvas(width, height).getContext("2d")!;
      // At its own size, whatever that is.
      real.call(c, from, 0, 0);
      return c.getImageData(0, 0, width, height).data;
    };

    const under: TestPage = {
      start: async () => {
        const { Detector } = (await import(url)) as { Detector: typeof RealDetector };
        const ort = {
          Tensor: class {
            constructor(
              readonly type: string,
              readonly data: Float32Array,
            ) {}
          },
          InferenceSession: { create: () => Promise.resolve({ run, release: () => Promise.resolve() }) },
        };
        detector = await Detector.create({
          model: new Uint8Array(1),
          ort: ort as never,
          executionProviders: ["wasm"],
          warmup: false,
          trackBoard: true,
        });
      },
      show: async ({ width, height }) => {
        [canvas.width, canvas.height] = [width, height];
        // Not in the middle, and not a round number, so that a mirrored or turned copy can't pass.
        const [cx, cy, r] = [0.54 * width, 0.47 * height, 0.31 * Math.min(width, height)];
        const at = (deg: number, part: number): [number, number] => {
          const a = (deg * Math.PI) / 180;
          return [Math.round(cx + part * r * Math.sin(a)), Math.round(cy - part * r * Math.cos(a))];
        };
        drawn = [at(-9, 1), at(171, 1), at(261, 1), at(81, 1), at(40, 0.6), at(200, 0.35)];
        draw();
        if (!video.srcObject) {
          video.srcObject = canvas.captureStream();
          setInterval(draw, 100);
          await video.play();
        }
        while (!shows(width, height)) await new Promise((resolve) => setTimeout(resolve, 20));
        // The next frames have the new picture as well as the new size.
        for (let i = 0; i < 3; i++) await new Promise((resolve) => video.requestVideoFrameCallback(resolve));
      },
      look: async () => {
        looks.length = 0;
        const result = await detector.detect(video);
        const copy = looks[0]! as OffscreenCanvas;
        if (looks.some((from) => from !== copy) || !(copy instanceof OffscreenCanvas)) throw new Error("not one copy");
        const { videoWidth: width, videoHeight: height } = video;
        const [a, b] = [pixels(copy, width, height), pixels(video, width, height)];
        const edges = { top: 0, bottom: 0, left: 0, right: 0 };
        let most = 0;
        for (let i = 0; i < a.length; i++) {
          const off = Math.abs(a[i]! - b[i]!);
          const [x, y] = [(i >> 2) % width, Math.floor((i >> 2) / width)];
          most = Math.max(most, off);
          if (y < 3) edges.top = Math.max(edges.top, off);
          if (y >= height - 3) edges.bottom = Math.max(edges.bottom, off);
          if (x < 3) edges.left = Math.max(edges.left, off);
          if (x >= width - 3) edges.right = Math.max(edges.right, off);
        }
        const inCopy = find(width, height, (x, y) => {
          const i = 4 * (y * width + x);
          return [a[i]!, a[i + 1]!, a[i + 2]!];
        });
        return {
          copy: { width: copy.width, height: copy.height },
          video: { width, height },
          most,
          edges,
          looks: looks.length,
          drawn,
          found: [...result.calibration, ...result.darts].map(({ x, y }) => [x, y] as [number, number]),
          inCopy: inCopy.map((p) => p ?? [NaN, NaN]),
        };
      },
    };
    Object.assign(window, { under });
  }, DETECTOR);
  const under = <K extends keyof TestPage>(what: K, ...args: Parameters<TestPage[K]>) =>
    page.evaluate(
      ([name, values]) => {
        const all = (window as unknown as { under: Record<string, (...a: unknown[]) => unknown> }).under;
        return all[name]!(...values);
      },
      [what as string, args as unknown[]] as const,
    ) as ReturnType<TestPage[K]>;
  await under("start");
  return under;
}

/** How far apart the points of two lists are, in pixels: the worst one. */
const apart = (a: XY[], b: XY[]) => Math.max(...a.map(([x, y], i) => Math.hypot(x - b[i]![0], y - b[i]![1])));

/** The copy is the video's picture: the same pixels, up to the edges, with the marks where they were drawn. */
function checkPicture(r: Compared, size: Size) {
  expect(r.video).toEqual(size);
  expect(r.copy).toEqual(size);
  // Browsers may round a little; a shift of one pixel gives more than 100.
  expect(r.most).toBeLessThanOrEqual(3);
  for (const [edge, off] of Object.entries(r.edges)) expect(off, edge).toBeLessThanOrEqual(3);
  expect(apart(r.inCopy, r.drawn)).toBeLessThan(0.5);
}

/** The four points and the tips are where their marks are, in the video and in the copy. */
function checkPoints(r: Compared) {
  expect(r.found).toHaveLength(6);
  expect(apart(r.found, r.drawn)).toBeLessThan(1);
  expect(apart(r.found, r.inCopy)).toBeLessThan(1);
}

const LANDSCAPE = { width: 1280, height: 720 };
const PORTRAIT = { width: 720, height: 1280 };

for (const [name, size] of Object.entries({ landscape: LANDSCAPE, portrait: PORTRAIT })) {
  test(`the kept picture of a ${name} video is the video's own, up to its edges, and all points lie on it`, async ({
    page,
  }) => {
    const under = await open(page);
    await under("show", size);
    const first = await under("look");
    checkPicture(first, size);
    checkPoints(first);
    // A look at the middle, and one from closer up.
    expect(first.looks).toBe(2);
    // Following the board: one look.
    const next = await under("look");
    checkPicture(next, size);
    checkPoints(next);
    expect(next.looks).toBe(1);
  });
}

test("the kept picture follows a video that gets another size", async ({ page }) => {
  const under = await open(page);
  // Turned, turned back, larger and smaller: the same detector with the same canvas.
  for (const size of [LANDSCAPE, PORTRAIT, LANDSCAPE, { width: 1920, height: 1080 }, { width: 640, height: 480 }]) {
    await under("show", size);
    // At once the right picture. The board can take one more look: it isn't where it was.
    checkPicture(await under("look"), size);
    const next = await under("look");
    checkPicture(next, size);
    checkPoints(next);
  }
});
