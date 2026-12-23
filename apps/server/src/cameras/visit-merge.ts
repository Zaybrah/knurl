import { DARTS_PER_TURN, type Dart } from "@knurl/rules";
import { BURST_MS, ONE_EACH_MM, type MergeRules } from "./rules";
import { areNeighbours, gapMm, type Sighting } from "./sighting";

/** Two cameras' readings of one dart are at most this far apart, unless one of them has the wrong spot. */
export const MATCH_MM = 15;
/** A finger is less exact: a tapped dart in the same segment may be this far from where a camera sees it. */
export const TAP_MATCH_MM = 25;
/** A camera may change a dart this long after it was first counted; from then on only people can. */
export const SETTLE_MS = 2000;
/** More than a camera can see in a visit, and more cameras than a room holds: these keep the pairing cheap. */
const MAX_SIGHTINGS_PER_CAMERA = 6;
const MAX_CAMERAS = 32;

/** What a report does to the visit's darts, to apply in order. */
export type Change = { type: "add"; dart: Sighting } | { type: "replace"; index: number; dart: Sighting };

export interface MergeResult {
  changes: Change[];
  /**
   * `merged`: a dart that is already known. `held`: not counted, unless another camera reports it too.
   * `late`: a new dart that can't be added any more.
   */
  outcome: "counted" | "merged" | "held" | "late";
}

/** Why a dart isn't counted: only one camera saw it, it is taken for another dart, or the visit is full. */
export type HeldReason = "unconfirmed" | "one-each" | "full";

export interface ReportOptions {
  /** Whether another camera can see the board now, so could confirm this dart. */
  othersWatching: boolean;
  /** Whether the visit can take another dart (not bust, won or complete). */
  open?: boolean;
  /** Only match it with a known dart: never add one. */
  confirmOnly?: boolean;
}

/** A dart on the board as far as the cameras can tell, and which of each camera's sightings it is. */
interface Track {
  /** As it is in the score. */
  dart: Omit<Sighting, "at">;
  /** Where a camera saw it; null for a dart only entered by hand. */
  seen: Sighting | null;
  by: Map<string, number>;
}

/** A dart in the score. The object stays the same when its dart changes, so held darts can point to it. */
interface Counted extends Track {
  /** When it was first counted: a change doesn't start the time again. */
  since: number;
  /** Tapped or corrected by a person: cameras never change it. */
  byHand?: boolean;
}

interface Held extends Track {
  seen: Sighting;
  reason: HeldReason;
  /** With reason "one-each": the dart it is taken for. */
  sameAs?: Counted;
}

/**
 * Turns the reports of any number of cameras into the darts of one visit, each counted once. Two darts can be
 * closer together than two cameras' readings of one dart, so distance alone can't tell them apart: each
 * camera's sightings are paired one to one with the darts, and only one that is left over is a new dart.
 * What people do goes before what cameras say. No clocks, no I/O.
 */
export class VisitMerge {
  /** Every sighting belongs to exactly one dart below, so a camera's earlier darts are never new again. */
  private readonly sightings = new Map<string, Sighting[]>();
  /** The darts in the score, in the order of the visit. */
  private readonly counted: Counted[] = [];
  private held: Held[] = [];
  /** Darts a person took out of the score. A camera that reports one later doesn't bring it back. */
  private readonly removed: Track[] = [];

  constructor(private readonly rules: MergeRules) {}

  get darts(): readonly Omit<Sighting, "at">[] {
    return this.counted.map((t) => t.dart);
  }

  /** Darts reported but not counted. */
  get heldDarts(): readonly { dart: Sighting; reason: HeldReason }[] {
    return this.held.map(({ seen, reason }) => ({ dart: seen, reason }));
  }

  /** A person entered a dart. It may be one that was held: then that one is settled. */
  tapped(dart: Dart): void {
    const held = this.takeHeld(dart);
    this.counted.push({
      dart,
      seen: held?.seen ?? null,
      by: held?.by ?? new Map<string, number>(),
      since: 0,
      byHand: true,
    });
  }

  /** A person changed a dart. Cameras are still matched to where they saw it, so they don't add it again. */
  corrected(index: number, dart: Dart): void {
    const track = this.counted[index];
    if (!track) return;
    // Corrected to a dart that was held: the wrong reading is gone, and the held one is this dart.
    const held = this.takeHeld(dart);
    if (held) {
      this.removed.push({ dart: track.dart, seen: track.seen, by: track.by });
      track.seen = held.seen;
      track.by = held.by;
    }
    track.dart = dart;
    track.byHand = true;
  }

  /** A person took back the last dart. */
  undoLast(): void {
    const track = this.counted.pop();
    if (track) this.remove(track);
  }

