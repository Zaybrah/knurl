import type { CalibrationPoint, Found } from "@knurl/detector-onnx";

/** What a phone and the computer that looks for it say to each other over their straight connection. */

/** Before the bytes of a picture: a square of so many pixels. */
export interface Still {
  is: "still";
  n: number;
  bytes: number;
  side: number;
}
export type FromPhone =
  | { is: "phone"; sum: string }
  /** Every second. The answer says that the computer is there, and how soon it answers. */
  | { is: "ping"; n: number }
  | Still;
export type FromComputer =
  | { is: "computer"; sum: string }
  /** `side`: the largest picture that its model can use. */
  | { is: "ready"; model: string; side: number }
  | { is: "pong"; n: number }
  /** Somebody pressed stop there, or its model stopped. */
  | { is: "stops" }
  /** In pixels of the picture, and in ms. */
  | ({ is: "found"; n: number; open: number; look: number } & Found);

const fingerprintOf = (sdp: string): string => {
  const found = /^a=fingerprint:(.+?)\s*$/m.exec(sdp)?.[1];
  if (!found) throw new Error("no fingerprint");
  return found.toUpperCase();
};
/**
 * Shows that `who` has the key of this pair, without sending it. The browsers check the fingerprints of both ends themselves, so
 * a sum is only right on this very connection: another device can't use one that it heard.
 */
export async function sumOf(
  who: "phone" | "computer",
  key: string,
  { offer, answer }: { offer: string; answer: string },
): Promise<string> {
  const text = [who, key, fingerprintOf(offer), fingerprintOf(answer)].join("|");
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(sum), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** As many as the detector can use, and a few more. */
const MOST_TIPS = 20;
/** A point can lie just outside the square. */
const OUTSIDE = 0.05;
/** What the computer says it found, when that can be so. */
export function checked({ calibration, tips }: { calibration?: unknown; tips?: unknown }, side: number): Found | null {
  const isPoint = (p: unknown): p is CalibrationPoint => {
    const { x, y, confidence } = (p ?? {}) as Partial<CalibrationPoint>;
    const isIn = (n: unknown) => typeof n === "number" && n >= -OUTSIDE * side && n <= (1 + OUTSIDE) * side;
    return isIn(x) && isIn(y) && typeof confidence === "number" && confidence >= 0 && confidence <= 1;
  };
  if (!Array.isArray(calibration) || calibration.length !== 4 || !calibration.every(isPoint)) return null;
  if (!Array.isArray(tips) || tips.length > MOST_TIPS || !tips.every(isPoint)) return null;
  const only = ({ x, y, confidence }: CalibrationPoint) => ({ x, y, confidence });
  return { calibration: calibration.map(only), tips: tips.map(only) };
}
