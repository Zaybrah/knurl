import { CALIBRATION_MM } from "@knurl/detector-onnx";
import { describe, expect, it } from "vitest";
import { Incoming, partsOf, type Still } from "./link";
import { Numbers, reportOf, silenceInWords, timesInWords, type Look } from "./numbers";
import { nextSquare, stillSide } from "./phone";

const look = (at: number, more: Partial<Look> = {}): Look => ({
  ...{ at, make: 12, send: 30, open: 5, look: 60, all: 107 },
  ...{ bytes: 140_000, side: 830, away: false, board: true },
  ...more,
});

describe("the parts of a still", () => {
  const whole = (bytes: number) => {
    const all: { still: Still; size: number; first: number[] }[] = [];
    const incoming = new Incoming((still, parts) =>
      all.push({
        still,
        size: parts.reduce((sum, p) => sum + p.byteLength, 0),
        first: parts.map((p) => new Uint8Array(p)[0]!),
      }),
    );
    const still: Still = { is: "still", n: 1, bytes, anew: false };
    return { all, incoming, still };
  };

  it("come together in their order, and are never larger than every browser takes", () => {
    const bytes = new Uint8Array(150_000);
    [bytes[0], bytes[60_000], bytes[120_000]] = [1, 2, 3];
    const parts = partsOf(bytes.buffer);
    expect(parts.map((p) => p.byteLength)).toEqual([60_000, 60_000, 30_000]);
    const { all, incoming, still } = whole(150_000);
    incoming.take(JSON.stringify(still));
    for (const part of parts) incoming.take(part);
    expect(all).toEqual([{ still, size: 150_000, first: [1, 2, 3] }]);
  });

  it("of one that was broken off don't get into the next", () => {
    const { all, incoming, still } = whole(10);
    incoming.take(JSON.stringify(still));
    incoming.take(new ArrayBuffer(4));
    incoming.take(JSON.stringify({ ...still, n: 2 }));
    incoming.take(new ArrayBuffer(10));
    expect(all.map((a) => [a.still.n, a.size])).toEqual([[2, 10]]);
  });

  it("are left alone without a still before them, when it is too large, and when there are too many bytes", () => {
    const { all, incoming, still } = whole(10);
    incoming.take(new ArrayBuffer(10));
    incoming.take(JSON.stringify({ ...still, bytes: 5_000_000 }));
    incoming.take(new ArrayBuffer(5_000_000));
    incoming.take(JSON.stringify(still));
    incoming.take(new ArrayBuffer(11));
    expect(all).toEqual([]);
  });
});

describe("the square that is sent", () => {
  const frame = { width: 1920, height: 1080 };
  const whole = { x: 420, y: 0, size: 1080 };
  /** A board with its middle there in the camera's picture, and so many pixels for a millimetre. */
  const board = (x: number, y: number, scale: number, square: typeof whole, side: number) =>
    CALIBRATION_MM.map((p) => ({
      x: ((x + p.x * scale - square.x) * side) / square.size,
      y: ((y + p.y * scale - square.y) * side) / square.size,
    }));

  it("is around the board, with room beside it", () => {
    const next = nextSquare(whole, 830, board(960, 540, 1, whole, 830), frame);
    expect(next.size).toBeCloseTo(340 / 0.58, 0);
    expect(next.x + next.size / 2).toBeCloseTo(960, 0);
    expect(next.y + next.size / 2).toBeCloseTo(540, 0);
  });

  it("stays when the board hardly moves, and goes along when it does", () => {
    const now = nextSquare(whole, 830, board(960, 540, 1, whole, 830), frame);
    const side = stillSide(now);
    expect(nextSquare(now, side, board(965, 540, 1, now, side), frame)).toBe(now);
    expect(nextSquare(now, side, board(1010, 540, 1, now, side), frame).x).toBeCloseTo(now.x + 50, 0);
  });

  it("is never drawn larger than the camera has it", () => {
    expect(stillSide({ x: 0, y: 0, size: 586.4 })).toBe(586);
    expect(stillSide(whole)).toBe(830);
  });
});

describe("what was measured", () => {
  it("is kept apart for a page in view and out of it", () => {
    const n = new Numbers();
    for (let i = 0; i < 11; i++) n.add(look(i * 125));
    for (let i = 0; i < 3; i++) n.add(look(2000 + i * 500, { away: true, all: 480, board: i > 0 }));
    expect(n.times(false)).toMatchObject({ all: 107, looks: 11, boards: 11, aSecond: 8 });
    // From the last one in view to the first one out of it isn't a time of either.
    expect(n.times(true)).toMatchObject({ all: 480, looks: 3, boards: 2, aSecond: 2 });
    expect(timesInWords(n.times(false))).toEqual([
      "107 ms for a look, slowest 1 in 10: 107 ms, 8.0 looks a second",
      "making 12, sending 30, opening 5, looking 60 ms",
      "11 looks, the board found in 100%",
    ]);
    expect(timesInWords(new Numbers().times(false))).toEqual(["not measured yet"]);
  });

  it("says how long the computer gave no answer, and doesn't count that as a look", () => {
    const n = new Numbers();
    n.add(look(0));
    n.silent(1000);
    n.silent(1000);
    expect(n.silences.map(silenceInWords)).toEqual(["no answer since then"]);
    n.answers(43_000);
    n.answers(99_000);
    expect(n.silences).toEqual([{ at: 1000, ms: 42_000 }]);
    expect(n.silences.map(silenceInWords)).toEqual(["42 seconds"]);
    n.add(look(43_000));
    expect(n.times(false)!.aSecond).toBeNull();
  });

  it("is copied with both devices, the connection and the size of the stills", () => {
    const n = new Numbers();
    n.add(look(0));
    n.silent(Date.UTC(2027, 0, 2, 9, 50, 5));
    n.answers(Date.UTC(2027, 0, 2, 9, 50, 35));
    const phone = {
      name: "iPhone · iOS 27 · Safari 27",
      webgpu: true,
      half: true,
      chip: "apple",
      build: "jspi" as const,
    };
    const computer = {
      ...{ name: "Windows · Chrome 150", webgpu: true, half: true, chip: "intel xe", build: "jspi" as const },
      ...{ model: "knurl-darts-0.5.0.onnx", on: "webgpu" },
      wait: { is: "helped" as const, ms: 100, then: 4 },
    };
    expect(reportOf(n, { phone, computer, connection: "straight" }, Date.UTC(2027, 0, 2, 10, 0)).split("\n")).toEqual([
      "Knurl computer test, 2027-01-02 10:00 UTC",
      "Phone: iPhone · iOS 27 · Safari 27 · graphics chip: apple",
      "Computer: Windows · Chrome 150 · graphics chip: intel xe",
      "Model: knurl-darts-0.5.0.onnx, on the graphics chip · ONNX Runtime: jspi",
      "Waiting for the graphics chip: 100 ms, with the way around it 4 ms: used",
      "Connection: straight to the computer, over your own network",
      "Stills: 830 x 830, 140 KB",
      "The computer's page in view: 107 ms for a look, slowest 1 in 10: 107 ms; making 12, sending 30, opening 5, looking 60 ms; 1 looks, the board found in 100%",
      "Another tab in front: not measured yet",
      "No answer at 09:50:05 UTC: 30 seconds",
    ]);
    expect(reportOf(new Numbers(), { phone, computer: null, connection: "unreachable" }, 0)).toContain(
      "Connection: none, the two can't reach each other",
    );
  });
});
