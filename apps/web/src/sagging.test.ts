/**
 * A phone on a stand that sags, as on the first real evening: 1 mm a minute, and at the edge of what is allowed the model that
 * checks the 20 was loaded 25 times in a minute, for nothing. With the real ExtraCheck, and the page's own order.
 */
import { CALIBRATION_MM, type TwentyCheck } from "@knurl/detector-onnx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { boardShift } from "./boardShift";
import { ExtraCheck } from "./extraCheck";
import { type Keeps, type KeptTwenty } from "./keptTwenty";
import { type BoardPlace, Twenty, type TwentyNote } from "./twenty";

const LOOK_MS = 100;
const MINUTE = 60_000;
/** The four points for a board that is turned so far, and moved so many mm to the right and down. */
const board = (deg = 0, right = 0, down = 0): BoardPlace => {
  const a = (deg * Math.PI) / 180;
  return {
    points: CALIBRATION_MM.map(({ x, y }) => ({
      x: 540 + 1.3 * (right + x * Math.cos(a) - y * Math.sin(a)),
      y: 900 + 1.3 * (down + x * Math.sin(a) + y * Math.cos(a)),
    })),
    frame: { width: 1080, height: 1920 },
    slant: deg,
  };
};
const AGREES: TwentyCheck = { slant: 0, turned: [0, 0, 0], sure: [0.9, 0.9, 0.9], agrees: true };
const UNSURE: TwentyCheck = {
  ...{ slant: 0, turned: [0, 0, 0, 180, 180, 180], sure: [0.9, 0.9, 0.9, 0.8, 0.8, 0.8], agrees: false, why: "steady" },
};
const ANOTHER: TwentyCheck = { slant: 0, turned: [36], sure: [0.9], agrees: false, why: "another" };
const NO_BOARD: TwentyCheck = { slant: 0, turned: [0, null], sure: [0.9, null], agrees: false, why: "another" };

let seed: number;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
/** What the model measures trembles by about half a pixel. */
const noise = () => 0.5 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());

