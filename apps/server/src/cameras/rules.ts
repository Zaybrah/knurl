import type { Sighting } from "./sighting";

/** A new dart that only one camera has reported, while another camera is watching the board too. */
export interface Unconfirmed {
  sighting: Sighting;
  /** What else this camera reported in this visit. */
  sameCamera: readonly Sighting[];
}

/** What to do with darts the cameras don't agree on. Everything open to change is in this file. */
export interface MergeRules {
  /** Whether to count an unconfirmed dart now. If not, it is held until another camera reports it too. */
  countUnconfirmed(dart: Unconfirmed): boolean;
  /**
   * When two cameras each report one new dart at about the same time, too far apart to match but closer than
   * ONE_EACH_MM: treat them as one dart, at the more confident reading, until a camera reports both.
   */
  oneEach: boolean;
}

/** Darts land one at a time, so a second new tip this soon after another is more likely a flight or barrel. */
export const BURST_MS = 1000;

/**
 * Measured with model 0.1.0 on the DeepDarts validation photos: 81% of the extra tips are below this
 * confidence, and 8% of the darts that just landed.
 */
export const WEAK_CONFIDENCE = 0.65;

/** A camera sometimes takes a point further up the dart for its tip, up to about this far away. */
export const ONE_EACH_MM = 30;

const inBurst = ({ sighting, sameCamera }: Unconfirmed) =>
  sameCamera.some((s) => Math.abs(s.at - sighting.at) <= BURST_MS);
/** A detector that gives no confidence is trusted. */
const isWeak = ({ sighting }: Unconfirmed) => (sighting.confidence ?? 1) < WEAK_CONFIDENCE;

/** `holdWeak` also holds real darts that no other camera can see, so it is off. */
export const mergeRules = (o: { holdBursts?: boolean; holdWeak?: boolean; oneEach?: boolean }): MergeRules => ({
  countUnconfirmed: (dart) => !(o.holdBursts && inBurst(dart)) && !(o.holdWeak && isWeak(dart)),
  oneEach: o.oneEach ?? false,
});

/** The rules in use; random-run.test.ts compares them with the others. */
export const RULES = mergeRules({ holdBursts: true, oneEach: true, holdWeak: false });