  /** Brings this in line with the visit as it is in the game, after anything that could make them differ. */
  align(darts: readonly Dart[]): void {
    while (this.counted.length > darts.length) this.undoLast();
    darts.forEach((dart, i) => {
      const track = this.counted[i];
      if (track && track.dart.segment !== dart.segment) this.corrected(i, dart);
      if (!track) this.counted.push({ dart, seen: { ...dart, at: 0 }, by: new Map(), since: 0 });
    });
  }

  /** Remembers a dart that left the score, unless it was a tap that no camera has seen. */
  private remove(track: Counted): void {
    if (track.seen || track.by.size > 0) this.removed.push(track);
    this.removed.push(...this.held.filter((h) => h.sameAs === track));
    this.held = this.held.filter((h) => h.sameAs !== track);
  }

  private takeHeld(dart: Dart): Held | undefined {
    const fits = this.held
      .filter((h) => h.seen.segment === dart.segment && (gapMm(h.seen, dart) ?? 0) <= TAP_MATCH_MM)
      .sort((a, b) => (gapMm(a.seen, dart) ?? 0) - (gapMm(b.seen, dart) ?? 0));
    this.held = this.held.filter((h) => h !== fits[0]);
    return fits[0];
  }

  report(camera: string, sighting: Sighting, options: ReportOptions): MergeResult {
    const mine = this.sightings.get(camera) ?? [];
    if (mine.length >= MAX_SIGHTINGS_PER_CAMERA || (mine.length === 0 && this.sightings.size >= MAX_CAMERAS)) {
      return { changes: [], outcome: "late" };
    }
    mine.push(sighting);
    this.sightings.set(camera, mine);

    const extra = this.pair(camera);
    const changes: Change[] = [];
    if (extra !== null) {
      const added = options.confirmOnly ? null : this.addTrack(camera, extra, sighting.at, options);
      if (!added) {
        mine.pop();
        this.pair(camera);
        return { changes, outcome: "late" };
      }
      changes.push(...added);
      // Another camera's sighting may fit this dart better than the one it was paired with.
      for (const other of this.sightings.keys()) if (other !== camera) this.pair(other);
    }
    changes.push(...this.settleHeld(sighting.at, options.open ?? true));
    if (changes.length > 0) return { changes, outcome: "counted" };
    const i = mine.indexOf(sighting);
    const waits = this.held.some((t) => t.reason !== "one-each" && t.by.get(camera) === i);
    return { changes, outcome: waits ? "held" : "merged" };
  }

  /**
   * A sighting that fits no known dart: count it, hold it, or take it for a dart another camera reported. Null
   * when the visit ended before three darts (bust or won), so another dart means nothing.
   */
  private addTrack(camera: string, index: number, now: number, options: ReportOptions): Change[] | null {
    const { othersWatching, open = true } = options;
    const mine = this.sightings.get(camera)!;
    const dart = mine[index]!;
    const track = { dart, seen: dart, by: new Map([[camera, index]]) };

    const twin = this.rules.oneEach ? this.twinOf(camera, dart) : undefined;
    if (twin && this.removed.includes(twin)) {
      this.removed.push(track);
      return [];
    }
    const place = this.counted.find((c) => c === twin);
    if (place) {
      const held: Held = { ...track, reason: "one-each", sameAs: place };
      this.held.push(held);
      return stronger(dart, place.seen!) && canChange(place, now) ? [this.swap(held, place)] : [];
    }
    // The other one was held: two cameras report a dart here, so there is one.
    if (twin && open && this.counted.length < DARTS_PER_TURN) {
      const other = this.held.find((h) => h === twin)!;
      const best = stronger(dart, other.seen) ? track : other;
      const winner: Counted = { dart: best.seen, seen: best.seen, by: best.by, since: now };
      this.held = this.held.filter((h) => h !== other);
      this.held.push({ ...(best === track ? other : track), reason: "one-each", sameAs: winner });
      this.counted.push(winner);
      return [{ type: "add", dart: best.seen }];
    }

    if (!open && this.counted.length < DARTS_PER_TURN) return null;
    const count =
      !othersWatching || this.rules.countUnconfirmed({ sighting: dart, sameCamera: mine.filter((s) => s !== dart) });
    if (count && this.counted.length < DARTS_PER_TURN) {
      this.counted.push({ ...track, since: now });
      return [{ type: "add", dart }];
    }
    this.held.push({ ...track, reason: count ? "full" : "unconfirmed" });
    return [];
  }

  /** Puts a held dart in the place of a counted one, which is then held. */
  private swap(held: Held, place: Counted): Change {
    const { dart, seen, by } = held;
    Object.assign(held, { dart: place.dart, seen: place.seen, by: place.by });
    Object.assign(place, { dart, seen, by });
    return { type: "replace", index: this.counted.indexOf(place), dart: seen };
  }

