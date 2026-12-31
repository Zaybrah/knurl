import { DARTS_PER_TURN, type Dart } from "@knurl/rules";
import { BURST_MS, ONE_EACH_MM, type MergeRules } from "./rules";
import { areNeighbours, combined, gapMm, stronger, type Sighting } from "./sighting";

/** Two cameras' readings of one dart are at most this far apart, unless one of them has the wrong spot. */
export const MATCH_MM = 15;
/**
 * How far a tapped dart may be from where a camera sees it. A finger is less exact than a camera, but a dart much further
 * away is another one, also in the same segment. People see in which segment a dart is, and a camera can read one next to
 * a wire on the other side of it: then it has to be closer. Chosen so that fewer darts count twice and no more real ones
 * are missed, see tapped-darts.test.ts.
 */
export const TAP_MATCH_MM = 20;
const TAP_ACROSS_MM = 9;
/** So much surer than something that was never a dart, and it is one: as on the camera page (see TurnTracker). */
const SURER = 0.1;
/** A camera may change a dart this long after it was first counted; from then on only people can. */
export const SETTLE_MS = 2000;
/** More than a camera can see in a visit, and more cameras than a room holds: these keep the pairing cheap. */
const MAX_SIGHTINGS_PER_CAMERA = 6;
const MAX_CAMERAS = 32;

/** When a dart was seen that the server only knows from the game: from before a restart, or a turn that came back. */
const RESTORED = 0;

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
  /** Which of the camera's visits this is: it saw an empty board before each new one. */
  visit?: number;
  /** Which dart of that visit this is for the camera (1 for the first), if it says so. */
  dart?: number;
  /** Whether the camera has the same name after a reconnect. */
  named?: boolean;
  /** Whether the visit can take another dart (not bust, won or complete). */
  open?: boolean;
  /** Only match it with a dart that is in the score or was taken out of it: never add one. */
  confirmOnly?: boolean;
}

/** A dart on the board as far as the cameras can tell. */
interface Track {
  /** As it is in the score. */
  dart: Omit<Sighting, "at">;
  /** Where a camera saw it; null for a dart only entered by hand. */
  seen: Sighting | null;
  /** Who reported it, by camera and visit (see keyOf), and how. */
  by: Map<string, Sighting>;
}

/** A dart in the score. The object stays the same when its dart changes, so held darts can point to it. */
interface Counted extends Track {
  /** When it was first counted: a change doesn't start the time again. */
  since: number;
  /** Tapped or corrected by a person: cameras never change it. */
  byHand?: boolean;
  /** Entered by a person, so perhaps before a camera reported it. */
  tapped?: boolean;
  /** No longer in the board: a camera has seen it empty since, or the turn was over and came back. */
  gone?: boolean;
}

interface Held extends Track {
  seen: Sighting;
  reason: HeldReason;
  /** With reason "one-each": the dart it is taken for. */
  sameAs?: Counted;
  /** The cameras agree that another dart landed instead of this one. */
  settled?: boolean;
}

interface Removed extends Track {
  /**
   * A dart that was counted twice, by these cameras and visits: the other one is still in the score. Only another
   * camera's report that is a bit later can be this one.
   */
  doubleBy?: string[];
  /** A person said that it was never a dart. So it is still there, whatever a camera thought in the meantime. */
  noDart?: boolean;
}

const keyOf = (camera: string, visit: number) => `${camera}/${visit}`;
const cameraOf = (key: string) => key.slice(0, key.lastIndexOf("/"));
const visitIn = (key: string) => Number(key.slice(key.lastIndexOf("/") + 1));
/** How many cameras reported it: one that saw it again in a later visit is still one. */
const camerasOf = (t: Track) => new Set([...t.by.keys()].map(cameraOf)).size;

/**
 * Turns the reports of any number of cameras into the darts of one visit, each counted once. Two darts can be
 * closer together than two cameras' readings of one dart, so distance alone can't tell them apart: each
 * camera's sightings are paired one to one with the darts, and only one that is left over is a new dart.
 * What people do goes before what cameras say. A camera that is alone gets the benefit of the doubt: see
 * mayBe. No clocks, no I/O.
 */
