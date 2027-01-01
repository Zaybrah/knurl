import { applyHomography, CALIBRATION_MM, homography, type DetectionResult, type Point } from "@knurl/detector-onnx";
import { expect, it } from "vitest";
import { scaled } from "./camera";
import { inCut, photoAdvice, ringIn, sideOf, tooSmall } from "./photo";
import { deleteQuestion, troubleText, whatOf } from "./words";

const PHOTO = { width: 3024, height: 4032 };
/** The four points of a board with a double ring of so many pixels across, seen from so many degrees to the side. */
function board(ring: number, { degrees = 0, frame = PHOTO } = {}): Point[] {
  const [x, y] = [frame.width / 2, frame.height / 2];
  const r = ring / 2;
  const a = (degrees * Math.PI) / 180;
  const corner = (sx: number, sy: number) => {
    // From 3 rings away, so that the far side is smaller.
    const near = 1 + (sx * Math.sin(a)) / 6;
    return { x: x + (sx * r * Math.cos(a)) / near, y: y + (sy * r) / near };
  };
  const mm = [-170, 170].flatMap((mx) => [-170, 170].map((my) => ({ x: mx, y: my })));
  const h = homography(
    mm,
    mm.map((p) => corner(p.x / 170, p.y / 170)),
  )!;
  return CALIBRATION_MM.map((p) => applyHomography(h, p));
}

it("knows how large the double ring is, and from how far to the side it's seen", () => {
  const front = ringIn(board(900), PHOTO)!;
  expect(front.long).toBeCloseTo(900, 0);
  expect(front.short).toBeCloseTo(900, 0);
  expect(front.degrees).toBeLessThan(3);
  const side = ringIn(board(900, { degrees: 40 }), PHOTO)!;
  expect(side.degrees).toBeGreaterThan(35);
  expect(side.degrees).toBeLessThan(45);
  expect(side.short).toBeLessThan(0.85 * side.long);
});

it("says what could be better about a photo, and only the first thing", () => {
  const says = (nth: number, calibration: Point[], darts = 0, frame = PHOTO) =>
    photoAdvice({ nth, darts, calibration, frame });
  expect(says(1, board(1000))).toBeNull();
  expect(says(3, board(1000, { degrees: 40 }))).toBeNull();
  expect(says(3, board(1000))).toBe("This is nearly from the front. Can you stand further to the side?");
  expect(says(1, board(600))).toBe("The board is small. Can you stand closer?");
  expect(says(1, board(600), 1)).toBe("There's still a dart in it.");
  expect(says(1, board(3600))).toBe("A part of the board is missing.");
});

it("says so when a photo has too few pixels for any board", () => {
  expect(tooSmall({ width: 1080, height: 1440 })).toBe(
    "This photo is small: 1080 x 1440 pixels. With the phone's own camera and without zoom, the board gets sharper. This one is useful too.",
  );
  // As an iPhone makes them, and one of 48 megapixels.
  for (const frame of [PHOTO, { width: 6048, height: 8064 }]) expect(tooSmall(frame)).toContain("stand closer");
});

it("cuts out all pixels that there are, up to what the server takes", () => {
  expect(sideOf({ x: 0, y: 0, size: 2100.6 })).toBe(2100);
  expect(sideOf({ x: 0, y: 0, size: 5000 })).toBe(3200);
  expect(inCut({ x: 1500, y: 2600 }, { x: 500, y: 600, size: 4000 })).toEqual({ x: 800, y: 1600 });
});

it("puts what the model saw in a small copy back where it is in the picture", () => {
  const seen = {
    frame: { width: 1440, height: 2560 },
    crop: { x: 100, y: 200, size: 640 },
    calibration: [{ x: 720, y: 1000, confidence: 0.9 }],
    darts: [{ x: 700, y: 1200, boardX: -3, boardY: 12, segment: "S20" }],
    others: [],
  } as unknown as DetectionResult;
  const r = scaled(seen, { width: 2160, height: 3840 });
  expect(r).toMatchObject({
    frame: { width: 2160, height: 3840 },
    crop: { x: 150, y: 300, size: 960 },
    calibration: [{ x: 1080, y: 1500, confidence: 0.9 }],
    // On the board it's where it was.
    darts: [{ x: 1050, y: 1800, boardX: -3, boardY: 12 }],
  });
  expect(scaled(seen, { width: 1440, height: 2560 })).toBe(seen);
});

it("says what was sent, and what a delete takes away", () => {
  const places = ["photo-1", "photo-3", "turn-1-0", "turn-1-1", "turn-1-2", "turn-2-1"];
  expect(whatOf(places)).toBe("2 photos and the pictures of 2 turns");
  expect(deleteQuestion(places, "One and Another")).toBe(
    "Delete 2 photos and 3 pictures with your darts from the server? This can't be undone. Copies at One and Another aren't deleted.",
  );
  expect([whatOf(["turn-1-1"]), whatOf(["photo-2"]), whatOf(["turn-2-0"])]).toEqual([
    "the pictures of 1 turn",
    "1 photo",
    null,
  ]);
});

it("says until when the phone keeps what the server didn't take", () => {
  const until = new Date(2027, 0, 3, 19, 34).getTime();
  expect(troubleText("refused", until)).toBe(
    "The server didn't take all pictures. The rest is still on this phone. Try again later, before Sunday 3 January, 19:34.",
  );
  expect(troubleText("full", until)).toContain("no room");
});
