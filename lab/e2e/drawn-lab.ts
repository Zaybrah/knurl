/**
 * A Lab with drawn boards in place of photos, and made-up looks in place of a model. Never a real photo: what the tests
 * save as a picture can end up in a pull request.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "@playwright/test";
import type { Seen, Tip } from "../src/format";
import { sha256 } from "../src/lock";
import { CALIBRATION_MM, type Point, segmentAt } from "@knurl/detector-onnx";
import { segmentCenter, type Segment } from "@knurl/rules";

/** The board in a photo of 768 x 1024: seen a little from the side. */
const at = ({ x, y }: Point): Point => ({ x: 380 + 1.35 * x + 0.06 * y, y: 470 + 1.5 * y });

interface Dart {
  segment: Segment;
  /** So many mm beside the middle of the segment. */
  by?: [number, number];
  confidence?: number;
}
const place = ({ segment, by: [right, down] = [0, 0] }: Dart): Point => {
  const { x, y } = segmentCenter(segment);
  return { x: x + right, y: y + down };
};

/** The darts of a turn, and what the two models saw. Null: it found no board. Not given: exactly what was thrown. */
interface Scene {
  thrown: (Dart & { or?: Segment[]; why?: string })[];
  first?: Dart[] | null;
  second?: Dart[] | null;
}

const dart = (segment: Segment, by: [number, number] = [0, 0], confidence?: number): Dart => ({
  ...{ segment, by },
  ...(confidence !== undefined && { confidence }),
});
const darts = (...segments: Segment[]) => segments.map((s) => dart(s));
/** So many mm beside each other. */
const row = (segment: Segment, apart: number) => [-apart, 0, apart].map((x) => dart(segment, [x, 0]));

/** A dart on the wall, further from the board than the photo is cropped. */
const WALL = dart("MISS", [-190, -60], 0.7);

export const SCENES: Scene[] = [
  { thrown: darts("T20", "S5", "S1") },
  { thrown: row("S20", 9) },
  // The first misses one. The second sees one too weakly and misses another, and sees one that isn't there.
  {
    thrown: darts("T19", "S7", "S19"),
    first: darts("T19", "S7"),
    second: [dart("T19"), dart("S7", [0, 0], 0.21), dart("S3")],
  },
  { thrown: row("T20", 6) },
  { thrown: darts("S1", "S18", "D4") },
  { thrown: darts("SB", "DB", "S1") },
  // Beside the wire between the 5 and the 20: the second takes it for the 20.
  {
    thrown: [dart("T20"), dart("S5", [17.3, -14]), dart("S1")],
    second: [dart("T20"), dart("S20", [-18, -6]), dart("S1")],
  },
  { thrown: darts("D16", "S16", "S8") },
  { thrown: darts("T7", "S19", "S7") },
  // Three signs on one spot: just in the treble, and both models see it just below.
  {
    thrown: [dart("T20", [12, 0]), dart("T20", [0, 4])],
    first: [dart("T20", [12, 0]), dart("T20", [0, 7])],
    second: [dart("T20", [12, 0]), dart("T20", [0, 7])],
  },
  {
    thrown: darts("S20", "S5"),
    first: [...darts("S20", "S5"), WALL],
    second: [...darts("S20", "S5"), WALL],
  },
  { thrown: row("S20", 10), second: [dart("S20", [-10, 0]), dart("S20", [10, 0])] },
  { thrown: [{ ...dart("S19"), or: ["S7"], why: "tip hidden behind the barrel" }], first: [], second: null },
  { thrown: darts("D20") },
];

const seenOf = (saw: Dart[] | null): Seen => ({
  ...{ backend: "webgpu", boardFound: saw !== null },
  calibration: CALIBRATION_MM.map(at),
  tips: (saw ?? []).map((d, i): Tip => {
    const mm = place(d);
    const confidence = d.confidence ?? 0.95 - i / 50;
    return {
      ...at(mm),
      ...{ boardX: mm.x, boardY: mm.y, segment: segmentAt(mm.x, mm.y) },
      ...{ confidence, isDart: confidence >= 0.3 },
    };
  }),
});

export interface DrawnLab {
  url: string;
  folder: string;
  close: () => void;
}

const MODELS = ["0.4.0", "0.3.0", "0.2.0"];

