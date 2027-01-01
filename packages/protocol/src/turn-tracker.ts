import { BOARD } from "@knurl/rules";
import type { DetectedDart, DetectorEvent, FrameDart, FrameResult } from "./detector-types";

/**
 * Nobody throws this soon after the start: a tip outside the double ring in one of these frames was there already. Only
 * frames with nothing inside the ring count, because the model sees less in print while there are darts in the board.
 */
const SETTLE_FRAMES = 10;
/**
 * An old dart that is out of sight for less than this can still be there, behind a hand or another dart. Nobody has
 * taken it out and thrown a new one in the same place by then.
 */
const OLD_GONE_MS = 5000;
/** With nothing else in the board either, they are out: a hand doesn't hide them all for this long. */
const EMPTY_MS = 3000;
/** A board that is out of view for less than this was only missed. Someone who takes darts out hides it for longer. */
const COVERED_MS = 500;
/** Out of view for this long, and somebody can have taken the darts out while the next player already throws. */
const HIDDEN_MS = 3000;
/** The same for a visit of which it saw no dart. Longer, because then nothing says whose the new ones are. */
const UNSEEN_MS = 10_000;
/**
 * Where one was that only just came out, a tip has to be in view for so long before people hear of it: an old dart can show
 * for a moment between two hands. A new one stays, and it isn't in the score either way.
 */
const BACK_MS = 3000;
/** A person points at a dart in the score, and another camera can have measured that one: so far apart are two of them. */
const SAME_DART_MM = 15;
/**
 * So close to a place that a person marked (see noDart), a tip is what was there. On four boards with nine such places, 95%
 * of the looks were within this for seven of them, and a dart further away has to count.
 */
const MARKED_MM = 5;
/** Only a trace so close keeps the place, also one that is too weak to count. After this long without one it is forgotten. */
const MARKED_MS = 60_000;
/** A tip that is so much surer than what was there is a dart. */
const SURER = 0.1;
/** For a host that doesn't say when a frame was: 10 frames a second. */
const FRAME_MS = 100;

export interface TurnTrackerOptions {
  /** Frames a new tip must be seen in before it counts as a dart. */
  stableFrames?: number;
  /**
   * How far (mm) a tip may be from a dart's earlier position and still be that dart. Each dart takes at
   * most one tip per frame, so a second tip in range can be another dart (see closeMinConfidence).
   */
  matchRadiusMm?: number;
  /** Consecutive empty frames (board visible, no tips) that mean the darts were taken out. */
  emptyFramesForTakeout?: number;
  /** Tips below this confidence are ignored. */
  minConfidence?: number;
  /**
   * A new tip within matchRadiusMm of a counted dart, or of a stronger new tip, needs this confidence in
   * every one of its stableFrames. Models often report a flight or barrel as a weak second tip there.
   */
  closeMinConfidence?: number;
  /**
   * A dart that is counted with less confidence than this can drop out of sight while it is still in the board. When all
   * darts of a visit are like that, they are only out once somebody was in front of the board.
   */
  sureConfidence?: number;
  maxDartsPerTurn?: number;
}

interface Point {
  x: number;
  y: number;
}

interface Candidate extends Point {
  segment: string;
  confidence: number;
  seen: number;
}

interface Known extends Point {
  /** It was easy to see when it was counted. */
  sure: boolean;
  /** Only while the host doesn't have it: the visit was full. */
  untold?: DetectedDart;
}

/** A tip that was in the board when a person ended the visit. */
interface Old extends Point {
  /** When it was last seen. */
  seenAt: number;
  /** Frames in a row without it. */
  unseen: number;
}

/** A new dart that it doesn't count. */
interface News extends Point {
  /** In how many frames in a row it was seen. */
  seen: number;
  /** It is where an old one was, just after the board was empty, so it can be that one: since when it is there. */
  backAt?: number;
}

/** A place where a person said that something was never a dart. */
interface Marked extends Point {
  /** The surest that the model was of it. */
  confidence: number;
  /** How sure it was of what it left out there in the last looks: 0 without. Real darts can be among those. */
  lately: number[];
  /** When there was last a trace of it. */
  seenAt: number;
}

