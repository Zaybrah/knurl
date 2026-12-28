/**
 * A training picture is a part of the camera's frame, made smaller, and the points that go with it are in the picture's
 * own pixels. A mistake of a few pixels would teach the model that mistake, without any error. So this draws coloured
 * marks in a frame, has the app make the picture, and looks for the marks in the JPEG itself.
 */
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { ServerMessage } from "@knurl/protocol";
import type { TrainingCamera as RealCamera } from "../src/training/camera";
import type { WaitingPicture } from "../src/training/outbox";
import { build, type Rolldown } from "vite";

type XY = [x: number, y: number];
interface Size {
  width: number;
  height: number;
}
interface Made {
  info: WaitingPicture["info"];
  size: Size;
  /** The middle of each mark in the JPEG, or null when it isn't in it. */
  marks: (XY | null)[];
  /** How light the darkest corner is, 0 to 255: the frame is grey everywhere, and what is outside it black. */
  darkest: number;
}
type Wanted =
  /** The camera counts a dart. */
  | "dart"
  /** The darts come out, while the frame already shows something else. */
  | "out"
  /** Someone changes the score while the board isn't found. */
  | "whole";
declare global {
  interface Window {
    makePicture: (frame: Size, marks: XY[], wanted: Wanted) => Promise<Made>;
  }
}

const CAMERA = "/training-camera-under-test.js";
let source: string;

test.beforeAll(async () => {
  const entry = fileURLToPath(new URL("../src/training/camera.ts", import.meta.url));
  const [bundle] = (await build({
    configFile: false,
    logLevel: "error",
    define: { __KNURL_VERSION__: '"e2e"' },
    build: { write: false, minify: false, lib: { entry, formats: ["es"], fileName: "camera" } },
  })) as Rolldown.RolldownOutput[];
  source = bundle!.output[0].code;
});

