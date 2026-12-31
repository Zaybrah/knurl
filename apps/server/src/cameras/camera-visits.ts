import type { CameraStatus, GameCommand } from "@knurl/protocol";
import { boardOf, DARTS_PER_TURN, dartsIn, isComputer, type Dart, type GameConfig, type GameState } from "@knurl/rules";
import { RULES } from "./rules";
import type { Sighting } from "./sighting";
import { VisitMerge } from "./visit-merge";

type FromCamera = Extract<GameCommand, { type: "throw" | "takeout" }>;

/** What a camera counts as one visit: its darts between two takeouts, and the turn they belong to. */
interface View {
  member: string;
  game: string;
  visit: number;
  turn: number;
  /** When it saw these darts come out. */
  out?: number;
  /** The turn whose darts it saw come out before these, and when. */
  before?: { turn: number; out: number };
  /** That ends its turn, at once or after waiting for another camera. */
  waits?: boolean;
  /** These are the darts of the turn before, still in the board: it thought that it was empty. */
  seenAgain?: boolean;
  /** These can be the darts of a turn that a correction took away: they are nobody's. */
  dropped?: boolean;
  /** A dart of this visit wasn't added, because a person had changed the visit since. */
  turnedAway?: boolean;
  /** The turn whose darts it saw come out, without ending it: what it sees next is for the turn after that. */
  sawOut?: number;
}

/** The darts of one visit that a camera saw in a turn of the computer. */
interface Early {
  visit: number;
  darts: Sighting[];
  /** It saw one of them while it was offline. */
  queued: boolean;
  /** They are all of the turn before: that was over before this camera saw them. */
  areOld: boolean;
}

/** A person tapped, corrected or undid a dart of a turn, or entered it as a total. */
interface Touch {
  turn: number;
  /** The state it led to. */
  seq: number;
  at: number;
  /** Done on this camera's own screen. It sends everything in order, so what it saw before came before. */
  camera?: string | undefined;
}

/** Where the game was when a camera began to ask whether the darts are out. */
export interface Question {
  game: string;
  turn: number;
  darts: number;
}

/** More than the cameras of a full room, each restarted a few times. */
const MAX_VIEWS = 64;
/** Of the current turn and those just before it. */
const MAX_TOUCHES = 100;
/** A report on its way can cross what a person does, by about this much. */
export const CROSSED_MS = 2000;
/**
 * How long a takeout waits for another camera that still sees darts. A camera that was wrong sees them again well
 * before this; after it the takeout was real, and the other one sees a dart that isn't there.
 */
export const TAKEOUT_WAIT_MS = 5000;
/** Cameras repeat their status every 3 seconds; one that is silent for this long isn't watching. */
export const STATUS_STALE_MS = 8000;
/** A camera that thought the board was empty reports the darts in it again within this time. */
export const SEEN_AGAIN_MS = 5000;

/** The darts of the current turn; none for a visit entered as a total. */
const dartsOf = (s: GameState): readonly Dart[] => {
  const turn = s.log.turns[s.turnIndex];
  return Array.isArray(turn) ? turn : [];
};

/** Whether somebody throws his darts in this board. `board`: undefined when there is only one. Nobody throws for the computer. */
export const throwsAt = (config: GameConfig, player: number, board: number | undefined): boolean =>
  !isComputer(config, player) && (board === undefined || boardOf(config, player) === board);

/**
 * What the cameras at one board have reported in the current and the previous turn, which turn each camera is looking at
 * and whether it can see the board. In memory only: after a restart a camera's earlier darts are matched by
 * position alone.
 *
 * In a match between two homes there is one for each board, and it only hears of its own turns. In a turn at the other
 * board nothing that these cameras see counts, as in one of the computer.
 */