/**
 * Turns per-frame tip positions into dart and takeout events. Pure and synchronous, so any
 * frame-level detector gets the same turn logic.
 */
export class TurnTracker {
  private readonly o: Required<TurnTrackerOptions>;
  private known: Known[] = [];
  /** The darts of this visit that were given to the host. */
  private reported = 0;
  private candidates: Candidate[] = [];
  private emptyFrames = 0;
  private boardVisible: boolean | null = null;
  /**
   * Places outside the double ring where the model sees a tip in something that is part of the board, such as a logo
   * or a number. They don't count as darts, and don't keep the board from being empty.
   */
  private printed: Point[] = [];
  /** Places there with a tip too weak to count, before anyone can have thrown: a logo that the model hardly sees. */
  private faint: Point[] = [];
  /** Places there where a tip was seen and lost again before it counted. It can still be a dart that is hard to see. */
  private lost: (Point & { unseen: number })[] = [];
  private settling = SETTLE_FRAMES;
  /** A person ended the visit of the known darts, and no dart has been counted since. */
  private over = false;
  private old: Old[] = [];
  /** They outlive the visit: nobody should have to say it each turn. */
  private marked: Marked[] = [];
  /** What was old before that, for when it is undone. */
  private oldBefore: Old[] = [];
  /** Somebody was in front of the board since one of the known darts was last seen. */
  private covered = false;
  /** Nobody saw the board for a while, and none of the known darts was seen since. */
  private hidden = false;
  /** See newIsOld and followOld. */
  private news: News[] = [];
  /** The host was told of one of them. */
  private toldAside = false;
  /** The last frame with the board in it. Null before the first. */
  private foundAt: number | null = null;
  /** The host was told that the darts may be out. */
  private unsure = false;
  /** Since when the board has looked empty, on the clock of `at`. */
  private emptySince = 0;
  /** Every tip of the last seconds, also the weak ones, frame by frame. */
  private recent: { at: number; tips: FrameDart[] }[] = [];
  /** The last frame, on the host's clock. */
  private frameAt = 0;
  /** The time that the board has been in view. It stands still while someone is in front of it. */
  private at = 0;
  /** Since when the board has been in view with nothing in it, and for how many frames. */
  private empty: { since: number; frames: number } | null = null;
  /** How many old darts there were when it became empty. Those that stay away are forgotten before the new ones are told. */
  private oldThen = 0;

  constructor(options: TurnTrackerOptions = {}) {
    // Field by field, so an option passed as undefined keeps its default.
    this.o = {
      stableFrames: options.stableFrames ?? 3,
      matchRadiusMm: options.matchRadiusMm ?? 10,
      emptyFramesForTakeout: options.emptyFramesForTakeout ?? 5,
      minConfidence: options.minConfidence ?? 0.3,
      closeMinConfidence: options.closeMinConfidence ?? 0.65,
      sureConfidence: options.sureConfidence ?? 0.5,
      maxDartsPerTurn: options.maxDartsPerTurn ?? 3,
    };
  }

  /** Darts counted in the current turn. */
  get dartsInTurn(): number {
    return this.known.length;
  }

  /** From now on it counts so many darts in a visit at most. */
  roomFor(darts: number): void {
    this.o.maxDartsPerTurn = darts;
  }

  /** Forget the current turn, for example after a takeout entered by hand. */
  reset(): void {
    this.known = [];
    this.reported = 0;
    this.candidates = [];
    this.emptyFrames = 0;
    this.covered = this.hidden = this.unsure = this.toldAside = false;
    this.over = false;
    this.old = this.news = [];
  }