beforeEach(() => {
  seed = 11;
  vi.useFakeTimers();
  const kept = new Map<string, string>();
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** `finds`: what a check of the board in this place says. `kept`: what the phone remembers. */
function page(finds: (place: BoardPlace) => TwentyCheck, kept: { now: KeptTwenty | null } = { now: null }) {
  const notes: TwentyNote[] = [];
  const keeps: Keeps = {
    load: () => kept.now,
    save: (k) => void (kept.now = k),
    forget: () => void (kept.now = null),
  };
  const twenty = new Twenty(
    (n) => notes.push(n),
    () => "5",
    () => false,
    keeps,
    () => 1e12 + performance.now(),
  );
  const is = { loads: 0, between: true, besideMs: 700 };
  const extra = new ExtraCheck(
    async (on) => {
      is.loads++;
      await new Promise((r) => setTimeout(r, 1100));
      return { on, run: () => Promise.reject(new Error("not used")), release: () => Promise.resolve() };
    },
    () => undefined,
  );
  let beside: Promise<void> | null = null;
  /** One look, as cameraModel.ts does it. Null: the board isn't in view. */
  const look = async (at: BoardPlace | null) => {
    await vi.advanceTimersByTimeAsync(LOOK_MS);
    const now = performance.now();
    if (!at) {
      twenty.look({ boardFound: false, calibration: [], frame: { width: 1080, height: 1920 } }, now);
      return false;
    }
    const calibration = at.points.map((p) => ({ x: p.x + noise(), y: p.y + noise() }));
    const says = twenty.look({ boardFound: true, calibration, frame: at.frame, between: is.between }, now);
    let counts = says === "counts";
    if (says === "check") {
      if (!extra.ready) {
        extra.prepare("webgpu");
        twenty.unchecked(now, extra.current());
      } else {
        await vi.advanceTimersByTimeAsync(450);
        counts = twenty.checked(finds(at), performance.now());
      }
    }
    if (counts && (twenty.wasAsked() || says === "check")) extra.close();
    else if (counts && !beside && twenty.wantsBeside(now)) {
      if (!extra.ready) extra.prepare("webgpu");
      else {
        twenty.besideBegins(now);
        beside = new Promise((r) => setTimeout(r, is.besideMs)).then(() => {
          twenty.checkedBeside(finds(at));
          extra.close();
          beside = null;
        });
      }
    }
    return counts;
  };
  /** For so long, with the board where `where` says after so many ms. Returns how many looks counted, and how many didn't. */
  const watch = async (ms: number, where: (ms: number) => BoardPlace | null) => {
    const out = { counted: 0, not: 0, inARow: 0 };
    let row = 0;
    const from = performance.now();
    while (performance.now() - from < ms) {
      if (await look(where(performance.now() - from))) [out.counted, row] = [out.counted + 1, 0];
      else out.inARow = Math.max(out.inARow, ((out.not++, ++row) * LOOK_MS) / 1000);
    }
    return out;
  };
  const checks = () => notes.filter((n) => "agrees" in n);
  return {
    twenty,
    notes,
    is,
    look,
    watch,
    checks,
    kept,
    asks: () => twenty.current().doubts,
    isBeside: () => beside !== null,
  };
}
/** Somebody pressed "20" on this page. */
async function pressed(p: ReturnType<typeof page>, at = board()) {
  await p.watch(3000, () => at);
  p.twenty.answer();
  expect((await p.watch(1000, () => at)).not).toBe(0);
}

it("goes on counting while the phone sags 1 mm a minute for two hours, with a check every 10 mm", async () => {
  const p = page(() => AGREES);
  await p.watch(3000, () => board());
  const before = p.is.loads;
  const { not } = await p.watch(120 * MINUTE, (ms) => board(0, 0, -ms / MINUTE));
  expect([not, p.asks()]).toEqual([0, false]);
  const beside = p.checks().slice(1);
  expect(beside.length).toBeGreaterThanOrEqual(10);
  expect(beside.length).toBeLessThanOrEqual(12);
  for (const check of beside) expect(check).toMatchObject({ beside: true, agrees: true, counts: true });
  expect(p.is.loads - before).toBe(beside.length);
});

it("closes the model of the 20 as soon as somebody pressed 20, and leaves no note that it is busy", async () => {
  const p = page(() => UNSURE);
  await p.watch(3000, () => board());
  const isBusy = () => localStorage.getItem("knurl.check20") !== null;
  expect([p.asks(), isBusy()]).toEqual([true, true]);
  p.twenty.answer();
  expect(await p.look(board())).toBe(true);
  expect(isBusy()).toBe(false);
  // One that was loaded for nothing stays for a moment.
  await p.watch(300, () => board(0, 20));
  while (!isBusy()) await p.look(board(0, 20));
  await p.watch(1000, () => board());
  expect(isBusy()).toBe(true);
});

it("doesn't load anything when the board trembles at the edge, or is back in its place at once", async () => {
  const p = page(() => UNSURE);
  await pressed(p);
  const before = p.is.loads;
  // As it was: the old place was 9.7 mm away, and it never went along.
  const { not } = await p.watch(MINUTE, () => board(0, 0, 9.2));
  expect(not).toBeLessThan(30);
  expect(p.is.loads - before).toBeLessThanOrEqual(1);
});

it("asks after 30 mm without a check that agrees, but only between two turns", async () => {
  let finds = UNSURE;
  const p = page(() => finds);
  await pressed(p);
  // Not the same as when somebody pressed any more.
  finds = { ...UNSURE, turned: [5, 5, 5, 175, 175, 175] };
  p.is.between = false;
  const sags = (from: number) => (ms: number) => board(0, 0, -from - ms / MINUTE);
  expect(await p.watch(45 * MINUTE, sags(0))).toMatchObject({ not: 0 });
  expect(p.asks()).toBe(false);
  // It tried again each minute, once it had moved 10 mm.
  const beside = p.checks().filter((c) => c.beside).length;
  expect(beside).toBeGreaterThan(20);
  expect(beside).toBeLessThan(40);
  p.is.between = true;
  expect(p.kept.now).not.toBeNull();
  await p.look(board(0, 0, -45));
  expect([p.asks(), p.kept.now, p.twenty.saidAt()]).toEqual([true, null, null]);
  expect(p.notes.some((n) => "sagged" in n)).toBe(true);
  // The next answer holds again.
  p.twenty.answer();
  expect(await p.watch(5 * MINUTE, sags(45))).toMatchObject({ not: 0 });
});

it("stops at once when a check finds another 20, but not when somebody was in front of the board", async () => {
  let finds = NO_BOARD;
  const p = page(() => finds);
  await pressed(p);
  p.is.between = false;
  const sags = (from: number) => (ms: number) => board(0, 0, -from - ms / MINUTE);
  expect(await p.watch(15 * MINUTE, sags(0))).toMatchObject({ not: 0 });
  expect(p.checks().filter((c) => c.beside).length).toBeGreaterThan(2);
  finds = ANOTHER;
  await p.watch(2 * MINUTE, sags(15));
  expect([p.asks(), p.twenty.saidAt(), p.kept.now]).toEqual([true, null, null]);
});

it("notices somebody who bumps the phone in the middle of a sag", async () => {
  const p = page(() => AGREES);
  await p.watch(3000, () => board());
  await p.watch(8 * MINUTE, (ms) => board(0, 0, -ms / MINUTE));
  const checks = p.checks().length;
  // A small bump is one that never needed a check.
  expect((await p.watch(3 * MINUTE, () => board(0, 5, -8))).not).toBe(0);
  const bumped = await p.watch(5000, () => board(1, 22, -8));
  expect(bumped.not).toBeGreaterThan(5);
  expect(p.checks().slice(checks)).toEqual([expect.not.objectContaining({ beside: true })]);
  expect(await p.watch(MINUTE, () => board(1, 22, -8))).toMatchObject({ not: 0 });
});

it.each([
  ["half a minute", 30_000],
  ["five minutes", 300_000],
])("never counts with another number at the top when somebody turns the phone in %s", async (_, during) => {
  for (const turn of [36, -36, 72, 90]) {
    /** The model takes the wires near the top, whatever numbers they have. */
    const numbers = (deg: number) => Math.round(deg / 36);
    let deg = 0;
    const p = page((at) =>
      numbers(deg) !== 0 ? { ...ANOTHER, slant: at.slant } : { ...AGREES, slant: at.slant, turned: [deg, deg, deg] },
    );
    await p.watch(3000, () => board());
    let wrong = 0;
    const from = performance.now();
    while (performance.now() - from < during + 60_000) {
      deg = Math.min(1, (performance.now() - from) / during) * turn;
      if ((await p.look(board(deg - 36 * numbers(deg)))) && numbers(deg) !== 0) wrong++;
    }
    expect([wrong, p.asks()], `${turn} degrees`).toEqual([0, true]);
  }
});

it("never counts with another number when the phone itself slowly turns while it sags", async () => {
  // 1 mm a minute at the edge of the board is a third of a degree.
  let deg = 0;
  const numbers = () => Math.round(deg / 36);
  const p = page((at) => {
    if (Math.abs(at.slant) > 12) return { slant: at.slant, turned: [], sure: [], agrees: false, why: "slanted" };
    return numbers() !== 0 ? ANOTHER : { ...AGREES, slant: at.slant };
  });
  await p.watch(3000, () => board());
  p.is.between = false;
  let wrong = 0;
  for (let looks = 0; looks < 90 * 600; looks++) {
    deg = looks / 600 / 3;
    if ((await p.look(board(deg - 36 * numbers()))) && numbers() !== 0) wrong++;
  }
  expect([Math.round(deg), wrong]).toEqual([30, 0]);
});

it("does nothing when somebody is in front of one of the points, unless that stays so", async () => {
  const p = page(() => AGREES);
  await p.watch(3000, () => board());
  const [checks, loads] = [p.checks().length, p.is.loads];
  /** The lowest point is on somebody's arm: it seems to be 60 mm away, and the board turned. */
  const covered = (mm = 60) => {
    const at = board();
    return { ...at, points: at.points.map((q, i) => (i === 1 ? { x: q.x + 1.3 * mm, y: q.y - 60 } : q)) };
  };
  for (let i = 0; i < 20; i++) {
    expect((await p.watch(2500, () => covered(40 + 5 * i))).counted).toBe(0);
    // The first look at the board itself counts, so the end of a turn comes at once.
    expect(await p.look(board())).toBe(true);
    await p.watch(3000, () => board());
  }
  expect([p.checks().length, p.is.loads]).toEqual([checks, loads]);
  // With two of the points it can be a phone that moved.
  const two = covered();
  two.points[0] = { x: two.points[0]!.x + 60, y: two.points[0]!.y };
  await p.watch(3000, () => two);
  expect(p.is.loads).toBe(loads + 1);
  await p.watch(12_000, () => board());
  const later = p.checks().length;
  // A place that the model sees wrong all the time: then it is checked as before, or it would never count again.
  await p.watch(8000, () => covered());
  expect(p.checks().length).toBeGreaterThan(later);
  expect((await p.watch(2000, () => covered())).not).toBe(0);
});

it("doesn't go along while nobody sees the board: what comes back further away is checked first", async () => {
  const p = page(() => AGREES);
  await p.watch(3000, () => board());
  const checks = p.checks().length;
  await p.watch(5 * MINUTE, () => null);
  expect((await p.watch(1000, () => board(0, 0, -8))).not).toBe(0);
  expect(p.checks()).toHaveLength(checks);
  await p.watch(5 * MINUTE, () => null);
  expect((await p.watch(800, () => board(0, 0, -16))).counted).toBe(0);
});

it("keeps the remembered 20 in the place where the phone has sagged to, so a reload doesn't ask again", async () => {
  const kept: { now: KeptTwenty | null } = { now: null };
  const p = page(() => UNSURE, kept);
  await pressed(p);
  const at = kept.now!.at;
  await p.watch(60 * MINUTE, (ms) => board(0, 0, -ms / MINUTE));
  expect(p.asks()).toBe(false);
  // Not each look, but it is never far behind.
  expect(boardShift(kept.now!.points, board(0, 0, -60).points)).toBeLessThan(4);
  expect(kept.now!.at).toBe(at);
  const again = page(() => UNSURE, kept);
  await again.watch(3000, () => board(0, 0, -60));
  expect([again.asks(), again.twenty.saidAt()]).toEqual([false, at]);
});

it("goes on where the phone has sagged to when the camera stops and starts, and still counts all of it together", async () => {
  // Somebody pressed "20" before there was a check, so nothing is remembered but that.
  const p = page(() => UNSURE);
  await p.look(board());
  p.twenty.answer();
  expect(p.kept.now).toBeNull();
  const sags = (from: number) => (ms: number) => board(0, 0, -from - ms / MINUTE);
  await p.watch(16 * MINUTE, sags(0));
  p.twenty.cameraStarts();
  expect(await p.watch(2000, sags(16))).toMatchObject({ not: 0 });
  await p.watch(12 * MINUTE, sags(16));
  p.twenty.cameraStarts();
  expect(await p.watch(MINUTE, sags(28))).toMatchObject({ not: 0 });
  await p.watch(4 * MINUTE, sags(29));
  expect(p.asks()).toBe(true);
});

it("doesn't believe a check beside the counting when the phone moved meanwhile, and begins anew", async () => {
  const p = page(() => AGREES);
  await p.watch(3000, () => board());
  await p.watch(8 * MINUTE, (ms) => board(0, 0, -ms / MINUTE));
  p.is.besideMs = 3000;
  const place = board(0, 0, -12);
  while (!p.isBeside()) await p.look(place);
  const checks = p.checks().length;
  // Away, and back in the same place before the check is done.
  await p.watch(400, () => board(0, 25, -12));
  while (p.isBeside()) await p.look(place);
  expect(
    p
      .checks()
      .slice(checks)
      .filter((c) => c.beside),
  ).toEqual([]);
  // It isn't approved, so it begins anew.
  await p.watch(8000, () => place);
  expect(p.checks().slice(checks)).toEqual([expect.objectContaining({ beside: true, agrees: true })]);
});