export class CameraVisits {
  private readonly merges = new Map<number, VisitMerge>();
  private readonly views = new Map<string, View>();
  private touches: Touch[] = [];
  /** By connection. One that switched its camera off stays here: it isn't one that never says what it sees. */
  private readonly statuses = new Map<
    string,
    { status: CameraStatus | "off"; at: number; view?: string | undefined; asks?: Question | null; doubts?: boolean }
  >();
  private turn = { index: -1, since: 0 };
  /**
   * A correction took away the turn whose darts are in the board, and the turn before it goes on. Until the board has been
   * empty, nothing that a camera sees there is for that turn.
   */
  private nobodys = false;
  /** The turn that a correction went back to, the one that was on before it, and the state that it led to. */
  private reopened: { turn: number; from: number; seq: number } | null = null;
  /** Nobody knows whose darts the cameras see (see wasAway). Until somebody ends the turn, they count for no one. */
  private lost = false;
  /** What each camera last saw in a turn of the computer. */
  private readonly early = new Map<string, Early>();
  /** In a match between two homes: a dart too many, seen after a full turn here, and in which turn that was. */
  private fourth: { turn: number; dart: Dart } | null = null;
  /** The last darts of the game before this one, and when this one started. */
  private before: { merges: readonly VisitMerge[]; at: number } | null = null;

  /** `board`: which one in a match between two homes. Undefined when there is only one. */
  constructor(private readonly board?: number) {}

  /** Whether this turn is played at this board. With one board every turn is, also one of the computer. */
  private isOwn({ log, turns }: GameState, turn: number): boolean {
    return this.board === undefined || boardOf(log.config, turns[turn]?.player ?? -1) === this.board;
  }

  /** The turn at this board before this one, or -1. */
  private turnBefore(state: GameState, turn: number): number {
    let before = turn - 1;
    while (before >= 0 && !this.isOwn(state, before)) before--;
    return before;
  }

  /**
   * The camera's visit this command belongs to, and its turn (-1 when that is over for good). With several
   * cameras a visit keeps the turn it had at its first report, so a late report never lands on the next player.
   * A camera that is alone is taken at its word (`expect`), as is one without `view`, which is known by its
   * connection.
   */
  visitOf(member: string, cmd: FromCamera, game: string, current: number, alone: boolean) {
    // It sees darts, whatever it said last: its next status can be up to a second away.
    const said = this.statuses.get(member);
    if (said && cmd.type === "throw") said.doubts = false;
    if (!cmd.view) {
      this.remember(member, { member, game, visit: 0, turn: current });
      return { camera: member, visit: 0, turn: current, isNew: false };
    }
    const { id: camera, visit } = cmd.view;
    if (this.nobodys || this.lost) {
      // Also for a camera that starts now, or that sees one of those darts later than another one did.
      this.remember(camera, { member, game, visit, turn: -1, dropped: true });
      return { camera, visit, turn: -1, isNew: false };
    }
    // Without `expect` a camera means now; made for another game, it is too late.
    let expected = cmd.expect === undefined ? current : cmd.expect.game === game ? cmd.expect.turn : -1;
    const last = this.views.get(camera);
    // In a new game it starts afresh, also when darts of the old one are still in the board.
    const known = last?.game === game || expected === -1 ? last : undefined;
    // Between two homes darts often stay in the board during the other one's turn. When they come out after that, in the
    // next turn here, they are still of the turn that they were thrown in.
    if (this.board !== undefined && cmd.type === "takeout") {
      if (known?.visit === visit && known.turn < expected) return { camera, visit, turn: known.turn, isNew: false };
      // Or they were thrown while the other home was up.
      if (known?.visit !== visit && this.early.get(camera)?.visit === visit)
        return { camera, visit, turn: -1, isNew: false };
    }
    if (known && visit <= known.visit && (!alone || known.seenAgain || known.dropped)) {
      known.member = member;
      // A visit from before the one we know is over, and so is one made for a game that has since been replaced.
      const isOver = visit !== known.visit || expected === -1;
      return { camera, visit, turn: isOver ? -1 : known.turn, isNew: false };
    }
    // It saw the darts of that turn come out. It may not know yet that the turn is over, or not know that it isn't.
    const tookThemOut = known?.game === game && visit > known.visit && known.out !== undefined;
    if (tookThemOut && known.waits && expected === known.turn && known.turn < current) expected++;
    else if (tookThemOut && known.waits && expected === current + 1 && known.turn === current) expected = current;
    const sameVisit = known?.game === game && known.visit === visit && known.turn === expected;
    this.remember(camera, {
      member,
      game,
      visit,
      turn: expected,
      ...(sameVisit && known.turnedAway && { turnedAway: true }),
      ...(tookThemOut && { before: { turn: known.turn, out: known.out! } }),
      ...(known?.game === game && known.sawOut !== undefined && { sawOut: known.sawOut }),
    });
    return { camera, visit, turn: expected, isNew: !known || visit > known.visit };
  }