  /**
   * The dart another camera reported at about the same time and a bit too far away to match, if that is the
   * only new dart each of the two reported then.
   */
  private twinOf(camera: string, dart: Sighting): Track | undefined {
    const together = (a: Sighting, b: Sighting) => Math.abs(a.at - b.at) <= SETTLE_MS;
    const onlyOne = (c: string, s: Sighting) => this.sightings.get(c)!.every((o) => o === s || !together(o, s));
    if (!onlyOne(camera, dart)) return undefined;
    const waiting = this.held.filter((h) => h.reason === "unconfirmed");
    return [...this.counted, ...waiting, ...this.removed].find((t) => {
      if (!t.seen || t.by.size !== 1 || !together(t.seen, dart)) return false;
      const mm = gapMm(t.seen, dart);
      if (mm === null || mm > ONE_EACH_MM) return false;
      const [other, i] = t.by.entries().next().value!;
      return onlyOne(other, this.sightings.get(other)![i]!);
    });
  }

  /** Pairs a camera's sightings with the darts again. Returns the index of the one left over, or null. */
  private pair(camera: string): number | null {
    const tracks: Track[] = [...this.counted, ...this.held, ...this.removed];
    const mine = this.sightings.get(camera)!;
    const trackOf = pairSightings(
      mine,
      tracks.map((t) => ({ track: t, required: t.by.size === 1 && t.by.has(camera) })),
    );
    for (const t of tracks) t.by.delete(camera);
    trackOf.forEach((t, i) => {
      if (t < 0) return;
      tracks[t]!.by.set(camera, i);
      tracks[t]!.seen ??= mine[i]!;
    });
    const extra = trackOf.indexOf(-1);
    return extra < 0 ? null : extra;
  }

  /** Looks at the held darts again, now that a camera has reported something. */
  private settleHeld(now: number, open: boolean): Change[] {
    const changes: Change[] = [];
    for (const track of [...this.held]) {
      const same = track.sameAs;
      let place: Counted | undefined;
      if (same) {
        // One camera has both, so they are two darts. Otherwise a third camera decides which of the two is right.
        const two = [...track.by.keys()].some((c) => same.by.has(c)) || (track.by.size > 1 && same.by.size > 1);
        if (!two && (track.by.size < 2 || !canChange(same, now))) continue;
        if (!two) place = same;
      } else {
        if (track.by.size < 2) continue;
        // One camera reported both at once and the other confirms only this one: that is the dart that landed.
        place = this.counted.find((c) => canChange(c, now) && this.cameWith(c, track));
      }
      if (place) {
        changes.push(this.swap(track, place));
      } else if (open && this.counted.length < DARTS_PER_TURN) {
        this.held = this.held.filter((h) => h !== track);
        this.counted.push({ dart: track.seen, seen: track.seen, by: track.by, since: now });
        changes.push({ type: "add", dart: track.seen });
      }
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

const canChange = (t: Counted, now: number) => !t.byHand && now - t.since <= SETTLE_MS;
const stronger = (a: Sighting, b: Sighting) => (a.confidence ?? 1) > (b.confidence ?? 1);

/** How far a sighting is from a dart, in mm, or null when it can't be that dart. */
function fitMm(s: Sighting, t: Track & { byHand?: boolean }): number | null {
  const mm = t.seen && gapMm(s, t.seen);
  if (typeof mm === "number" && mm <= MATCH_MM) return mm;
  if (t.byHand && s.segment === t.dart.segment) {
    const tap = gapMm(s, t.dart) ?? TAP_MATCH_MM;
    if (tap <= TAP_MATCH_MM) return tap;
  }
  // Without a position there is only the segment to go by, or a neighbour when the dart is next to a wire.
  if (!t.seen || mm !== null) return null;
  if (s.segment === t.seen.segment) return MATCH_MM;
  return areNeighbours(s.segment, t.seen.segment) ? MATCH_MM + 1 : null;
}

/**
 * Pairs one camera's sightings with darts, one to one: as many as possible, then with the smallest total
 * distance. A required dart (one only this camera has seen) always keeps a sighting. Returns the dart for each
 * sighting, or -1.
 */
function pairSightings(sightings: readonly Sighting[], darts: { track: Track; required: boolean }[]): number[] {
  type Pairing = { mm: number; dartOf: number[] };
  // The best pairing per set of used sightings (a bit mask), adding one dart at a time.
  let best: (Pairing | undefined)[] = [{ mm: 0, dartOf: sightings.map(() => -1) }];
  darts.forEach(({ track, required }, d) => {
    const next: (Pairing | undefined)[] = required ? [] : [...best];
    best.forEach((p, used) => {
      if (!p) return;
      sightings.forEach((s, i) => {
        const mm = used & (1 << i) ? null : fitMm(s, track);
        if (mm === null) return;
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
