import type { DetectionResult, Point } from "@knurl/detector-onnx";
import type { Segment } from "@knurl/rules";

/** A dart that was really thrown. */
export interface Thrown {
  segment: Segment;
  /** What it can be as well, when nobody can tell from the picture. That counts as right too. */
  or: Segment[];
  /** Its tip: in pixels of the picture when somebody marked it there, or in mm on the board as the score has it. */
  place: { px: Point } | { mm: Point };
  /** A person noted that the tip can't be seen in the picture. */
  hidden: boolean;
}

export interface Picture {
  file: string;
  sha256: string;
  /** The real place of the four calibration points in pixels, in the order of CALIBRATION_MM. Null when nobody marked it. */
  board: Point[] | null;
  /** How many darts of the turn were in the board. */
  shows: number;
}

/** A photo is a turn with one picture. A recorded evening has more for each turn, in the order in which they were taken. */
export interface Turn {
  id: string;
  pictures: Picture[];
  thrown: Thrown[];
}

export interface Source {
  name: string;
  /** The models learned from photos of this same board, so the figures come out too high. */
  boardIsKnown: boolean;
  turns: Turn[];
  /** The SHA-256 of all pictures and what was thrown: two results are about the same only when this is equal. */
  fingerprint: string;
}

export interface Tip {
  /** In pixels of the picture. */
  x: number;
  y: number;
  /** In mm, by the board that the model found. */
  boardX: number;
  boardY: number;
  segment: Segment;
  confidence: number;
  /** Sure enough for the detector to give it as a dart. */
  isDart: boolean;
}

/** What a model saw in one picture. This is saved, so a new way of counting doesn't need the model again. */
export interface Seen {
  /** What ran the model: they can differ a little. */
  backend: "webgpu" | "wasm";
  boardFound: boolean;
  calibration: Point[];
  tips: Tip[];
}

export function seenFrom(
  r: Pick<DetectionResult, "backend" | "boardFound" | "calibration" | "darts" | "others">,
): Seen {
  const tips = (darts: DetectionResult["darts"], isDart: boolean): Tip[] =>
    darts.map(({ x, y, boardX, boardY, segment, confidence }) => ({
      ...{ x, y, boardX, boardY },
      ...{ segment, confidence, isDart },
    }));
  return {
    backend: r.backend as Seen["backend"],
    boardFound: r.boardFound,
    calibration: r.calibration.map(({ x, y }) => ({ x, y })),
    tips: [...tips(r.darts, true), ...tips(r.others, false)],
  };
}