  private remember(id: string, view: View): void {
    // A phone looks through one camera: what it reported before a restart no longer says what it sees now.
    for (const [other, v] of this.views) if (v.member === view.member) this.views.delete(other);
    this.views.delete(id);
    this.views.set(id, view);
    if (this.views.size > MAX_VIEWS) this.views.delete(this.views.keys().next().value!);
  }

  /**
   * `asks`: whether the darts are out, null when that is about a visit that is over. It is about the first one it had.
   * `doubts`: it doesn't know that now, whether it asks yet or not.
   */
  setStatus(
    member: string,
    status: CameraStatus | "off",
    view: string | undefined,
    now: number,
    asks?: Question | null,
    doubts = false,
  ): void {
    // After a reconnect the same camera has a new connection.
    const known = view === undefined ? undefined : this.views.get(view);
    if (known) known.member = member;
    const before = this.statuses.get(member)?.asks;
    this.statuses.set(member, {
      status,
      at: now,
      view,
      doubts,
      ...(asks !== undefined && { asks: before === undefined ? asks : before }),
    });
  }

  /** A phone that only taps says so when it connects. One that hasn't said anything yet may well be a camera. */
  isOff(member: string): boolean {
    return this.statuses.get(member)?.status === "off";
  }

  left(member: string): void {
    this.statuses.delete(member);
  }

  private isWatching(member: string, now: number): boolean {
    const s = this.statuses.get(member);
    return s?.status === "watching" && now - s.at <= STATUS_STALE_MS;
  }

  /**
   * Whether another camera can see the board. One that never says so counts when it is connected and reported a
   * dart in this turn or the one before.
   */
  othersWatching(member: string, game: string, now: number, connected: (member: string) => boolean): boolean {
    if ([...this.statuses.keys()].some((m) => m !== member && this.isWatching(m, now))) return true;
    return [...this.views.values()].some(
      (v) =>
        v.member !== member &&
        v.game === game &&
        !this.statuses.has(v.member) &&
        // -1: its takeout was undone, or ended nothing.
        (v.turn === -1 || this.merges.has(v.turn)) &&
        connected(v.member),
    );
  }

  /**
   * Whether a camera that can see the board reported darts in this turn and hasn't seen them come out. Not one that
   * doubts it: it doesn't see them any more.
   */
  private stillSeesDarts(state: GameState, game: string): boolean {
    return [...this.views.values()].some((v) => {
      const s = this.statuses.get(v.member);
      const mayHaveMissedIt = v.game === game && v.turn === state.turnIndex && v.out === undefined;
      return mayHaveMissedIt && s?.status === "watching" && !s.doubts;
    });
  }

  /** Whether this camera asks about the visit as it is now. It can repeat an old question until it knows better. */
  private asks(member: string, state: GameState, game: string): boolean {
    const asks = this.statuses.get(member)?.asks;
    return asks?.game === game && asks.turn === state.turnIndex && asks.darts === dartsOf(state).length;
  }

