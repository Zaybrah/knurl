import {
  applyHomography,
  BOARD,
  boardView,
  CALIBRATION_MM,
  homography,
  type Crop,
  type Point,
} from "@knurl/detector-onnx";
import { BOARD_PICTURE_BYTES, BOARD_PICTURE_SIDE } from "@knurl/protocol/board-session";
import { polar } from "@knurl/rules";
import type { FrameSize } from "../cameraPicture";
import { NEEDS } from "../cameraTest";

/** The double ring is this part of a photo's square: then the whole surround is in it. */
export const RING_IN_PHOTO = 0.46;
/** Nearly from the front, and for the photos from the side this is too little. */
const FRONT_DEG = 20;
/** The model looks at a small copy of a photo. */
const LOOKS_AT = 1440;

export interface RingIn {
  /** Its longest and its shortest side, in the camera's own pixels. */
  long: number;
  short: number;
  /** From straight in front. */
  degrees: number;
  /** It sticks out of the picture. */
  isCut: boolean;
}
export function ringIn(calibration: readonly Point[], frame: FrameSize): RingIn | null {
  const view = boardView([...calibration], frame.width, frame.height);
  const h = homography(CALIBRATION_MM, [...calibration]);
  if (!view || !h) return null;
  const ring = Array.from({ length: 36 }, (_, i) => applyHomography(h, polar(i * 10, BOARD.doubleOuter)));
  const [xs, ys] = [ring.map((p) => p.x), ring.map((p) => p.y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return {
    long: Math.max(right - left, bottom - top),
    short: Math.min(right - left, bottom - top),
    degrees: (Math.acos(Math.min(1, view.oval)) * 180) / Math.PI,
    isCut: left < 0 || top < 0 || right > frame.width || bottom > frame.height,
  };
}

/** What could be better about a photo of the empty board, or null. It never stops somebody. */
export function photoAdvice({
  nth,
  darts,
  calibration,
  frame,
}: {
  nth: number;
  darts: number;
  calibration: readonly Point[];
  frame: FrameSize;
}): string | null {
  const ring = ringIn(calibration, frame);
  if (!ring) return null;
  if (darts > 0) return "There's still a dart in it.";
  if (ring.isCut) return "A part of the board is missing.";
  if (nth > 1 && ring.degrees < FRONT_DEG) return "This is nearly from the front. Can you stand further to the side?";
  return ring.long < NEEDS.photo ? tooSmall(frame) : null;
}

/** The whole surround has to be in it. So in a small photo the board can't be large enough, however close somebody stands. */
export function tooSmall(frame: FrameSize): string {
  return Math.min(frame.width, frame.height) * RING_IN_PHOTO < NEEDS.photo
    ? `This photo is too small to see the board sharply: ${frame.width} x ${frame.height} pixels. Take it with the phone's own camera, without zoom. It's still useful.`
    : "The board is small. Can you stand closer?";
}

/**
 * Reads a photo, whatever size it has, as far as this browser knows its kind. It stays packed: one of 48 megapixels takes
 * 190 MB otherwise, and the browser only unpacks it to draw a piece.
 */
export async function readPhoto(file: Blob): Promise<{ photo: HTMLImageElement; size: FrameSize; close: () => void }> {
  const photo = new Image();
  const url = URL.createObjectURL(file);
  const close = () => {
    photo.src = "";
    URL.revokeObjectURL(url);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      photo.onload = () => resolve();
      photo.onerror = () => reject(new Error("not a photo"));
      photo.src = url;
    });
    // As it's shown: a phone that was turned says so in the file.
    const size = { width: photo.naturalWidth, height: photo.naturalHeight };
    if (!size.width || !size.height) throw new Error("not a photo");
    return { photo, size, close };
  } catch (e) {
    close();
    throw e;
  }
}

/** A small copy for the model. */
export function copyOf(photo: HTMLImageElement, { width, height }: FrameSize): HTMLCanvasElement {
  const scale = Math.min(1, LOOKS_AT / Math.min(width, height));
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [Math.round(width * scale), Math.round(height * scale)];
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas for a photo");
  context.imageSmoothingQuality = "high";
  context.drawImage(photo, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** As many pixels as the camera gave, up to what the server takes. */
export const sideOf = (square: Crop): number => Math.min(BOARD_PICTURE_SIDE, Math.floor(square.size));
/** Where a point of the whole picture is in the one that is cut out. */
export function inCut<P extends Point>(p: P, square: Crop): P {
  const scale = sideOf(square) / square.size;
  const round = (n: number) => Math.round(n * 10) / 10;
  return { ...p, x: round((p.x - square.x) * scale), y: round((p.y - square.y) * scale) };
}

export function cut(from: CanvasImageSource, square: Crop, to: HTMLCanvasElement): HTMLCanvasElement {
  const side = sideOf(square);
  if (to.width !== side || to.height !== side) to.width = to.height = side;
  const context = to.getContext("2d");
  if (!context) throw new Error("No canvas for a picture of the board");
  context.imageSmoothingQuality = "high";
  context.drawImage(from, square.x, square.y, square.size, square.size, 0, 0, side, side);
  return to;
}

/** A new file with only what is drawn: nothing of the place or the time that a phone puts in a photo. */
export async function jpegOf(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  for (const quality of [0.92, 0.85, 0.75, 0.6]) {
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (!blob) break;
    if (blob.size <= BOARD_PICTURE_BYTES) return blob.arrayBuffer();
  }
  throw new Error("A picture of the board couldn't be made");
}
