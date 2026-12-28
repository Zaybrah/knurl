/** A made-up board and darts for the tests: no pictures, only places. */
import { CALIBRATION_MM, type Point, segmentAt } from "@knurl/detector-onnx";
import { segmentCenter, type Segment } from "@knurl/rules";
import type { Picture, Seen, Source, Thrown, Tip, Turn } from "./format";

/** Where a place on the board is in the picture: straight in front of it, 1.4 pixels for each mm. */
export const inPicture = ({ x, y }: Point): Point => ({ x: 400 + 1.4 * x, y: 400 + 1.4 * y });

export const BOARD_POINTS = CALIBRATION_MM.map(inPicture);

/** So many mm to the right of the middle of a segment, and down. */
const place = (s: Segment, right = 0, down = 0): Point => {
  const { x, y } = segmentCenter(s);
  return { x: x + right, y: y + down };
};

export function tip(s: Segment, confidence = 0.9, right = 0, down = 0): Tip {
  const mm = place(s, right, down);
  return {
    ...inPicture(mm),
    ...{ boardX: mm.x, boardY: mm.y },
    ...{ segment: segmentAt(mm.x, mm.y), confidence, isDart: confidence >= 0.3 },
  };
}

export const sees = (...tips: Tip[]): Seen => ({
  ...{ backend: "webgpu", boardFound: true },
  ...{ calibration: BOARD_POINTS, tips },
});

export const NOTHING: Seen = { ...sees(), boardFound: false };

export const thrown = (s: Segment, more: Partial<Thrown> = {}): Thrown => ({
  ...{ segment: s, or: [], hidden: false },
  place: { px: inPicture(place(s)) },
  ...more,
});

export const picture = (id: string, more: Partial<Picture> = {}): Picture => ({
  ...{ file: `${id}.jpg`, sha256: `hash of ${id}`, board: null, shows: 3 },
  ...more,
});

export const turn = (id: string, ...darts: Thrown[]): Turn => ({
  id,
  pictures: [picture(id, { shows: darts.length })],
  thrown: darts,
});

export const source = (...turns: Turn[]): Source => ({
  ...{ name: "made-up", boardIsKnown: false, turns },
  fingerprint: turns.map((t) => t.id).join(),
});