  /**
   * The current turn, when a camera asks whether its darts are out and no other one may still see them, as on the camera
   * page (mayStillSee). Without darts there is nothing to ask, and after a leg there is a button for the next one.
   */
  dartsOut(state: GameState, game: string, now: number): number | undefined {
    if (state.legWinner !== null || state.finished || dartsOf(state).length === 0) return undefined;
    const watching = [...this.statuses.keys()].filter((m) => this.isWatching(m, now));
    const mayStillSee = watching.some((m) => this.statuses.get(m)!.asks === undefined);
    return !mayStillSee && watching.some((m) => this.asks(m, state, game)) ? state.turnIndex : undefined;
  }

  /** This camera saw the darts of its visit come out. `waits`: that ends the current turn, now or in a moment. */
  tookOut(view: { id: string; visit: number }, now: number, waits: boolean): void {
    const known = this.views.get(view.id);
    if (known?.visit === view.visit) Object.assign(known, { out: now, waits });
  }

  /** A camera saw this dart in this turn of the computer, or of the other board. */
  threwEarly({ id, visit }: { id: string; visit: number }, sighting: Sighting, state: GameState, turn: number): void {
    const known = this.early.get(id);
    const before = known?.visit === visit ? known : { darts: [], queued: false };
    // One more than a visit has says enough.
    const darts = [...before.darts, sighting].slice(0, DARTS_PER_TURN + 1);
    const areOld = this.areFromBefore({ id, visit }, darts, this.turnBefore(state, turn), sighting.at);
    this.early.delete(id);
    this.early.set(id, { visit, darts, queued: before.queued || sighting.queued === true, areOld });
    if (this.early.size > MAX_VIEWS) this.early.delete(this.early.keys().next().value!);
  }

  /**
   * Whether these are the darts of `turn`, the one before this one, which people tapped or another camera saw, and this one
   * sees only now. All of them: with one that differs it can be a new visit. And not once another camera saw them come
   * out, apart from a report on its way.
   */
  private areFromBefore(view: { id: string; visit: number }, darts: Sighting[], turn: number, now: number): boolean {
    const isOut = [...this.views].some(
      ([id, v]) => id !== view.id && v.turn === turn && v.out !== undefined && now - v.out > CROSSED_MS,
    );
    return !isOut && (this.merges.get(turn)?.hasAll(view.id, view.visit, darts) ?? false);
  }

  /**
   * With more people than one: darts came out without ending a turn, and somebody had thrown them in the computer's turn. A
   * whole visit, or one of which the camera saw a part while it was offline: then people are further than the score, and the next dart can be
   * anybody's. One or two that somebody pulls out again are only thrown too early, and those of the turn before say
   * nothing.
   */
  earlyOut({ id, visit }: { id: string; visit: number }, queued: boolean): void {
    const known = this.early.get(id);
    if (known?.visit !== visit) return;
    this.early.delete(id);
    if (known.areOld) return;
    if (queued || known.queued || known.darts.length >= DARTS_PER_TURN) this.lost = true;
  }

  /** The same during a turn of the computer, in which nothing that a camera sees counts. */
  sawOutLater({ id, visit }: { id: string; visit: number }, now: number): void {
    const known = this.views.get(id);
    if (!known || visit < known.visit) return;
    known.out ??= now;
    this.boardIsEmpty(known.turn);
  }

  /** Whether a camera still sees the darts of this turn, which is over, and none has seen them come out. */
  dartsLeftIn(turn: number, game: string, now: number): boolean {
    // -1 is a visit that is over, not the turn before the first one.
    if (turn < 0) return false;
    const views = [...this.views].filter(([, v]) => v.game === game && v.turn === turn);
    if (views.some(([, v]) => v.out !== undefined)) return false;
    return views.some(([id, { member }]) => {
      const s = this.statuses.get(member);
      // With another view it started again since, and what it sees now is another matter.
      return this.isWatching(member, now) && !s!.doubts && (s!.view === undefined || s!.view === id);
    });
  }

  /**
   * Whether this dart, seen in a turn of the other board, can still be one of the last turn here: it is where one of
   * those landed, and no camera saw them come out.
   */
  mayBeFromBefore(dart: Dart, state: GameState): boolean {
    const turn = this.turnBefore(state, state.turnIndex);
    const isOut = [...this.views.values()].some((v) => v.turn === turn && v.out !== undefined);
    return !isOut && (this.merges.get(turn)?.knows({ ...dart, at: 0 }) ?? false);
  }