export async function drawnLab(browser: Browser, port: number): Promise<DrawnLab> {
  const root = mkdtempSync(join(tmpdir(), "knurl-lab-"));
  const write = (file: string, data: string | Buffer) => writeFileSync(join(root, file), data);
  for (const f of ["lab", "drawn/photos", "known", "kept-apart"]) mkdirSync(join(root, f), { recursive: true });
  const photos = await drawings(browser);

  const looks: { model: number; picture: string; seen: Seen }[] = [];
  const saw = (picture: Buffer, { thrown, first, second }: Scene) =>
    [first, second].forEach((sees, model) =>
      looks.push({ model, picture: sha256(picture), seen: seenOf(sees === undefined ? thrown : sees) }),
    );
  const labels = SCENES.map((scene, i) => {
    const id = String(i + 1).padStart(2, "0");
    write(`drawn/photos/${id}.jpeg`, photos[i]!);
    saw(photos[i]!, scene);
    return [id, scene.thrown.map((d) => ({ ...at(place(d)), segment: nameOf(d), or: d.or, why: d.why }))];
  });
  write("drawn/labels.json", JSON.stringify({ photos: Object.fromEntries(labels) as unknown }));

  // The same drawings many times over, each with another ending, so each is a photo of its own.
  const known = Array.from({ length: 300 }, (_, i) => {
    const scene = SCENES[i % SCENES.length]!;
    const photo = Buffer.concat([photos[i % SCENES.length]!, Buffer.from(String(i))]);
    const file = `drawn_${String(i).padStart(3, "0")}.jpg`;
    write(`known/${file}`, photo);
    // The second model has most of them right here.
    saw(photo, i % 3 ? { thrown: scene.thrown } : scene);
    const xy = (p: Point) => [p.x, p.y];
    return {
      ...{ file, set: "d1", darts: scene.thrown.map(nameOf) },
      ...{ points: scene.thrown.map((d) => xy(at(place(d)))), board: CALIBRATION_MM.map(at).map(xy) },
    };
  });
  write("known/labels.json", JSON.stringify(known));

  for (const m of MODELS) write(`${m}.onnx`, `model ${m}`);
  write("lab/locked.sha256", sha256("a locked photo"));
  write(
    "lab/settings.json",
    JSON.stringify({
      locked: { folders: ["kept-apart"], files: 1 },
      sets: [
        { type: "marked", name: "Drawn board", folder: join(root, "drawn"), note: "Drawn boards, with made-up darts." },
        { type: "marked", name: "Kept apart", folder: join(root, "kept-apart") },
        { type: "deepdarts", name: "Drawn boards they know", folder: join(root, "known"), set: "d1" },
      ],
      models: MODELS.map((name) => ({ name, file: join(root, `${name}.onnx`) })),
    }),
  );

  const server = spawn(process.execPath, ["dist/main.mjs"], {
    env: { ...process.env, KNURL_LAB: join(root, "lab"), PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout.on("data", (d: Buffer) => d.toString().includes("Close this window") && resolve());
    server.on("exit", (code) => reject(new Error(`the Lab stopped: ${code}`)));
  });
  const url = `http://127.0.0.1:${port}/`;
  // As the page of this build would send it: another version is refused.
  const detector = /detector: "([0-9a-f]{12})"/.exec(readFileSync("dist/main.mjs", "utf8"))![1]!;
  for (const { model, picture, seen } of looks) {
    const query = new URLSearchParams({ model: sha256(`model ${MODELS[model]}`), picture, detector });
    const res = await fetch(`${url}api/seen?${query}`, { method: "PUT", body: JSON.stringify(seen) });
    if (!res.ok) throw new Error(await res.text());
  }
  return {
    url,
    folder: root,
    close: () => {
      server.removeAllListeners("exit");
      server.kill();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

const nameOf = (d: Dart): Segment => {
  const p = place(d);
  return segmentAt(p.x, p.y);
};

/** The boards with their darts, drawn in the browser. */
async function drawings(browser: Browser): Promise<Buffer[]> {
  const page = await browser.newPage();
  const urls = await page.evaluate(
    (scenes) =>
      scenes.map((places) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 768, height: 1024 });
        const c = canvas.getContext("2d")!;
        c.fillStyle = "#6b5a49";
        c.fillRect(0, 0, 768, 1024);
        c.save();
        c.setTransform(1.35, 0, 0.06, 1.5, 380, 470);
        const ring = (r: number, inner: number, odd: string, even: string) => {
          for (let i = 0; i < 20; i++) {
            const from = ((i - 5.5) * Math.PI) / 10;
            c.beginPath();
            c.arc(0, 0, r, from, from + Math.PI / 10);
            c.arc(0, 0, inner, from + Math.PI / 10, from, true);
            c.fillStyle = i % 2 ? odd : even;
            c.fill();
          }
        };
        ring(215, 170, "#151515", "#151515");
        ring(170, 160, "#2a8a52", "#b8332a");
        ring(160, 107.4, "#e8dcc0", "#1b1b1b");
        ring(107.4, 97.4, "#2a8a52", "#b8332a");
        ring(97.4, 15.9, "#e8dcc0", "#1b1b1b");
        ring(15.9, 6.35, "#2a8a52", "#2a8a52");
        ring(6.35, 0, "#b8332a", "#b8332a");
        c.fillStyle = "#ddd";
        c.font = "600 22px sans-serif";
        c.textAlign = "center";
        c.textBaseline = "middle";
        [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5].forEach((n, i) => {
          const a = (i * Math.PI) / 10;
          c.fillText(String(n), 192 * Math.sin(a), -192 * Math.cos(a));
        });
        c.restore();
        c.lineCap = "round";
        for (const { x, y } of places) {
          c.lineWidth = 3;
          c.strokeStyle = "#ccc";
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x + 14, y + 26);
          c.stroke();
          c.lineWidth = 9;
          c.strokeStyle = "#4b5a70";
          c.beginPath();
          c.moveTo(x + 14, y + 26);
          c.lineTo(x + 36, y + 66);
          c.stroke();
        }
        return canvas.toDataURL("image/jpeg", 0.9);
      }),
    SCENES.map((s) => s.thrown.map((d) => at(place(d)))),
  );
  await page.close();
  return urls.map((u) => Buffer.from(u.split(",")[1]!, "base64"));
}