async function open(page: Page) {
  await page.route(`**${CAMERA}`, (route) => route.fulfill({ contentType: "text/javascript", body: source }));
  await page.route("**/empty", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/empty");
  await page.evaluate((url) => {
    const colours: { css: string; much: (r: number, g: number, b: number) => number }[] = [
      { css: "#f00", much: (r, g, b) => r - Math.max(g, b) },
      { css: "#0f0", much: (r, g, b) => g - Math.max(r, b) },
      { css: "#00f", much: (r, g, b) => b - Math.max(r, g) },
      { css: "#ff0", much: (r, g, b) => Math.min(r, g) - b },
      { css: "#f0f", much: (r, g, b) => Math.min(r, b) - g },
      { css: "#0ff", much: (r, g, b) => Math.min(g, b) - r },
    ];
    window.makePicture = async ({ width, height }, marks, wanted) => {
      const { TrainingCamera } = (await import(url)) as { TrainingCamera: typeof RealCamera };
      // The kind of canvas the detector keeps its frame in.
      const frame = new OffscreenCanvas(width, height);
      const c = frame.getContext("2d")!;
      const side = Math.min(width, height) / 40;
      const draw = (at: [number, number][]) => {
        c.fillStyle = "#777";
        c.fillRect(0, 0, width, height);
        at.forEach(([x, y], i) => {
          c.fillStyle = colours[i]!.css;
          c.fillRect(x - side / 2, y - side / 2, side, side);
        });
      };
      draw(marks);
      let now = 1000;
      performance.now = () => now;
      const failures: unknown[] = [];
      let got!: (p: WaitingPicture) => void;
      const picture = new Promise<WaitingPicture>((resolve) => (got = resolve));
      const outbox = { takes: () => true, deletes: () => 0, add: (p: WaitingPicture) => Promise.resolve(got(p)) };
      const camera = new TrainingCamera("ROOM22", outbox, (e) => failures.push(e));
      camera.allow(true);
      const look = (darts: [number, number][], boardFound = true) => {
        now += 100;
        const points = marks.slice(0, 4).map(([x, y]) => ({ x, y, confidence: 0.9 }));
        const tips = darts.map(([x, y]) => ({ x, y, segment: "S20" as const, confidence: 0.9 }));
        const result = { boardFound, calibration: points, darts: tips, frame: { width, height } };
        camera.look(result, frame, () => ({ game: "g1", turn: 0, darts: 0, segments: [] }));
      };
      const tips = marks.slice(4);
      if (wanted === "whole") {
        const command = { type: "undo" };
        camera.received({
          ...{ type: "state", seq: 1, game: { id: "g1", config: {}, summary: { turnIndex: 0 } } },
          cause: { command, by: { role: "remote", clientId: "c" } },
        } as unknown as ServerMessage);
        for (let i = 0; i < 40; i++) look([], false);
      } else {
        for (let i = 0; i < 3; i++) look(tips);
        const dart = { type: "dart" as const, dart: { segment: "S20" } };
        if (wanted === "dart") camera.event(dart);
        else {
          // Not taken as a dart: the board isn't still when it counts.
          camera.event({ type: "status", status: "starting" });
          look(tips);
          camera.event(dart);
          now += 5000;
          for (let i = 0; i < 3; i++) look(tips);
          // The darts are pulled: the frame is another one now.
          draw([]);
          camera.event({ type: "takeout" });
        }
      }
      if (failures.length > 0) throw failures[0];
      // It is only sent once the server is heard after it.
      camera.received({ type: "pong" });
      const { info, jpeg } = await picture;
      // Its own size and pixels, without the browser turning or resizing anything.
      const bitmap = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
      const read = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
      read.drawImage(bitmap, 0, 0);
      const { data } = read.getImageData(0, 0, bitmap.width, bitmap.height);
      const sums = colours.map(() => [0, 0, 0] as [number, number, number]);
      for (let i = 0; i < data.length; i += 4) {
        const [x, y] = [(i >> 2) % bitmap.width, Math.floor((i >> 2) / bitmap.width)];
        colours.forEach(({ much }, n) => {
          const w = Math.max(0, much(data[i]!, data[i + 1]!, data[i + 2]!) - 60);
          sums[n]![0] += w;
          sums[n]![1] += w * (x + 0.5);
          sums[n]![2] += w * (y + 0.5);
        });
      }
      const [right, bottom] = [bitmap.width - 1, bitmap.height - 1];
      const corners = [0, right, bottom * bitmap.width, bottom * bitmap.width + right];
      return {
        info,
        darkest: Math.min(...corners.map((i) => data[4 * i]!)),
        size: { width: bitmap.width, height: bitmap.height },
        marks: sums.map(([w, x, y]) => (w > 500 ? ([x / w, y / w] as [number, number]) : null)),
      };
    };
  }, CAMERA);
  return (frame: Size, marks: XY[], wanted: Wanted) =>
    page.evaluate(([f, m, w]) => window.makePicture(f, m, w), [frame, marks, wanted] as const);
}

/** The four points of a board and two tips. The board stands a little to the side, so nothing is even. */
function board([cx, cy]: XY, r: number, flat = 0.9): XY[] {
  const at = (deg: number, part: number): XY => {
    const a = (deg * Math.PI) / 180;
    return [Math.round(cx + flat * part * r * Math.sin(a)), Math.round(cy - part * r * Math.cos(a))];
  };
  return [at(-9, 1), at(171, 1), at(261, 1), at(81, 1), at(40, 0.6), at(200, 0.35)];
}

/** A tip or a point this far off is still right: JPEG and rounding do that. */
const OFF = 0.75;

function check(made: Made) {
  const { board: points, tips } = made.info;
  expect(points).toHaveLength(4);
  expect(tips).toHaveLength(2);
  [...points!, ...tips].forEach(({ x, y }, i) => {
    const mark = made.marks[i]!;
    expect(mark, `mark ${i} is in the picture`).not.toBeNull();
    expect(Math.hypot(x - mark[0], y - mark[1]), `mark ${i}`).toBeLessThan(OFF);
  });
}

const FRAMES: Record<string, Size> = {
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
  "large landscape": { width: 3840, height: 2160 },
  small: { width: 640, height: 480 },
};

for (const [name, frame] of Object.entries(FRAMES)) {
  const small = Math.min(frame.width, frame.height);
  test(`the points and tips are where their marks are in the picture: ${name}`, async ({ page }) => {
    const make = await open(page);
    const r = 0.22 * small;
    // In the middle, and near each corner, where the square can't have the board in its middle.
    const [w, h] = [frame.width, frame.height];
    const places: XY[] = [
      [0.52 * w, 0.47 * h],
      [1.1 * r, 1.15 * r],
      [w - 1.1 * r, 1.15 * r],
      [1.1 * r, h - 1.15 * r],
      [w - 1.1 * r, h - 1.15 * r],
    ];
    for (const place of places)
      for (const wanted of ["dart", "out"] as const) {
        const made = await make(frame, board(place, r), wanted);
        expect(made.info.why).toBe(wanted);
        check(made);
        // Only what the camera saw, without an empty strip.
        expect(made.darkest).toBeGreaterThan(100);
        // Square, never enlarged, and the board at 58% of it.
        const side = (2 * r) / 0.58;
        expect(made.size.width).toBe(made.size.height);
        expect(Math.abs(made.size.width - Math.min(1080, side))).toBeLessThan(0.02 * side);
      }
    // A board that fills the frame: there is no more to show than the frame has.
    const large = await make(frame, board([0.5 * w, 0.5 * h], 0.45 * small), "dart");
    check(large);
    expect(large.size.width).toBe(Math.min(1080, small));
  });

  test(`the whole view is the middle of the frame, up to its edges, and has no points: ${name}`, async ({ page }) => {
    const make = await open(page);
    const left = (frame.width - small) / 2;
    const top = (frame.height - small) / 2;
    const m = small / 40;
    // One in each corner of the middle square, one in the middle, and one outside it.
    const inside: XY[] = [
      [left + m, top + m],
      [left + small - m, top + m],
      [left + m, top + small - m],
      [left + small - m, top + small - m],
      [left + 0.4 * small, top + 0.6 * small],
    ];
    const outside: XY = frame.width > frame.height ? [left - 2 * m, 0.5 * small] : [0.5 * small, top - 2 * m];
    const made = await make(frame, [...inside, outside], "whole");
    expect(made.info).toMatchObject({ why: "person", board: null, tips: [] });
    const side = Math.min(1080, small);
    expect(made.size).toEqual({ width: side, height: side });
    inside.forEach(([x, y], i) => {
      const [fx, fy] = made.marks[i]!;
      expect(Math.hypot(fx - ((x - left) * side) / small, fy - ((y - top) * side) / small), `mark ${i}`).toBeLessThan(
        OFF,
      );
    });
    expect(made.marks[5]).toBeNull();
  });
}