  /** Whether what is in the board now belongs to no turn. */
  get areNobodys(): boolean {
    return this.nobodys || this.lost;
  }

  /**
   * The only camera was away after a correction went back to this turn, and saw the darts of a later one come out. For the
   * game that later turn never began, because the camera couldn't say that the one before it was over. So people are
   * further than the score, and the next dart can be anybody's. `seen`: the last state that the camera had. When that is
   * from before the correction, the turns that it took away did begin.
   */
  wasAway(tookOut: number, current: number, seen: number): void {
    const back = this.reopened;
    if (back?.turn !== current) return;
    const last = seen < back.seq ? back.from : current;
    if (tookOut > last) this.lost = true;
  }

  /** The takeout just seen was for a turn without darts, so it must not end that turn once it has some. */
  nothingToEnd(view: { id: string }): void {
    const known = this.views.get(view.id);
    if (known) known.turn = -1;
  }

  /**
   * The camera whose takeout ends the current turn now, if any. A complete visit ends at the first one. An
   * unfinished one waits a few seconds while another camera still sees darts: ending it too early would give the
   * rest of this player's darts to the next.
   */
  takeoutDue(state: GameState, game: string, now: number): { member: string } | undefined {
    if (state.finished) return undefined;
    const isDue = (out: number) =>
      state.turnClosed || now - out >= TAKEOUT_WAIT_MS || !this.stillSeesDarts(state, game);
    return [...this.views.values()].find((v) => this.isWaiting(v, state, game) && isDue(v.out!));
  }

  /** When the first takeout that waits no longer has to, if any does. */
  waitsUntil(state: GameState, game: string): number | undefined {
    const outs = [...this.views.values()].filter((v) => this.isWaiting(v, state, game)).map((v) => v.out!);
    return outs.length ? Math.min(...outs) + TAKEOUT_WAIT_MS : undefined;
  }

  private isWaiting(v: View, state: GameState, game: string): boolean {
    return v.game === game && v.turn === state.turnIndex && v.waits === true;
  }

  /**
   * Whether a camera whose takeout waits now sees a dart that nobody saw in that visit. A camera that was wrong sees
   * the same darts again first, so this one is the next player's.
   */
  isNextPlayers(view: FromCamera["view"], sighting: Sighting, state: GameState, game: string): boolean {
    const known = view && this.views.get(view.id);
    if (!known || view.visit <= known.visit || !this.isWaiting(known, state, game)) return false;
    return !this.current(state).knows(sighting);
  }

  /**
   * Whether a camera's first dart of a visit is one from the turn that just ended, still in the board: another
   * camera that is here saw it too, and never saw it come out, even if it can't see the board just now. Then the
   * camera's visit is that one, and its takeout ends nothing.
   */
  isFromLastTurn(view: string, sighting: Sighting, state: GameState, game: string): boolean {
    const now = sighting.at;
    const known = this.views.get(view);
    if (this.turn.index !== state.turnIndex || !known) return false;
    const last = Math.max(...[...this.merges.keys()].filter((t) => t < state.turnIndex));
    // A page that starts at visit 1 saw an empty board first.
    if (!known.before && known.visit > 0) return false;
    // Without a takeout of its own, someone pressed Next while the darts were still in the board.
    const since = known.before?.turn === last ? known.before.out : this.turn.since;
    if (now - since > SEEN_AGAIN_MS || this.current(state).knows(sighting)) return false;
    if (!this.merges.get(last)?.knows(sighting)) return false;
    const other = [...this.views.values()].some(
      (v) =>
        v.member !== known.member &&
        v.game === game &&
        v.turn === last &&
        v.out === undefined &&
        (this.statuses.get(v.member)?.status ?? "off") !== "off",
    );
    if (!other) return false;
    Object.assign(known, { turn: last, seenAgain: true });
    return true;
  }

