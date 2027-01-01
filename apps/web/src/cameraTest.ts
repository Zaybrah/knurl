/** What a phone's camera gives to a web page, in plain words. For /camera-test, which sends nothing. */
import type { PictureSize } from "./cameraSize";

/** Grey values of a square piece of the picture, row by row. */
export interface Piece {
  side: number;
  grey: Float32Array;
}

/** How much changes from one pixel to the next: the finest detail there is, and the camera's own noise. */
function fine({ side, grey }: Piece): number {
  let sum = 0;
  for (let y = 1; y < side - 1; y++)
    for (let x = 1; x < side - 1; x++) {
      const i = y * side + x;
      sum += (4 * grey[i]! - grey[i - 1]! - grey[i + 1]! - grey[i - side]! - grey[i + side]!) ** 2;
    }
  return sum / (side - 2) ** 2;
}

/** Less than this part of what is seen is the same in both pictures: then it's noise, or the phone moved. */
const SAME_PART = 0.15;
/**
 * The fine detail that is the same in two pictures just after each other. Noise is another one each time, so it doesn't
 * count as detail. Null when the two are too different to say.
 */
export function detail(a: Piece, b: Piece): number | null {
  const both = (fine(a) + fine(b)) / 2;
  const apart = fine({ side: a.side, grey: a.grey.map((v, i) => v - b.grey[i]!) });
  const same = both - apart / 2;
  return both > 0 && same >= SAME_PART * both ? Math.sqrt(same) : null;
}

/** From this on a larger picture really shows more, and isn't only the small one drawn larger. */
const SHARPER = 1.3;

export interface Found {
  /** With the size that the camera page asks for, and when it asks for 4K. Null: it didn't get one. */
  usual: PictureSize;
  large: PictureSize | null;
  /** How much more detail the large one has, or null when that couldn't be measured. */
  sharper: number | null;
}

/** At 1 metre the double ring is this part of the picture's short side, with the normal lens of a phone. */
const RING_AT_1M = 0.421;
/** So many pixels of the ring are needed for a turn, and for a photo of the empty board. */
export const NEEDS = { turn: 500, photo: 800 } as const;
/** From how far that works, in metres. */
export const reaches = ({ width, height }: Pick<PictureSize, "width" | "height">, pixels: number): number =>
  Math.floor((10 * RING_AT_1M * Math.min(width, height)) / pixels) / 10;

const shape = ({ width, height }: Pick<PictureSize, "width" | "height">) => `${width} x ${height}`;
const metres = (m: number) => (m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(1)} metres`);

/** The first line is what it comes down to. */
export function inWords({ usual, large, sharper }: Found): string[] {
  const isLarger = large !== null && large.width * large.height > 1.2 * usual.width * usual.height;
  const isSharper = isLarger && sharper !== null && sharper >= SHARPER;
  const is4K = isLarger && Math.max(large.width, large.height) >= 3800;
  const name = is4K ? "4K" : "a larger picture";
  const use = isSharper ? large : usual;
  return [
    !isLarger
      ? `This phone doesn't give a page more than ${shape(usual)}.`
      : isSharper
        ? `This phone gives a page ${name}, and it's sharper.`
        : sharper === null
          ? `This phone gives a page ${name}. Whether it's sharper couldn't be measured: hold the phone still and try again.`
          : `This phone gives a page ${name}, but it isn't sharper.`,
    `Usual picture: ${shape(usual)}. Largest: ${large ? shape(large) : "the phone refused"}.`,
    ...(isLarger && sharper !== null ? [`It shows ${sharper.toFixed(1)} times as much fine detail.`] : []),
    `In a board session, the phone can stand at most about ${metres(reaches(use, NEEDS.turn))} from the board.`,
  ];
}

export const photoInWords = (photo: Pick<PictureSize, "width" | "height">): string =>
  `A photo with the phone's own camera is ${shape(photo)}. For the photos of the empty board you can stand up to about ${metres(
    reaches(photo, NEEDS.photo),
  )} from it.`;