export class VisitMerge {
  /** Per camera and visit. Each sighting belongs to exactly one dart below, so it is never new again. */
  private readonly sightings = new Map<string, Sighting[]>();
  /** How many darts each reported here, also those that came too late. */
  private readonly reported = new Map<string, number>();
  /** The darts in the score, in the order of the visit. */
  private readonly counted: Counted[] = [];
  private held: Held[] = [];
  /** A person took a dart out of the score. */
  private undone = false;
  /** Darts a person took out of the score. A camera that reports one later doesn't bring it back. */
  private removed: Removed[] = [];

  constructor(private readonly rules: MergeRules) {}

  get darts(): readonly Omit<Sighting, "at">[] {
    return this.counted.map((t) => t.dart);
  }

  /** Darts reported but not counted. */
  get heldDarts(): readonly { dart: Sighting; reason: HeldReason }[] {
    return this.held.map(({ seen, reason }) => ({ dart: seen, reason }));
  }

  /** Whether a person tapped or corrected this dart of the score. */
  isByPerson(index: number): boolean {
    return this.counted[index]?.byHand ?? false;
  }

  /** Whether these are three darts that cameras counted, and no person has changed any of them. */
  get isFullByCameras(): boolean {
    return this.counted.length === DARTS_PER_TURN && this.isByCameras;
  }

  private get isByCameras(): boolean {
    return !this.undone && this.counted.every((c) => !c.byHand && c.by.size > 0);
  }

  /** Whether the cameras saw more darts than the three they counted, and no person has changed any of those. */
  get hasFourthDart(): boolean {
    return this.isByCameras && this.held.some((h) => h.reason === "full" && !h.settled);
  }

  /** Whether this fits any dart that was seen in this visit. */
  knows(sighting: Sighting): boolean {
    return [...this.counted, ...this.held, ...this.removed].some((t) => fitMm(sighting, t) !== null);
  }

  /** Whether this camera reported something here before this visit of its own: it saw an empty board since. */
  hasEarlierVisit(camera: string, visit: number): boolean {
    return [...this.reported.keys()].some((k) => cameraOf(k) === camera && visitIn(k) < visit);
  }

  /**
   * Whether all of these are darts of this visit, one to one, that this camera sees only now: a person tapped them, or
   * another camera saw them. Not after it saw an empty board: then they are new ones in the same places.
   */
  hasAll(camera: string, visit: number, sightings: readonly Sighting[]): boolean {
    if (this.hasEarlierVisit(camera, visit)) return false;
    const darts = [...this.counted, ...this.held.filter((h) => !h.sameAs)];
    const unseen = darts.filter((t) => !t.by.has(keyOf(camera, visit)));
    return !pairSightings(
      sightings,
      unseen.map((track) => ({ track, required: false })),
    ).includes(-1);
  }

  /** The other cameras that saw a dart here, and in which of their visits. */
  othersThatSaw(camera: string, sighting: Sighting): { camera: string; visit: number }[] {
    return this.counted
      .filter((t) => fitMm(sighting, t) !== null)
      .flatMap((t) => [...t.by.keys()].map((k) => ({ camera: cameraOf(k), visit: visitIn(k) })))
      .filter((other) => other.camera !== camera);
  }

