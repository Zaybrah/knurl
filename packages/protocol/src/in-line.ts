import type { FrameDart, PhonePlace } from "./detector-types";

/** Distances are in mm, angles in degrees, times in ms. */
export const IN_LINE = {
  /** The switch. False: for everybody, two tips that come into view together are judged as if this weren't here. */
  on: true,
  /** So far from the surer one, and this close to its line, a tip can be that dart's barrel, or what the model sees past its point. */
  from: 6,
  to: 35,
  within: 20,
  /** What is 60 mm along a dart has to shift at least this much over the board. Straight in front there is no line to go by. */
  least: 30,
  /** It counts when it is so sure on average, */
  fair: 0.65,
  /** or so sure once. */
  sure: 0.8,
  /** The surer one was out of view for this long, with the board in view: it leaves nothing out any more. */
  left: 2000,
};

/** Darts hang a little, with the flight up. */
const HANGS = (12 * Math.PI) / 180;
const ALONG = 60;

/** How far something 60 mm along a dart seems to lie from its point, going by the board behind it. */
export function shiftOf(phone: PhonePlace, { boardX, boardY }: Pick<FrameDart, "boardX" | "boardY">) {
  const up = -boardY + ALONG * Math.sin(HANGS);
  const far = phone.z / (phone.z - ALONG * Math.cos(HANGS));
  return {
    x: phone.x + (boardX - phone.x) * far - boardX,
    y: -(phone.y + (up - phone.y) * far) - boardY,
  };
}

/** Whether `b` lies on the line that the dart at `a` makes in the picture: behind its point or past it. */
function isOnLineOf(phone: PhonePlace, a: FrameDart, b: FrameDart, limits: typeof IN_LINE): boolean {
  const shift = shiftOf(phone, a);
  const [dx, dy] = [b.boardX - a.boardX, b.boardY - a.boardY];
  const [size, away] = [Math.hypot(shift.x, shift.y), Math.hypot(dx, dy)];
  if (size < limits.least || away < limits.from || away > limits.to) return false;
  return (shift.x * dx + shift.y * dy) / (size * away) >= Math.cos((limits.within * Math.PI) / 180);
}

/** Whether these two can be one dart, seen twice. False when nobody knows where the phone is. */
export const areInLine = (phone: PhonePlace | null, a: FrameDart, b: FrameDart, limits = IN_LINE): boolean =>
  limits.on && phone !== null && (isOnLineOf(phone, a, b, limits) || isOnLineOf(phone, b, a, limits));
