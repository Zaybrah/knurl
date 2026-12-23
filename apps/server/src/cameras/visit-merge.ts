import { DARTS_PER_TURN } from "@knurl/rules";
import { BURST_MS, ONE_EACH_MM, type MergeRules } from "./rules";
import { gapMm, type Sighting } from "./sighting";

/** Two cameras' readings of one dart are at most this far apart, unless one of them has the wrong spot. */
export const MATCH_MM = 15;
/** A camera may still change a dart this long after it was counted. */
export const SETTLE_MS = 2000;
/** More than a camera can see in a visit; keeps the pairing cheap whatever a client sends. */
const MAX_SIGHTINGS_PER_CAMERA = 6;

/** What a report does to the visit's darts, to apply in order. */
export type Change = { type: "add"; dart: Sighting } | { type: "replace"; index: number; dart: Sighting };

export interface MergeResult {
  changes: Change[];
  /** `merged`: a dart that was already counted. `held`: not counted, unless another camera reports it too. */
  outcome: "counted" | "merged" | "held";
}

/** Why a dart isn't counted: only one camera saw it, it is taken for another dart, or the visit is full. */
export type HeldReason = "unconfirmed" | "one-each" | "full";

/** A dart on the board as far as the cameras can tell, and which of each camera's sightings it is. */
interface Track {
  dart: Sighting;
  by: Map<string, number>;
  countedAt: number;
}

interface HeldTrack extends Track {
  reason: HeldReason;
  /** With reason "one-each": the dart it is taken for. */
  sameAs?: Track;
}

/**
 * Turns the reports of any number of cameras into the darts of one visit, each counted once. Two darts can be
 * closer together than two cameras' readings of one dart, so distance alone can't tell them apart: each
 * camera's sightings are paired one to one with the darts, and only one that is left over is a new dart.
 * No clocks, no I/O.
 */
export class VisitMerge {
  private readonly sightings = new Map<string, Sighting[]>();
  /** The counted darts, in the order of the visit. */
  private readonly counted: Track[] = [];
  private held: HeldTrack[] = [];

  constructor(private readonly rules: MergeRules) {}

  get darts(): readonly Sighting[] {
    return this.counted.map((t) => t.dart);
  }

  /** Darts reported but not counted. */
  get heldDarts(): readonly { dart: Sighting; reason: HeldReason }[] {
    return this.held.map(({ dart, reason }) => ({ dart, reason }));
  }

  /** @param othersWatching Whether another camera can see the board now, so could confirm this dart. */
  report(camera: string, sighting: Sighting, othersWatching: boolean): MergeResult {
    const mine = this.sightings.get(camera) ?? [];
    if (mine.length >= MAX_SIGHTINGS_PER_CAMERA) return { changes: [], outcome: "held" };
    mine.push(sighting);
    this.sightings.set(camera, mine);

    const extra = this.pair(camera);
    const changes: Change[] = [];
    if (extra !== null) {
      changes.push(...this.addTrack(camera, extra, sighting.at, othersWatching));
      // Another camera's sighting may fit this dart better than the one it was paired with.
      for (const other of this.sightings.keys()) if (other !== camera) this.pair(other);
    }
    changes.push(...this.settleHeld(sighting.at));
    if (changes.length > 0) return { changes, outcome: "counted" };
    const i = mine.indexOf(sighting);
    const waits = this.held.some((t) => t.reason !== "one-each" && t.by.get(camera) === i);
    return { changes, outcome: waits ? "held" : "merged" };
  }

  /** A sighting that fits no known dart: count it, hold it, or take it for a dart another camera reported. */
  private addTrack(camera: string, index: number, now: number, othersWatching: boolean): Change[] {
    const mine = this.sightings.get(camera)!;
    const dart = mine[index]!;
    const track: Track = { dart, by: new Map([[camera, index]]), countedAt: now };

    const twin = this.rules.oneEach ? this.twinOf(camera, dart) : undefined;
    if (twin) {
      const at = this.counted.indexOf(twin);
      if (at >= 0) {
        if (!stronger(dart, twin.dart)) {
          this.held.push({ ...track, reason: "one-each", sameAs: twin });
          return [];
        }
        this.counted[at] = track;
        this.held.push({ ...twin, reason: "one-each", sameAs: track });
        return [{ type: "replace", index: at, dart }];
      }
      // The other one was held: two cameras report a dart here, so there is one.
      if (this.counted.length < DARTS_PER_TURN) {
        this.held = this.held.filter((t) => t !== twin);
        const [best, other] = stronger(dart, twin.dart) ? [track, twin] : [{ ...twin, countedAt: now }, track];
        const winner: Track = { dart: best.dart, by: best.by, countedAt: now };
        this.counted.push(winner);
        this.held.push({ dart: other.dart, by: other.by, countedAt: now, reason: "one-each", sameAs: winner });
        return [{ type: "add", dart: winner.dart }];
      }
    }

    const count =
      !othersWatching || this.rules.countUnconfirmed({ sighting: dart, sameCamera: mine.filter((s) => s !== dart) });
    if (count && this.counted.length < DARTS_PER_TURN) {
      this.counted.push(track);
      return [{ type: "add", dart }];
    }
    this.held.push({ ...track, reason: count ? "full" : "unconfirmed" });
    return [];
  }