  /**
   * Whether a dart is one of the last game's, still in the board when someone started a new one right away: another
   * camera saw it or a person tapped it, and this camera only sees it now. By the server's own clock, and one to one:
   * a camera that already reported the old dart sees a new one beside it.
   */
  isFromLastGame(camera: string, visit: number, sighting: Sighting): boolean {
    if (!this.before || sighting.at - this.before.at > SEEN_AGAIN_MS) return false;
    return this.before.merges.some((merge) => this.isOf(merge, camera, visit, sighting));
  }

  private isOf(merge: VisitMerge, camera: string, visit: number, sighting: Sighting): boolean {
    // It saw an empty board since. That was a mistake if another camera still sees the dart.
    if (merge.hasEarlierVisit(camera, visit)) {
      const stillSees = (o: { camera: string; visit: number }) => {
        const view = this.views.get(o.camera);
        return view?.visit === o.visit && view.out === undefined && this.statuses.get(view.member)?.status !== "off";
      };
      if (!merge.othersThatSaw(camera, sighting).some(stillSees)) return false;
    }
    return merge.report(camera, sighting, { othersWatching: true, visit, confirmOnly: true }).outcome === "merged";
  }

  /**
   * Whether a takeout from a detector without `view` is for darts whose turn is already over: another camera
   * was first. Without this the next player would be passed over.
   */
  alreadyEnded(member: string, state: GameState, game: string, connected: (member: string) => boolean): boolean {
    const mine = this.views.get(member);
    if (!mine || mine.game !== game || mine.turn === state.turnIndex) return false;
    const others = [...this.views.values()].some(
      (v) => v.member !== member && v.game === game && v.turn === mine.turn && connected(v.member),
    );
    return others && !state.turnClosed && dartsOf(state).length === 0;
  }

  /** The merged visit of the current turn. */
  current(state: GameState, gone = false): VisitMerge {
    let merge = this.merges.get(state.turnIndex);
    if (!merge) {
      merge = new VisitMerge(RULES);
      merge.align(dartsOf(state), gone);
      this.merges.set(state.turnIndex, merge);
      for (const turn of [...this.merges.keys()].sort((a, b) => b - a).slice(2)) this.merges.delete(turn);
    }
    return merge;
  }

  /**
   * The turn in which the cameras saw a fourth dart: this one, or the last one until this one has a dart. In a turn of the
   * computer nobody has thrown since.
   */
  fourthDart(state: GameState): number | undefined {
    if (state.finished) return undefined;
    const now = state.log.turns[state.turnIndex];
    const turns = [state.turnIndex];
    const isHere = (t: { player: number }) => throwsAt(state.log.config, t.player, this.board);
    const before = state.turns.slice(0, -1).findLast(isHere);
    const isEmpty = Array.isArray(now) && now.length === 0;
    if (before && (isEmpty || !isHere(state.turns.at(-1)!))) turns.push(before.turn);
    return turns.find((t) => this.merges.get(t)?.hasFourthDart);
  }

  /**
   * A camera saw this dart here after the last full turn, and it hasn't seen the darts of that turn come out. Then one of
   * the three was probably none, and that ended the turn too early. For one camera as well: between two homes the turn is
   * over before anybody has looked. Not once a person has changed that turn.
   */
  sawFourth(view: { id: string }, dart: Dart, state: GameState): void {
    const turn = this.lastFull(state);
    const known = this.views.get(view.id);
    const merge = this.merges.get(turn);
    if (known?.turn !== turn || known.out !== undefined) return;
    if (merge?.isFullByCameras && !merge.knows({ ...dart, at: 0 })) this.fourth ??= { turn, dart };
  }

  /** The turn here that is on, or the last one while the other home is up. */
  private lastFull(state: GameState): number {
    return this.isOwn(state, state.turnIndex) ? state.turnIndex : this.turnBefore(state, state.turnIndex);
  }

