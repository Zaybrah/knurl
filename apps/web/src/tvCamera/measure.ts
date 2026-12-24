/** What the video costs the camera model: how often it looks without video, with it, and without it again. */

const MINUTE = 60_000;
export const PLAN = [
  { video: false, ms: 5 * MINUTE },
  { video: true, ms: 10 * MINUTE },
  { video: false, ms: 5 * MINUTE },
] as const;
/** The lowest speed is over so long: that is what decides whether a dart is missed. */
const SPAN_MS = 5000;

export interface Part {
  video: boolean;
  ms: number;
  /** When the model looked, in ms since this part began. */
  looks: number[];
  /** How much of this part the picture was on the TV. */
  shownMs: number;
}

const perSecond = (looks: number, ms: number) => (ms > 0 ? (looks * 1000) / ms : 0);

/** The fewest looks a second over any five seconds, second by second. */
export function lowest({ looks, ms }: Pick<Part, "looks" | "ms">): number {
  let least = Infinity;
  for (let from = 0; from + SPAN_MS <= ms; from += 1000) {
    const n = looks.filter((t) => t >= from && t < from + SPAN_MS).length;
    least = Math.min(least, perSecond(n, SPAN_MS));
  }
  return least === Infinity ? perSecond(looks.length, ms) : least;
}

/** As text to copy. Nothing in it says where someone is: no address and no room. */
export function measured(parts: readonly Part[], browser: string): string {
  const one = (n: number) => n.toFixed(1);
  const lines = parts.map((part) => {
    const minutes = Array.from({ length: Math.ceil(part.ms / MINUTE) }, (_, i) => {
      const length = Math.min(MINUTE, part.ms - i * MINUTE);
      const n = part.looks.filter((t) => t >= i * MINUTE && t < (i + 1) * MINUTE).length;
      return one(perSecond(n, length));
    });
    const shown = part.video
      ? `, on the TV ${Math.round((100 * part.shownMs) / Math.max(1, part.ms))}% of the time`
      : "";
    return `${part.video ? "With video" : "Without video"}: ${one(perSecond(part.looks.length, part.ms))} looks a second, lowest ${one(lowest(part))}${shown}\n  each minute: ${minutes.join(" ")}`;
  });
  return ["Knurl: the camera with and without video", ...lines, `Browser: ${browser}`].join("\n");
}