  /**
   * A person ended the visit, with or without darts still in the board. What was seen in the last frames is old: it
   * doesn't count as long as it stays, nor for a while after that. When in doubt it is old: a dart that has to be tapped
   * in is better than one for the wrong player. The next new dart starts a new visit. An empty board is still a takeout.
   * `early`: nothing counted in it, so what was thrown since the visit before is set aside: people have to look for it.
   * `landing`: not what it saw for the first time just now, before it could count it.
   */
  visitOver(early = false, landing = false): void {
    const lands = landing ? this.candidates : [];
    const thrown = [
      ...(this.over ? [] : this.known.map((k) => ({ ...k, seen: this.o.stableFrames - 1 }))),
      ...(landing ? [] : this.candidates),
    ];
    if (!this.over) this.oldBefore = this.old;
    this.over = true;
    // The empty looks from before it may have been a dart out of sight.
    if (this.unsure) this.emptyFrames = 0;
    this.unsure = this.toldAside = false;
    this.news = early ? thrown.map(({ x, y, seen }) => ({ x, y, seen })) : [];
    const isLanding = (p: Point) => lands.some((c) => apart(c, p) <= this.o.matchRadiusMm);
    const seen = this.recent.map((r) => this.steady(r.tips).filter((p) => !isLanding(p)));
    this.makeOld([this.known, ...seen]);
  }

  /**
   * What is in the last picture was there before the visit ended, also when this only saw it now. `early`: see visitOver.
   * `tips`: only these.
   */
  wasThere(early = false, tips = this.recent.at(-1)?.tips ?? []): void {
    if (early) {
      const { news } = this;
      this.newIsOld();
      this.news.push(...news);
    }
    this.makeOld([this.steady(tips)]);
  }

  /** Whether it has had a frame. */
  get hasSeen(): boolean {
    return this.boardVisible !== null;
  }

  /**
   * Nobody looked for a while: what is new in the last picture can be the next player's. It doesn't count, and doesn't keep
   * the visit from being over once its own darts are out. `seen`: what it saw in the frames before, in a row.
   */
  newIsOld(seen: readonly Candidate[] = []): void {
    const near = (p: Point, points: readonly Point[]) => points.some((q) => apart(p, q) <= this.o.matchRadiusMm);
    const known = this.over ? [] : this.known;
    const tips = this.recent.at(-1)?.tips ?? [];
    // Not one that it knew: people have to look whether that one is in the score.
    this.news = tips
      .filter((t) => !this.isPrinted(t))
      .map((t) => ({ x: t.boardX, y: t.boardY, isWeak: t.confidence < this.o.minConfidence }))
      .filter((p) => !near(p, [...known, ...this.old]))
      .map(({ x, y, isWeak }) => ({ x, y, seen: isWeak ? 0 : (seen.find((c) => near(c, [{ x, y }]))?.seen ?? 1) }));
    this.makeOld([this.steady(tips).filter((p) => !near(p, known))]);
  }

  /** Tells of a new dart that doesn't count once it was seen as often as one that does, and when the board is empty. */
  private tellAside(events: DetectorEvent[]): void {
    const isOld = (p: Point) => this.old.some((o) => apart(o, p) <= this.o.matchRadiusMm);
    this.news = this.news.filter((n) => n.backAt === undefined || isOld(n));
    const isLongEnough = ({ backAt }: News) => backAt === undefined || this.at - backAt >= BACK_MS;
    if (this.news.some((n) => n.seen >= this.o.stableFrames && isLongEnough(n))) {
      this.news = [];
      this.toldAside = true;
      events.push({ type: "aside", aside: true });
    }
    if (!this.toldAside || (this.empty?.frames ?? 0) < this.o.emptyFramesForTakeout) return;
    this.toldAside = false;
    events.push({ type: "aside", aside: false });
  }

  private steady(tips: FrameDart[]): Point[] {
    return tips.filter((t) => !this.flickers(t)).map((t) => ({ x: t.boardX, y: t.boardY }));
  }

  private makeOld(seen: Point[][]): void {
    this.candidates = [];
    const old = [...this.old];
    for (const points of seen) {
      const tips = points.map(({ x, y }) => ({ boardX: x, boardY: y, segment: "", confidence: 1 }));
      matchTips(tips, old, old.length, this.o.matchRadiusMm).forEach((j, i) => {
        if (j < 0) old.push({ ...points[i]!, seenAt: this.at, unseen: 0 });
      });
    }
    this.old = old.map(({ x, y, seenAt, unseen }) => ({ x, y, seenAt, unseen }));
  }