  /** A person entered a dart. It may be one that was held: then that one is settled. */
  tapped(dart: Dart): void {
    const held = this.takeHeld(dart);
    this.counted.push({
      dart,
      seen: held?.seen ?? null,
      by: held?.by ?? new Map<string, Sighting>(),
      since: 0,
      byHand: true,
      tapped: true,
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
    this.undone = true;
  }

  /** A person says that this isn't a dart. The ones after it move up. */
  takenOut(index: number): void {
    const [track] = this.counted.splice(index, 1);
    const others = this.removed.length;
    if (track) this.remove(track);
    for (const r of this.removed.slice(others)) r.noDart = true;
    this.undone = true;
  }

  /**
   * Brings this in line with the visit as it is in the game, after anything that could make them differ.
   * `gone`: darts that are new here are from a turn that was over.
   */
  align(darts: readonly Dart[], gone = false): void {
    while (this.counted.length > darts.length) this.undoLast();
    darts.forEach((dart, i) => {
      const track = this.counted[i];
      if (track && track.dart.segment !== dart.segment) this.corrected(i, dart);
      if (!track) this.counted.push({ dart, seen: { ...dart, at: RESTORED }, by: new Map(), since: 0, gone });
    });
  }

  /** Remembers a dart that left the score, unless it was a tap that no camera has seen. */
  private remove(track: Counted): void {
    const same = this.seenAgain(track);
    if (same) {
      for (const [key, s] of track.by) same.by.set(key, s);
      this.removed.push({ ...track, by: new Map(), doubleBy: [...track.by.keys()] });
    } else if (track.seen || track.by.size > 0) this.removed.push(track);
    this.removed.push(...this.held.filter((h) => h.sameAs === track));
    this.held = this.held.filter((h) => h.sameAs !== track);
  }

  /**
   * The dart in the score that this one was counted for again: a camera thought the board was empty or its page was
   * reloaded, it saw its darts once more, and someone took the double back. As a removed dart like any other, it
   * would swallow the next one that lands near it.
   */
  private seenAgain(track: Counted): Counted | undefined {
    const { seen } = track;
    // One from before the board seemed empty is no double.
    if (!seen || track.gone) return undefined;
    // Where the cameras saw both: a corrected dart has no position of its own, only a segment.
    const isThere = (c: Counted) => c.seen !== null && fitMm(seen, { seen: c.seen, dart: c.seen, by: c.by }) !== null;
    return this.counted.find((c) => c.gone && [...track.by.keys()].every((k) => !c.by.has(k)) && isThere(c));
  }

  private takeHeld(dart: Dart): Held | undefined {
    const fits = this.held
      .filter((h) => tapMm(h.seen, dart) !== null)
      .sort((a, b) => tapMm(a.seen, dart)! - tapMm(b.seen, dart)!);
    this.held = this.held.filter((h) => h !== fits[0]);
    return fits[0];
  }

  /** Whatever was in the board is out of it. */
  boardIsEmpty(): void {
    for (const track of this.counted) track.gone = true;
  }

  report(camera: string, sighting: Sighting, options: ReportOptions): MergeResult {
    const key = keyOf(camera, options.visit ?? 0);
    const before = this.reported.get(key) ?? 0;
    if (before === 0 && this.reported.size >= MAX_CAMERAS) return { changes: [], outcome: "late" };
    this.reported.set(key, before + 1);
    const mine = this.sightings.get(key) ?? [];
    this.sightings.set(key, mine);
    if (mine.length >= MAX_SIGHTINGS_PER_CAMERA && !this.forgetOldest(key, mine)) {
      return { changes: [], outcome: "late" };
    }
    mine.push(sighting);

    const known = this.candidates(
      key,
      options,
      Math.max(0, (options.dart ?? 1) - 1 - before),
      sighting.at,
      sighting.queued,
    );
    const extra = options.othersWatching ? this.pair(key, known) : this.matchAlone(key, sighting, known);
    const changes: Change[] = [];
    if (extra) {
      const added = options.confirmOnly ? null : this.addTrack(key, extra, sighting.at, known, options);
      if (!added) {
        mine.splice(options.othersWatching ? -1 : mine.indexOf(extra), 1);
        if (options.othersWatching) this.pair(key, known);
        return { changes, outcome: "late" };
      }
      changes.push(...added);
      // Another camera's sighting may fit this dart better than the one it was paired with.
      for (const other of this.sightings.keys()) {
        if (other !== key) this.pair(other, this.candidates(other, { othersWatching: true }, 0, sighting.at));
      }
    }
    changes.push(...this.settleHeld(sighting.at, options.open ?? true));
    if (this.rules.combine) this.combineReadings(sighting.at, changes);
    if (changes.length > 0) return { changes, outcome: "counted" };
    const waits = this.held.some((t) => t.reason !== "one-each" && t.by.get(key) === sighting);
    return { changes, outcome: waits ? "held" : "merged" };
  }

  /** Makes room for another sighting by forgetting a removed dart, the only way to have so many. */
  private forgetOldest(key: string, mine: Sighting[]): boolean {
    const track = this.removed.find((t) => t.by.has(key));
    if (!track) return false;
    mine.splice(mine.indexOf(track.by.get(key)!), 1);
    track.by.delete(key);
    if (track.by.size === 0) this.removed = this.removed.filter((t) => t !== track);
    return true;
  }

  /**
   * The known darts a camera's sightings can be. `missing`: how many darts it reported in this visit that aren't
   * here, because the server restarted or they were scored in a turn that was undone.
   */
  private candidates(key: string, options: ReportOptions, missing: number, at: number, queued = false): Track[] {
    // A held dart would count once it is confirmed, now or at a later report.
    const held = options.confirmOnly ? [] : this.held;
    // From before a server restart or a turn that was undone: nobody knows who reported these.
    const unclaimed = this.counted.filter((c) => c.by.size === 0 && !c.tapped).length;
    // What it saw while it was offline can be one of them, unless they can all be darts it reported before.
    const mayBeUnclaimed =
      options.dart !== undefined && (queued ? unclaimed > missing : options.visit === 0 && missing === 0);
    const possible = [...this.counted, ...held, ...this.removed].filter((t: Track & Pick<Removed, "doubleBy">) =>
      t.doubleBy
        ? options.othersWatching && !t.doubleBy.includes(key) && at - t.seen!.at <= SETTLE_MS
        : this.mayBe(t, key, options, mayBeUnclaimed, queued),
    );
    if (missing === 0) return possible;
    // What it reported before can only be darts from an earlier visit of its own, or from before a server restart. It
    // has already reported as many as there are, so this one isn't any of them.
    const isEarlier = (t: Track & Pick<Counted, "tapped">) =>
      !t.by.has(key) &&
      !t.tapped &&
      (t.seen?.at === RESTORED || [...t.by.keys()].some((k) => cameraOf(k) === cameraOf(key)));
    return possible.filter(isEarlier).length <= missing ? possible.filter((t) => !isEarlier(t)) : possible;
  }

  /**
   * Whether a report can be of this dart. With other cameras watching, any dart it hasn't reported can be. A
   * camera that is alone has nobody to have been before it, so its reports are new darts, except one that a
   * person tapped first or another camera reported, and those it sends again after its page was reloaded. What it
   * saw while it was offline can have been reported by another camera since, also one that is gone now.
   */
  private mayBe(
    track: Track & Pick<Counted, "tapped" | "gone"> & Pick<Removed, "noDart">,
    key: string,
    options: ReportOptions,
    mayBeUnclaimed: boolean,
    queued: boolean,
  ): boolean {
    if (track.by.has(key) || track.noDart) return true;
    const isRemoved = this.removed.includes(track);
    if ([...track.by.keys()].some((k) => cameraOf(k) === cameraOf(key))) {
      // It reported this one in an earlier visit and saw an empty board since. Another camera can know better.
      return !isRemoved && options.othersWatching;
    }
    if (options.othersWatching) return true;
    if (isRemoved || (track.gone && !queued)) return false;
    if (track.tapped && track.by.size === 0) return true;
    if (options.named === false) return false;
    if (track.by.size > 0) return true;
    // From before a server restart: its own, unless it only just started looking.
    return mayBeUnclaimed;
  }

  /**
   * A sighting that fits no known dart: count it, hold it, or take it for a dart another camera reported. Null
   * when it can't be added and means nothing: the visit ended before three darts (bust or won), or it is full
   * and no other camera is watching.
   */
  private addTrack(
    key: string,
    dart: Sighting,
    now: number,
    known: readonly Track[],
    options: ReportOptions,
  ): Change[] | null {
    const { othersWatching, open = true } = options;
    const track = { dart, seen: dart, by: new Map([[key, dart]]) };

    const twin = this.rules.oneEach ? this.twinOf(key, dart, known) : undefined;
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
    const sameCamera = this.sightings.get(key)!.filter((s) => s !== dart && !s.queued);
    const count = !othersWatching || this.rules.countUnconfirmed({ sighting: dart, sameCamera });
    if (count && this.counted.length < DARTS_PER_TURN) {
      this.counted.push({ ...track, since: now });
      return [{ type: "add", dart }];
    }
    // The visit is full, and nobody is there to say which of the four are real.
    if (!othersWatching) return null;
    this.held.push({ ...track, reason: count ? "full" : "unconfirmed" });
    return [];
  }

  /** Puts a held dart in the place of a counted one, which is then held. */
  private swap(held: Held, place: Counted): Change {
    const { seen, by } = held;
    Object.assign(held, { dart: place.dart, seen: place.seen, by: place.by });
    Object.assign(place, { dart: seen, seen, by });
    return { type: "replace", index: this.counted.indexOf(place), dart: seen };
  }

  /**
   * The dart another camera reported at about the same time and a bit too far away to match, if that is the
   * only new dart each of the two reported then.
   */
  private twinOf(key: string, dart: Sighting, known: readonly Track[]): Track | undefined {
    const together = (a: Sighting, b: Sighting) => !a.queued && !b.queued && Math.abs(a.at - b.at) <= SETTLE_MS;
    const onlyOne = (k: string, s: Sighting) => this.sightings.get(k)!.every((o) => o === s || !together(o, s));
    if (!onlyOne(key, dart)) return undefined;
    return known.find((t) => {
      if (!t.seen || t.by.has(key) || camerasOf(t) !== 1 || !together(t.seen, dart)) return false;
      if (this.held.some((h) => h === t && h.reason !== "unconfirmed")) return false;
      const mm = gapMm(t.seen, dart);
      if (mm === null || mm > ONE_EACH_MM) return false;
      const [other, sighting] = [...t.by].at(-1)!;
      return onlyOne(other, sighting);
    });
  }

  /**
   * For a camera that is alone: the darts it added before stay as they are. Returns the sighting that is a new
   * dart, if any: this one, or one from a moment before that was taken for a dart this one fits better. After a
   * reload a camera reports the whole board at once, and a new dart can come before the one next to it that is in
   * the score.
   */
  private matchAlone(key: string, sighting: Sighting, known: readonly Track[]): Sighting | undefined {
    const [fit] = known
      .filter((t) => !t.by.has(key))
      .map((track) => ({ track, mm: fitMm(sighting, track) ?? Infinity }))
      .filter((f) => f.mm < Infinity)
      .sort((a, b) => a.mm - b.mm);
    if (!fit) {
      const better = known.find((t) => {
        const earlier = t.by.get(key);
        // A tapped dart is the one that fits the tap best, however much later that comes.
        if (earlier && this.isOwnTap(t, key)) {
          return (fitMm(sighting, asTapped(t)) ?? Infinity) < (fitMm(earlier, asTapped(t)) ?? Infinity);
        }
        // Only one it was matched with, not one it added itself.
        if (!earlier || sighting.at - earlier.at > BURST_MS || (t.by.size === 1 && t.seen === earlier)) return false;
        return (fitMm(sighting, t) ?? Infinity) < (fitMm(earlier, t) ?? Infinity);
      });
      if (!better) return sighting;
      const earlier = better.by.get(key);
      better.by.set(key, sighting);
      return earlier;
    }
    fit.track.by.set(key, sighting);
    fit.track.seen ??= sighting;
    return undefined;
  }

  /** A tapped dart in the score that only this camera has seen: that says nothing about which one was meant. */
  private isOwnTap(track: Track, key: string): boolean {
    return track.by.size === 1 && track.by.has(key) && this.counted.some((c) => c === track && c.tapped);
  }

  /** Pairs a camera's sightings with the darts they can be. Returns the one left over, if any. */
  private pair(key: string, known: readonly Track[]): Sighting | undefined {
    const mine = this.sightings.get(key)!;
    const own = known.map((t) => this.isOwnTap(t, key));
    const trackOf = pairSightings(
      mine,
      known.map((t, i) => ({ track: own[i] ? asTapped(t) : t, required: t.by.size === 1 && t.by.has(key) })),
    );
    for (const t of known) t.by.delete(key);
    trackOf.forEach((t, i) => {
      if (t < 0) return;
      known[t]!.by.set(key, mine[i]!);
      known[t]!.seen ??= mine[i]!;
    });
    return mine[trackOf.indexOf(-1)];
  }

  /**
   * Puts each dart that may still change in the segment that its cameras make of it together. Adds that to `changes`,
   * so that a dart this report brought in comes in right at once. Where a dart only moves within its segment nothing
   * changes: that is worth no message to everyone.
   */
  private combineReadings(now: number, changes: Change[]): void {
    this.counted.forEach((place, index) => {
      if (!canChange(place, now) || !place.seen) return;
      const dart = this.readingOf(place, place.seen);
      if (dart.segment === place.dart.segment) return;
      const change = changes.find((c) => c.dart === place.dart);
      if (change) change.dart = dart;
      else changes.push({ type: "replace", index, dart });
      place.dart = dart;
    });
  }

  /** `first`: the report it was counted for. That stays until two cameras certainly mean this dart. */
  private readingOf(place: Counted, first: Sighting): Sighting {
    const [a, ...rest] = this.sureReadings(place);
    return a && rest.length > 0 ? combined([a, ...rest]) : first;
  }

  /** How each camera saw this dart of the visit. */
  readingsOf(index: number): readonly Sighting[] {
    const place = this.counted[index];
    if (!place?.seen) return [];
    const sure = this.sureReadings(place);
    return sure.length > 0 ? sure : [place.seen];
  }

  /** Of each camera that certainly means this dart, the first one first. */
  private sureReadings(place: Counted): Sighting[] {
    const others = [...this.counted, ...this.held.filter((h) => h.sameAs !== place), ...this.removed];
    // With another dart so close that this can be a reading of it, a camera has no say until it has reported both.
    const isSure = (key: string, s: Sighting) =>
      others.every((o) => o === place || o.by.has(key) || fitMm(s, o) === null);
    // Per camera: one that saw it again in a later visit is still one.
    const sure = new Map(
      [...place.by].filter(([key, s]) => !s.queued && isSure(key, s)).map(([key, s]) => [cameraOf(key), s]),
    );
    return [...sure.values()].sort((x, y) => x.at - y.at);
  }

  /** Looks at the held darts again, now that a camera has reported something. */
  private settleHeld(now: number, open: boolean): Change[] {
    const changes: Change[] = [];
    for (const track of [...this.held]) {
      const same = track.sameAs;
      const confirmed = camerasOf(track) > 1;
      let place: Counted | undefined;
      if (same) {
        // One camera has both, so they are two darts. Otherwise a third camera decides which of the two is right.
        const two = [...track.by.keys()].some((k) => same.by.has(k)) || (confirmed && camerasOf(same) > 1);
        if (!two && (!confirmed || !canChange(same, now))) continue;
        if (!two) place = same;
      } else {
        if (!confirmed) continue;
        // One camera reported both at once and the other confirms only this one: that is the dart that landed.
        place = this.counted.find((c) => canChange(c, now) && cameWith(c, track));
      }
      if (place) {
        if (!same) track.settled = true;
        changes.push(this.swap(track, place));
      } else if (open && this.counted.length < DARTS_PER_TURN) {
        this.held = this.held.filter((h) => h !== track);
        this.counted.push({ dart: track.seen, seen: track.seen, by: track.by, since: now });
        changes.push({ type: "add", dart: track.seen });
      }
    }
    return changes;
  }
}

/** Whether a counted dart was seen by one camera only, which reported it together with the held one. */
function cameWith(counted: Track, held: Track): boolean {
  if (camerasOf(counted) !== 1) return false;
  return [...counted.by].some(([key, s]) => {
    const other = held.by.get(key);
    return other && !other.queued && !s.queued && Math.abs(other.at - s.at) <= BURST_MS;
  });
}

const canChange = (t: Counted, now: number) => !t.byHand && now - t.since <= SETTLE_MS;

/** With only what the person said, for when the sighting that it was taken for can be of another dart. */
const asTapped = (t: Track): Track => ({ ...t, seen: null });

/**
 * How far a sighting is from a dart that a person entered, or null when it can't be that dart. In another segment it is
 * always further than in the same one. Of a typed dart only the segment is known, and a neighbour can be anywhere.
 */
function tapMm(s: Sighting, dart: Track["dart"]): number | null {
  const tap = gapMm(s, dart);
  if (s.segment === dart.segment) return tap === null ? TAP_MATCH_MM : tap <= TAP_MATCH_MM ? tap : null;
  return tap !== null && tap <= TAP_ACROSS_MM ? TAP_MATCH_MM + tap : null;
}

/** How far a sighting is from a dart, in mm, or null when it can't be that dart. */
function fitMm(s: Sighting, t: Track & { byHand?: boolean } & Pick<Removed, "noDart">): number | null {
  // One camera can see a real dart there, while the other one only sees what was never one.
  if (t.noDart && ![...t.by.values()].includes(s) && (s.confidence ?? 0) >= (t.seen?.confidence ?? 1) + SURER)
    return null;
  const mm = t.seen && gapMm(s, t.seen);
  if (typeof mm === "number" && mm <= MATCH_MM) return mm;
  const tap = t.byHand ? tapMm(s, t.dart) : null;
  if (tap !== null) return tap;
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
