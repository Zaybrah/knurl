/** Degrees, from -180 up to 180. */
const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/**
 * A board that hangs more slanted than this in the picture (degrees) can have the wrong number for the 20. Lower stops
 * more of the wrong ones on a phone on its side, and more phones that only lean a little.
 */
const MOST_SLANTED = 12;
/** The picture is turned until the 20 would be this many degrees from the top. Then the same with the picture upside down. */
const UP = [-35, 0, 35];
/** Less than half a number, with room for what the points tremble. */
const SAME_WITHIN = 6;

/** What the second model found in one look: null without a board. */
export interface TurnedLook {
  /** How far the 20 is from the top of the picture that it looked at, in degrees. */
  slant: number;
  /** How sure it is of the four points together: their mean. */
  sure: number;
}

/**
 * Why it doesn't agree. "slanted": the board hangs too slanted to look at all. "another": it found another 20, or no board.
 * "steady": it finds one and the same 20 with the picture upside down, or "surer": it is surer there. Then the picture was
 * probably upside down already.
 */
export type TwentyDoubt = "slanted" | "another" | "steady" | "surer";

/** Whether a second model takes the same number for the 20: see checkTwenty(). */
export interface TwentyCheck {
  /** How far the 20 is from the top of the picture, in degrees. */
  slant: number;
  /**
   * The same in each look of the second model, in the picture as it was: about equal to `slant` when it is the same number.
   * Null when it found no board. It stops as soon as the answer is known, so there are at most six.
   */
  turned: (number | null)[];
  /** How sure it was in each of them. */
  sure: (number | null)[];
  agrees: boolean;
  why?: TwentyDoubt;
}

export const isTooSlanted = (slant: number): boolean => Math.abs(slant) > MOST_SLANTED;

/**
 * Whether the 20 that the first model found is the real one, according to a second model that has learned to read the
 * numbers. `look`: what that one finds in the same picture, turned by so many degrees clockwise.
 *
 * The first model goes for wires near the top, so it can't check itself. Measured on ten boards that weren't used to choose
 * this: no wrong 20 in 2,984 looks, against 131 when the first model looked again itself.
 */
export async function secondOpinion(
  slant: number,
  look: (turn: number) => Promise<TurnedLook | null>,
): Promise<TwentyCheck> {
  const turned: (number | null)[] = [];
  const sure: (number | null)[] = [];
  const no = (why: TwentyDoubt): TwentyCheck => ({ slant, turned, sure, agrees: false, why });
  if (isTooSlanted(slant)) return no("slanted");
  const looks = async (half: 0 | 180, goesOn: (twenty: number | null) => boolean) => {
    const found: { twenty: number; sure: number }[] = [];
    for (const to of UP) {
      const turn = half + to - slant;
      const seen = await look(turn);
      const twenty = seen && wrap(seen.slant - turn);
      turned.push(twenty);
      sure.push(seen?.sure ?? null);
      if (seen) found.push({ twenty: twenty!, sure: seen.sure });
      if (!goesOn(twenty)) return null;
    }
    return found;
  };
  const up = await looks(0, (twenty) => twenty !== null && Math.abs(wrap(twenty - slant)) <= SAME_WITHIN);
  if (!up) return no("another");
  const down = (await looks(180, () => true))!;
  if (
    down.length === UP.length &&
    down.every((a) => down.every((b) => Math.abs(wrap(a.twenty - b.twenty)) <= SAME_WITHIN))
  )
    return no("steady");
  const least = (all: { sure: number }[]) => Math.min(...all.map((a) => a.sure));
  if (down.length > 0 && least(down) > least(up)) return no("surer");
  return { slant, turned, sure, agrees: true };
}