  /** The visit goes on after all, unless something was counted or taken out in the meantime. */
  visitBack(): void {
    if (!this.over) return;
    this.over = false;
    this.old = this.oldBefore;
    this.candidates = [];
    this.emptyFrames = 0;
  }

  /**
   * A person says that this dart of the visit was never one. What is there doesn't count from now on, and there is room for
   * one more: also for one that was seen already, when the visit was full. When another camera counted it, this one only
   * marks the place if it sees something there too: what it doesn't see can't be in its way.
   */
  noDart({ x, y, confidence }: DetectedDart): void {
    if (x === undefined || y === undefined) return;
    const known = this.over ? [] : this.known;
    const away = known.map((k) => apart(k, { x, y }));
    const i = away.indexOf(Math.min(...away));
    if (i >= 0 && away[i]! <= SAME_DART_MM) {
      const [dart] = this.known.splice(i, 1);
      this.mark(dart!, confidence);
      if (!dart!.untold) this.reported--;
      return;
    }
    const darts = [...known, ...this.candidates];
    const [tip] = this.recent
      .flatMap((r) => r.tips)
      .filter((t) => dist({ x, y }, t) <= this.o.matchRadiusMm)
      .filter((t) => !darts.some((d) => dist(d, t) <= MARKED_MM))
      .sort((a, b) => dist({ x, y }, a) - dist({ x, y }, b));
    if (tip) this.mark({ x: tip.boardX, y: tip.boardY }, confidence);
    // It can be one that turned out to be print (see missesWerePrint).
    if (!this.over && this.reported > known.filter((k) => !k.untold).length) this.reported--;
  }

  /** `sure`: how sure the camera was that counted it, which can be another one that sees it better. */
  private mark(place: Point, sure = 0): void {
    const isThere = (t: FrameDart) => dist(place, t) <= MARKED_MM;
    const tips = this.recent.flatMap((r) => r.tips).filter(isThere);
    const mean = (of: (t: FrameDart) => number) => tips.reduce((sum, t) => sum + of(t), 0) / tips.length;
    const { x, y } = tips.length ? { x: mean((t) => t.boardX), y: mean((t) => t.boardY) } : place;
    const confidence = Math.max(this.o.minConfidence, sure, ...tips.map((t) => t.confidence));
    this.marked.push({ x, y, confidence, lately: [], seenAt: this.at });
    // It isn't something that has to come out.
    this.recent = this.recent.map((r) => ({ ...r, tips: r.tips.filter((t) => !isThere(t)) }));
  }

  /**
   * When the light changes, what is in a marked place can slowly get surer. The darts were just taken out, so what is still
   * there now is that, unless somebody left a dart behind. At any other moment it can be a real dart that was left out, and going along with those would
   * keep out more and more of them, without anybody hearing of it.
   */
  private followMarked(): void {
    for (const m of this.marked) m.confidence = Math.max(m.confidence, ...m.lately);
  }

  /** The phone or the board stands elsewhere now: what looked like a dart from there needn't do so any more. */
  moved(): void {
    this.marked = [];
  }

  /**
   * What is in the frame, without the tips in marked places: one for each, as weak as what was there. A dart that was
   * counted beside it keeps its own.
   */
  private withoutMarked({ darts, others = [] }: FrameResult): { darts: FrameDart[]; others: FrameDart[] } {
    const all = [...darts, ...others];
    this.marked = this.marked.filter((m) => {
      if (all.some((t) => dist(m, t) <= MARKED_MM)) m.seenAt = this.at;
      return this.at - m.seenAt < MARKED_MS;
    });
    const out = new Set<FrameDart>();
    for (const m of this.marked) {
      const isIt = (t: FrameDart) =>
        dist(m, t) <= MARKED_MM &&
        t.confidence < m.confidence + SURER &&
        !this.known.some((k) => dist(k, t) <= Math.min(dist(m, t), this.o.matchRadiusMm));
      const [nearest] = darts.filter(isIt).sort((a, b) => dist(m, a) - dist(m, b));
      m.lately = [...m.lately, nearest?.confidence ?? 0].slice(-this.o.emptyFramesForTakeout);
      for (const t of [...(nearest ? [nearest] : []), ...others.filter(isIt)]) out.add(t);
    }
    return { darts: darts.filter((t) => !out.has(t)), others: others.filter((t) => !out.has(t)) };
  }