  /**
   * The dart another camera reported at about the same time and a bit too far away to match, if that is the
   * only new dart each of the two reported then.
   */
  private twinOf(camera: string, dart: Sighting): Track | undefined {
    const together = (a: Sighting, b: Sighting) => Math.abs(a.at - b.at) <= SETTLE_MS;
    const onlyOne = (c: string, s: Sighting) => this.sightings.get(c)!.every((o) => o === s || !together(o, s));
    if (!onlyOne(camera, dart)) return undefined;
    return [...this.counted, ...this.held.filter((t) => t.reason === "unconfirmed")].find((t) => {
      if (t.by.size !== 1 || gapMm(t.dart, dart) > ONE_EACH_MM || !together(t.dart, dart)) return false;
      const [other, i] = t.by.entries().next().value!;
      return onlyOne(other, this.sightings.get(other)![i]!);
    });
  }

  /** Pairs a camera's sightings with the darts again. Returns the index of the one left over, or null. */
  private pair(camera: string): number | null {
    const tracks: Track[] = [...this.counted, ...this.held];
    const mine = this.sightings.get(camera)!;
    const trackOf = pairSightings(
      mine,
      tracks.map((t) => ({ dart: t.dart, required: t.by.size === 1 && t.by.has(camera) })),
    );
    for (const t of tracks) t.by.delete(camera);
    trackOf.forEach((t, i) => {
      if (t >= 0) tracks[t]!.by.set(camera, i);
    });
    const extra = trackOf.indexOf(-1);
    return extra < 0 ? null : extra;
  }

  /** Looks at the held darts again, now that a camera has reported something. */
  private settleHeld(now: number): Change[] {
    const changes: Change[] = [];
    const add = (track: HeldTrack) => {
      if (this.counted.length >= DARTS_PER_TURN) return;
      this.held = this.held.filter((t) => t !== track);
      this.counted.push({ dart: track.dart, by: track.by, countedAt: now });
      changes.push({ type: "add", dart: track.dart });
    };
    const swap = (track: HeldTrack, index: number, reason: HeldReason) => {
      const loser = this.counted[index]!;
      const winner: Track = { dart: track.dart, by: track.by, countedAt: now };
      this.counted[index] = winner;
      this.held = this.held.filter((t) => t !== track);
      this.held.push({ ...loser, reason, ...(reason === "one-each" && { sameAs: winner }) });
      changes.push({ type: "replace", index, dart: track.dart });
    };
    for (const track of [...this.held]) {
      const twin = track.sameAs ? this.counted.indexOf(track.sameAs) : -1;
      if (twin >= 0) {
        const other = this.counted[twin]!;
        // One camera has both, so they are two darts. A third camera decides which of the two is right.
        if ([...track.by.keys()].some((c) => other.by.has(c))) add(track);
        else if (track.by.size > 1 && other.by.size === 1) swap(track, twin, "one-each");
        else if (track.by.size > 1) add(track);
        continue;
      }
      if (track.by.size < 2) continue;
      const doubtful = this.counted.findIndex((c) => this.cameWith(c, track) && now - c.countedAt <= SETTLE_MS);
      // One camera reported both at once and the other confirms only this one: that is the dart that landed.
      if (doubtful >= 0) swap(track, doubtful, "unconfirmed");
      else add(track);
    }
    return changes;
  }

  /** Whether a counted dart was seen by one camera only, which reported it together with the held one. */
  private cameWith(counted: Track, held: Track): boolean {
    if (counted.by.size !== 1) return false;
    const [camera, i] = counted.by.entries().next().value!;
    const j = held.by.get(camera);
    if (j === undefined) return false;
    const seen = this.sightings.get(camera)!;
    return Math.abs(seen[i]!.at - seen[j]!.at) <= BURST_MS;
  }
}

const stronger = (a: Sighting, b: Sighting) => (a.confidence ?? 1) > (b.confidence ?? 1);

/**
 * Pairs one camera's sightings with darts, one to one and within MATCH_MM: as many as possible, then with the
 * smallest total distance. A required dart (one only this camera has seen) always keeps a sighting. Returns
 * the dart for each sighting, or -1.
 */
function pairSightings(sightings: readonly Sighting[], darts: { dart: Sighting; required: boolean }[]): number[] {
  type Pairing = { mm: number; dartOf: number[] };
  // The best pairing per set of used sightings (a bit mask), adding one dart at a time.
  let best: (Pairing | undefined)[] = [{ mm: 0, dartOf: sightings.map(() => -1) }];
  darts.forEach(({ dart, required }, d) => {
    const next: (Pairing | undefined)[] = required ? [] : [...best];
    best.forEach((p, used) => {
      if (!p) return;
      sightings.forEach((s, i) => {
        const mm = gapMm(s, dart);
        if (used & (1 << i) || mm > MATCH_MM) return;
        const mask = used | (1 << i);
        if (p.mm + mm < (next[mask]?.mm ?? Infinity)) {
          next[mask] = { mm: p.mm + mm, dartOf: p.dartOf.map((x, k) => (k === i ? d : x)) };
        }
      });
    });
    best = next;
  });
  const paired = (p: Pairing) => p.dartOf.filter((d) => d >= 0).length;
  return best.reduce<Pairing>(
    (a, b) => (b && (paired(b) > paired(a) || (paired(b) === paired(a) && b.mm < a.mm)) ? b : a),
    { mm: Infinity, dartOf: sightings.map(() => -1) },
  ).dartOf;
}