  /** The turn here in which there was a dart too many, and that dart. Until the next turn here begins. */
  fourthHere(state: GameState): { turn: number; dart: Dart } | undefined {
    if (state.finished) return undefined;
    const turn = this.lastFull(state);
    const merge = this.merges.get(turn);
    if (merge?.hasFourthDart) return { turn, dart: merge.heldDarts.find((h) => h.reason === "full")!.dart };
    if (this.fourth?.turn !== turn) this.fourth = null;
    return merge?.isFullByCameras && this.fourth ? this.fourth : undefined;
  }

  /** Whether a camera still sees the darts of the last turn here that is over. */
  seesDartsLeft(state: GameState, game: string, now: number): boolean {
    return this.dartsLeftIn(this.turnBefore(state, state.turnIndex), game, now);
  }

  /** The board is empty after this turn's darts: a camera says so, and none that is watching still sees them. */
  boardIsEmpty(turn: number): void {
    this.nobodys = false;
    for (const [t, merge] of this.merges) if (t <= turn) merge.boardIsEmpty();
  }

  /**
   * Whether a person changed this turn after the camera saw what it reports. One that is connected all along may
   * have sent it just before it could know: that only crossed. `joined`: the state it got when it connected, so
   * a report from before that was made while it was offline.
   */
  isOutdated(view: FromCamera["view"], turn: number, joined: number, now: number): boolean {
    const seen = view?.seq;
    if (seen === undefined) return false;
    return this.touches.some(
      (t) => t.turn === turn && t.seq > seen && t.camera !== view!.id && (seen < joined || now - t.at > CROSSED_MS),
    );
  }

  /** A dart of this camera's visit wasn't added because of what a person did. */
  turnAway(camera: string): void {
    const view = this.views.get(camera);
    if (view) view.turnedAway = true;
  }

  hasTurnedAway(camera: string): boolean {
    return this.views.get(camera)?.turnedAway ?? false;
  }

  /** This camera saw the darts of a turn come out, but a person has to end that turn. */
  leftToPerson(camera: string, turn: number): void {
    const view = this.views.get(camera);
    if (view) Object.assign(view, { sawOut: turn, waits: false });
  }

  /** Not when the computer's turn ends, or one at the other board: that says nothing about who throws here. */
  turnEnded(turn: number): void {
    this.lost = false;
    for (const v of this.views.values()) if (v.sawOut === turn && v.turn === turn) v.turn = turn + 1;
  }

  /** `thrown`: the darts that can still be in the board, when they were thrown for the bull. */
  newGame(now: number, thrown?: readonly VisitMerge[]): void {
    const last = [...this.merges].sort(([a], [b]) => b - a).find(([, merge]) => merge.darts.length > 0);
    const merges = thrown ?? (last ? [last[1]] : []);
    this.before = merges.length > 0 ? { merges, at: now } : null;
    this.merges.clear();
    this.touches = [];
    this.nobodys = this.lost = false;
    this.early.clear();
    this.reopened = this.fourth = null;
    this.turn = { index: -1, since: 0 };
  }

  /** The game changed: notes when a turn begins. Only for one at this board. */
  turnIs(index: number, now: number): void {
    // Somebody ended the turn that goes on.
    if (index > this.turn.index) this.nobodys = false;
    if (index !== this.turn.index) this.turn = { index, since: now };
  }