  /** The host gets what didn't fit before, now that there is room. */
  private tellUntold(events: DetectorEvent[]): void {
    if (this.over) return;
    for (const known of this.known) {
      if (!known.untold || this.reported >= this.o.maxDartsPerTurn) continue;
      this.reported++;
      events.push({ type: "dart", dart: known.untold });
      delete known.untold;
    }
  }

  private get sure(): boolean {
    return this.known.some((k) => k.sure);
  }

  /** `at`: when the frame was made, in ms on any clock. */
  update(frame: FrameResult, at = this.frameAt + FRAME_MS): DetectorEvent[] {
    if (frame.boardFound && this.boardVisible) this.at += at - this.frameAt;
    this.frameAt = at;
    const events: DetectorEvent[] = [];
    const lost = this.boardVisible === false;
    if (frame.boardFound !== this.boardVisible) {
      this.boardVisible = frame.boardFound;
      events.push({ type: "status", status: frame.boardFound ? "ready" : "no-board" });
    }
    if (!frame.boardFound) {
      // Someone stands in front of it: that says nothing about the darts.
      this.empty = null;
      return events;
    }

    const away = lost ? at - (this.foundAt ?? 0) : 0;
    if (away >= COVERED_MS) {
      this.covered = true;
      this.emptyFrames = 0;
    }
    // Also when the picture stood still, such as with another app open on the phone: then nobody saw it go.
    if (this.foundAt !== null && at - this.foundAt >= HIDDEN_MS) this.hidden = true;
    const nobodyLooked = away >= UNSEEN_MS && this.foundAt !== null && (this.over || this.known.length === 0);
    this.foundAt = at;

    if (frame.stillIn) this.emptyFrames = 0;
    const { darts, others } = this.withoutMarked(frame);
    const everything = [...darts, ...others];
    this.recent = [...this.recent, { at: this.at, tips: everything }].filter(
      (r, i, all) => this.at - r.at < OLD_GONE_MS || i >= all.length - this.o.emptyFramesForTakeout,
    );
    const seen = darts.filter((d) => d.confidence >= this.o.minConfidence);
    this.news = this.news.map((n) => ({
      ...n,
      seen: seen.some((t) => dist(n, t) <= this.o.matchRadiusMm) ? n.seen + 1 : 0,
    }));
    if (nobodyLooked) this.newIsOld();
    this.followOld(everything.filter((tip) => !this.isLogo(tip)));
    if (this.settling > 0) this.learnFaint(everything);
    this.learnPrinted(seen);
    const tips = seen
      .filter((tip) => !this.isPrinted(tip))
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, this.o.maxDartsPerTurn + this.old.length);
    this.forgetWhenEmpty(tips);
    this.tellAside(events);
    // The only one can have been no dart at all.
    if (this.known.length === 0) this.isSure(events);
    this.tellUntold(events);

    // Counted darts keep the position they were counted at: following their tip would let a new dart
    // that hides an old one take its place.
    const fixed = [...this.old, ...(this.over ? [] : this.known)];
    const match = matchTips(tips, [...fixed, ...this.candidates], fixed.length, this.o.matchRadiusMm);
    const near = (tip: FrameDart, points: Point[]) => points.some((p) => dist(p, tip) <= this.o.matchRadiusMm);
    const isOld = (tip: FrameDart, i: number) =>
      (match[i]! >= 0 && match[i]! < this.old.length) ||
      (match[i]! < 0 && tip.confidence < this.o.closeMinConfidence && near(tip, this.old));
    if (!this.over && match.some((m) => m >= this.old.length && m < fixed.length)) {
      this.covered = this.hidden = false;
      this.isSure(events);
    }
    const fresh = tips
      .map((tip, i) => ({ tip, track: match[i]! }))
      .filter(({ track }) => track < 0 || track >= fixed.length)
      .sort((a, b) => b.tip.confidence - a.tip.confidence);
    const next: Candidate[] = [];
    for (const { tip, track } of fresh) {
      if (near(tip, [...fixed, ...next]) && tip.confidence < this.o.closeMinConfidence) continue;
      const seen = track >= 0 ? this.candidates[track - fixed.length]!.seen + 1 : 1;
      next.push({ x: tip.boardX, y: tip.boardY, segment: tip.segment, confidence: tip.confidence, seen });
    }
    // Nobody saw the board for a while, and none of the darts of this visit is seen since. Then a new one waits: it is of
    // this visit if one of those is still there, and otherwise it is the next player's.
    const waits = this.hidden && !this.over && this.known.length > 0;
    // Until the next dart, what is old can be the darts of the visit that a person ended: they still have to come out.
    if (this.over ? tips.length === 0 : waits || tips.every(isOld)) {
      this.candidates = waits ? next : [];
      if (this.emptyFrames === 0) this.emptySince = this.at;
      if (this.known.length > 0 && ++this.emptyFrames >= this.o.emptyFramesForTakeout) {
        const { old, over, sure, covered } = this;
        if (!over && !sure && !covered) {
          if (!this.unsure) events.push({ type: "unsure", unsure: true, goneFor: this.at - this.emptySince });
          this.unsure = true;
          return events;
        }
        this.isSure(events);
        this.reset();
        this.old = old;
        if (waits) this.newIsOld(next);
        const how = over ? { over: true as const } : !sure && { covered: true as const };
        events.push({ type: "takeout", ...how });
        this.followMarked();
        this.tellAside(events);
      }
      return events;
    }
    this.emptyFrames = 0;
    this.candidates = [];
    for (const c of next) {
      if (c.seen < this.o.stableFrames) {
        this.candidates.push(c);
        continue;
      }
      const newVisit = this.over && this.known.length > 0;
      if (this.over) {
        this.over = false;
        this.known = [];
        this.reported = 0;
      }
      if (this.known.length >= this.o.maxDartsPerTurn && !isOutside(c)) this.missesWerePrint();
      if (this.known.length >= this.o.maxDartsPerTurn) continue;
      const dart = { segment: c.segment, x: c.x, y: c.y, confidence: c.confidence };
      const isFull = this.reported >= this.o.maxDartsPerTurn;
      const sure = c.confidence >= this.o.sureConfidence;
      this.known.push({ x: c.x, y: c.y, sure, ...(isFull && { untold: dart }) });
      this.covered = this.hidden = false;
      this.isSure(events);
      if (isFull) continue;
      this.reported++;
      events.push({ type: "dart", dart, ...(newVisit && { newVisit }) });
    }
    return events;
  }

  /**
   * What is outside the double ring before anyone can have thrown is part of the board, and so is what shows up there
   * and then stays away for as long as darts that were taken out: a dart that is hard to see comes back sooner. Not
   * next to a dart, where it can be that dart's own flight.
   */
  private learnPrinted(seen: FrameDart[]): void {
    const near = (p: Point, points: Point[]) => points.some((q) => apart(p, q) <= this.o.matchRadiusMm);
    const tips = seen.map((t) => ({ x: t.boardX, y: t.boardY }));
    const darts = [...this.known, ...tips.filter((t) => !isOutside(t))];
    this.lost = [
      ...this.lost,
      ...this.candidates.filter((c) => isOutside(c) && !near(c, this.lost)).map(({ x, y }) => ({ x, y, unseen: 0 })),
    ]
      .filter((l) => !near(l, tips))
      .map((l) => ({ ...l, unseen: l.unseen + 1 }));
    const gone = this.lost.filter((l) => l.unseen >= this.o.emptyFramesForTakeout);
    this.lost = this.lost.filter((l) => !gone.includes(l));
    for (const { x, y } of this.settling > 0 ? [...gone, ...tips] : gone)
      if (isOutside({ x, y }) && !near({ x, y }, [...darts, ...this.printed])) this.printed.push({ x, y });
    if (this.settling > 0 && tips.every(isOutside)) this.settling--;
  }

  private learnFaint(tips: FrameDart[]): void {
    for (const { boardX: x, boardY: y, confidence } of tips)
      if (confidence < this.o.minConfidence && isOutside({ x, y }) && !this.faint.some((f) => apart(f, { x, y }) <= 1))
        this.faint.push({ x, y });
  }

  /**
   * There is one dart too many: then what counted as a miss was print, seen for the first time after the start. This
   * visit stays as it was reported, but it ends when the real darts are out, and the next one is right.
   */
  private missesWerePrint(): void {
    this.printed.push(...this.known.filter(isOutside));
    this.known = this.known.filter((k) => !isOutside(k));
  }

  private isSure(events: DetectorEvent[]): void {
    if (this.unsure) events.push({ type: "unsure", unsure: false });
    this.unsure = false;
  }

  /**
   * A tip outside the double ring that was never strong, and that came and went: print, also when it wasn't there in the
   * first frames. As something old it would keep the board from being empty. Inside the ring it can be a dart behind
   * another one.
   */
  private flickers({ boardX: x, boardY: y }: FrameDart): boolean {
    const near = (p: Point) => apart(p, { x, y }) <= this.o.matchRadiusMm;
    if (!isOutside({ x, y }) || this.known.some(near)) return false;
    const seen = this.recent.map((r) =>
      Math.max(0, ...r.tips.filter((t) => near({ x: t.boardX, y: t.boardY })).map((t) => t.confidence)),
    );
    const since = seen.slice(seen.findIndex((c) => c > 0));
    const often = since.filter((c) => c >= this.o.minConfidence).length >= since.length / 2;
    return !often && Math.max(...since) < this.o.sureConfidence;
  }

  /** Once the board is really empty, nothing is old: the next player may aim at the same place. */
  private forgetWhenEmpty(tips: FrameDart[]): void {
    // An old dart that is only faintly visible is still there.
    if (tips.length > 0 || this.old.some((o) => o.unseen === 0)) {
      this.empty = null;
      return;
    }
    // Not when a new one is only missed in a look: by then some can be forgotten.
    if (!this.empty && !this.news.some((n) => n.backAt !== undefined)) this.oldThen = this.old.length;
    this.empty = { since: this.empty?.since ?? this.at, frames: (this.empty?.frames ?? 0) + 1 };
    if (this.empty.frames < this.o.emptyFramesForTakeout || this.at - this.empty.since < EMPTY_MS) return;
    this.old = [];
    this.recent = [];
  }

  /** What has been gone for a while isn't old any more, so a new dart in the same place counts. */
  private followOld(tips: FrameDart[]): void {
    const { matchRadiusMm, minConfidence, emptyFramesForTakeout } = this.o;
    const wasEmpty = (this.empty?.frames ?? 0) >= emptyFramesForTakeout;
    const pairs = matchTips(tips, this.old, this.old.length, matchRadiusMm);
    const hidden = this.old.filter((_, i) => !pairs.includes(i));
    // Someone who takes a dart out can push the one beside it aside. Before the first dart of the next visit, a tip too
    // many close to an old dart that is out of sight is that dart. Until the darts are out, print can hide one as well.
    const hiding = this.over && this.known.length > 0 ? [...this.printed, ...this.faint] : [];
    const moved =
      this.over || this.known.length === 0
        ? tips.filter(
            (t, i) =>
              pairs[i]! < 0 &&
              t.confidence >= minConfidence &&
              [...hidden, ...hiding].some((o) => dist(o, t) <= 2 * matchRadiusMm),
          )
        : [];
    // With a tip for each that there was, nobody took them out: somebody was in front of them.
    const areAllBack = this.oldThen > 1 && pairs.filter((j) => j >= 0).length >= this.oldThen;
    if (areAllBack) this.news = this.news.filter((n) => n.backAt === undefined);
    // It doesn't count, but it can be a new dart just as well. Then people have to hear of it.
    else if (wasEmpty) this.news.push(...tips.map((t) => ({ x: t.boardX, y: t.boardY, seen: 1, backAt: this.at })));
    this.old = [
      ...this.old.map((o) =>
        tips.some((t) => dist(o, t) <= matchRadiusMm)
          ? { ...o, seenAt: this.at, unseen: 0 }
          : { ...o, unseen: o.unseen + 1 },
      ),
      ...moved.map((t) => ({ x: t.boardX, y: t.boardY, seenAt: this.at, unseen: 0 })),
    ].filter((o) => o.unseen < emptyFramesForTakeout || this.at - o.seenAt < OLD_GONE_MS);
  }

  /**
   * Print itself, and not a dart beside it. It never comes out, so as something old it would keep the board from ever
   * being empty. A little further away it doesn't count as a dart, but it can be one that still has to come out.
   */
  private isLogo({ boardX: x, boardY: y, confidence }: FrameDart): boolean {
    const print = confidence < this.o.minConfidence ? [...this.printed, ...this.faint] : this.printed;
    return isOutside({ x, y }) && print.some((p) => apart(p, { x, y }) <= this.o.matchRadiusMm / 2);
  }

  /** A counted dart can be measured a little further out later on: a tip nearer to it than to the print is the dart. */
  private isPrinted({ boardX: x, boardY: y }: FrameDart): boolean {
    const nearest = (points: Point[]) => Math.min(...points.map((p) => apart(p, { x, y })));
    const away = nearest(this.printed);
    return isOutside({ x, y }) && away <= this.o.matchRadiusMm && away < nearest(this.known);
  }
}