  /** Something other than a camera's report changed the game. `seq`: the state that follows from it. */
  changed(cmd: GameCommand, before: GameState, after: GameState, seq: number, at: number): void {
    // An undo that only takes back a Next changes no dart.
    const sameTurn = after.turnIndex === before.turnIndex;
    // Taking a dart out of a turn that is over makes it a miss.
    const fixed =
      cmd.type === "correct"
        ? cmd
        : cmd.type === "remove" && cmd.turn !== before.turnIndex
          ? { ...cmd, dart: { segment: "MISS" as const } }
          : null;
    const takenOut = cmd.type === "remove" && !fixed;
    const isBack = after.turnIndex < before.turnIndex;
    const turn = fixed?.turn ?? before.turnIndex;
    // Only about a turn at the other board.
    if (!isBack && !this.isOwn(before, turn)) return;
    /** Whether the turn that is on now is played here. */
    const isOn = this.isOwn(after, after.turnIndex);
    /** Darts of a turn that is gone, that can still be in the board. Before the cameras are told of the change. */
    const left = fixed && isBack ? this.leftIn(before, after.turnIndex) : 0;
    const touches =
      fixed || takenOut || cmd.type === "throw" || cmd.type === "visit" || (cmd.type === "undo" && sameTurn);
    if (touches) {
      this.touches.push({ turn, seq, at, camera: cmd.type === "throw" ? cmd.view?.id : undefined });
      this.touches = this.touches.slice(-MAX_TOUCHES);
    }
    // What someone changed in a turn that was undone doesn't matter for the turn that comes in its place.
    this.touches = this.touches.filter((t) => t.turn <= after.turnIndex);
    if (cmd.type === "takeout") this.turnEnded(before.turnIndex);
    // So it knows where a corrected dart was, also when no camera has reported anything since a server restart.
    if (fixed?.turn === before.turnIndex) this.current(before);
    if (cmd.type === "throw") this.current(before).tapped(cmd.dart);
    else if (fixed) this.merges.get(fixed.turn)?.corrected(fixed.index, fixed.dart);
    // The game can be back where a camera asked: it has to ask again.
    if (cmd.type === "undo" || takenOut) for (const s of this.statuses.values()) if (s.asks) s.asks = null;
    if (cmd.type === "undo" && sameTurn) this.merges.get(before.turnIndex)?.undoLast();
    if (takenOut) this.current(before).takenOut(cmd.index);
    // Someone wants to go on with this visit: a takeout from before that no longer ends it.
    // With two boards that says nothing about an earlier turn at this one: its darts are out.
    const isAgain = (v: View) => this.board === undefined || v.turn >= after.turnIndex;
    if (cmd.type === "undo" || isBack)
      for (const v of this.views.values()) if (v.out !== undefined && isAgain(v)) v.turn = -1;
    if (left > 0) {
      this.nobodys = true;
      for (const v of this.views.values()) Object.assign(v, { turn: -1, dropped: true });
    }
    if (fixed && isBack) this.reopened = { turn: after.turnIndex, from: before.turnIndex, seq };
    // Nothing can be added to a complete turn. So then the darts that come out end it, whoever they were.
    if (this.nobodys && after.turnClosed && isOn) {
      this.nobodys = false;
      for (const v of this.views.values())
        if (v.dropped && v.out === undefined) Object.assign(v, { turn: after.turnIndex, dropped: false });
    }
    // A turn that was undone doesn't exist any more: what the cameras see now belongs to the one that is back.
    for (const v of this.views.values()) if (v.turn > after.turnIndex) v.turn = after.turnIndex;
    for (const turn of this.merges.keys()) if (turn > after.turnIndex) this.merges.delete(turn);
    if (isBack && isOn) this.current(after, true);
    this.merges.get(after.turnIndex)?.align(dartsOf(after));
  }

  /**
   * How many darts can still be in this board, of the turns after `turn` that a correction took away. With one board those
   * are the ones of the turn that was on. With two it can also be a turn before that, until a camera saw them come out.
   */
  private leftIn(before: GameState, turn: number): number {
    // The computer's darts are only in the score.
    const isHere = (i: number) => throwsAt(before.log.config, before.turns[i]?.player ?? -1, this.board);
    if (this.board === undefined) return isHere(before.turnIndex) ? dartsIn(before.log.turns[before.turnIndex]!) : 0;
    let last = before.turnIndex;
    while (last > turn && !isHere(last)) last--;
    const isOut = [...this.views.values()].some((v) => v.turn === last && v.out !== undefined);
    return last > turn && !isOut ? dartsIn(before.log.turns[last]!) : 0;
  }
}