const isOutside = ({ x, y }: Point) => Math.hypot(x, y) > BOARD.doubleOuter;
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Pairs tips with tracks (old and counted darts first, then candidates) one to one, within the radius. It pairs
 * as many counted darts as possible, then as many candidates, then picks the smallest total distance.
 * Returns the track index per tip, or -1 for a new tip.
 */
function matchTips(tips: FrameDart[], tracks: { x: number; y: number }[], known: number, radius: number): number[] {
  // One more candidate outweighs any total distance, and one more counted dart any number of candidates.
  const candidateWeight = (tips.length + 1) * (radius + 1);
  const knownWeight = (tips.length + 1) * candidateWeight;
  const cost = tips.map((tip) =>
    tracks.map((t, j) => {
      const d = dist(t, tip);
      return d <= radius ? d - (j < known ? knownWeight : candidateWeight) : 0;
    }),
  );
  return assign(cost, tracks.length).map((j, i) => (j < tracks.length && cost[i]![j]! < 0 ? j : -1));
}

/**
 * Hungarian algorithm: the column for each row that gives the lowest total cost. Every row can also stay
 * unpaired at cost 0, which returns a column index of `columns` or higher.
 */
function assign(cost: number[][], columns: number): number[] {
  const rows = cost.length;
  const width = columns + rows;
  const at = (i: number, j: number) => (j <= columns ? cost[i - 1]![j - 1]! : 0);
  // 1-based, with 0 for "none", as in the usual formulation with row and column potentials.
  const u = new Array<number>(rows + 1).fill(0);
  const v = new Array<number>(width + 1).fill(0);
  const rowOf = new Array<number>(width + 1).fill(0);
  for (let i = 1; i <= rows; i++) {
    const min = new Array<number>(width + 1).fill(Infinity);
    const used = new Array<boolean>(width + 1).fill(false);
    const previous = new Array<number>(width + 1).fill(0);
    let j0 = 0;
    rowOf[0] = i;
    do {
      used[j0] = true;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= width; j++) {
        if (used[j]) continue;
        const reduced = at(rowOf[j0]!, j) - u[rowOf[j0]!]! - v[j]!;
        if (reduced < min[j]!) {
          min[j] = reduced;
          previous[j] = j0;
        }
        if (min[j]! < delta) {
          delta = min[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= width; j++) {
        if (used[j]) {
          u[rowOf[j]!]! += delta;
          v[j]! -= delta;
        } else min[j]! -= delta;
      }
      j0 = j1;
    } while (rowOf[j0] !== 0);
    while (j0 !== 0) {
      rowOf[j0] = rowOf[previous[j0]!]!;
      j0 = previous[j0]!;
    }
  }
  const result = new Array<number>(rows).fill(width);
  for (let j = 1; j <= width; j++) if (rowOf[j]) result[rowOf[j]! - 1] = j - 1;
  return result;
}

function dist(a: { x: number; y: number }, b: FrameDart): number {
  return Math.hypot(a.x - b.boardX, a.y - b.boardY);
}
