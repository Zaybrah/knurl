import type { GameCommand } from "@knurl/protocol";
import type { Dart, GameState } from "@knurl/rules";
import { RULES } from "./rules";
import { VisitMerge, type Change } from "./visit-merge";

type FromCamera = Extract<GameCommand, { type: "throw" | "takeout" }>;

/** What a camera counts as one visit: its darts between two takeouts, and the turn they belong to. */
interface View {
  member: string;
  game: string;
  visit: number;
  turn: number;
  /** A dart of this visit wasn't added, because a person had changed the visit since. */
  turnedAway?: boolean;
  /** The turn whose darts it saw come out, without ending it: what it sees next is for the turn after that. */
  sawOut?: number;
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

/** More than the cameras of a full room, each restarted a few times. */
const MAX_VIEWS = 64;
/** Of the current turn and those just before it. */
const MAX_TOUCHES = 100;
/** A report on its way can cross what a person does, by about this much. */
export const CROSSED_MS = 2000;

/** The darts of the current turn; none for a visit entered as a total. */
const dartsOf = (s: GameState): readonly Dart[] => {
  const turn = s.log.turns[s.turnIndex];
  return Array.isArray(turn) ? turn : [];
};

/**
 * What a room's cameras have reported in the current and the previous turn, and which turn each camera is
 * looking at. In memory only: after a restart a camera's earlier darts are matched by position alone.
 */
export class CameraVisits {
  private readonly merges = new Map<number, VisitMerge>();
  private readonly views = new Map<string, View>();
  private touches: Touch[] = [];

  /**
   * The camera's visit this command belongs to, and its turn (-1 when that is over for good). With several
   * cameras a visit keeps the turn it had at its first report, so a late report never lands on the next player.
   * A camera that is alone is taken at its word (`expect`), as is one without `view`, which is known by its
   * connection.
   */
  visitOf(member: string, cmd: FromCamera, game: string, current: number, alone: boolean) {
    if (!cmd.view) {
      this.remember(member, { member, game, visit: 0, turn: current });
      return { camera: member, visit: 0, turn: current };
    }
    const { id: camera, visit } = cmd.view;
    // Without `expect` a camera means now; made for another game, it is too late.
    const expected = cmd.expect === undefined ? current : cmd.expect.game === game ? cmd.expect.turn : -1;
    const known = this.views.get(camera);
    if (known && visit <= known.visit && !alone) {
      known.member = member;
      // A visit from before the one we know, or one that began in a game that has since been replaced, is over.
      return { camera, visit, turn: visit === known.visit && known.game === game ? known.turn : -1 };
    }
    const sameVisit = known?.game === game && known.visit === visit && known.turn === expected;
    this.remember(camera, {
      member,
      game,
      visit,
      turn: expected,
      ...(sameVisit && known.turnedAway && { turnedAway: true }),
      ...(known?.game === game && known.sawOut !== undefined && { sawOut: known.sawOut }),
    });
    return { camera, visit, turn: expected };
  }

  private remember(id: string, view: View): void {
    // Re-inserting keeps the map in order of use, so the longest unused one is dropped first.
    this.views.delete(id);
    this.views.set(id, view);
    if (this.views.size > MAX_VIEWS) this.views.delete(this.views.keys().next().value!);
  }

  /** Whether another connected camera has reported a dart in this turn or the one before. */
  othersWatching(member: string, game: string, connected: (member: string) => boolean): boolean {
    return [...this.views.values()].some(
      (v) => v.member !== member && v.game === game && this.merges.has(v.turn) && connected(v.member),
    );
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

  /** A camera saw an empty board after this turn's darts, whether or not that ends the turn. */
  tookOut(turn: number): void {
    for (const [t, merge] of this.merges) if (t <= turn) merge.tookOut();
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

  /**
   * The held darts of the current turn that count now, because no other camera is left to confirm them: then the
   * rules for one camera apply. Not when a person changed the visit since: they have seen what was missing.
   */
  release(state: GameState, now: number, watching: (except: string) => boolean): Change[] {
    const merge = this.merges.get(state.turnIndex);
    if (!merge || state.finished || state.turnClosed) return [];
    return merge.release(
      (camera, held) =>
        !this.touches.some((t) => t.turn === state.turnIndex && t.at >= held.at) &&
        !watching(this.views.get(camera)?.member ?? camera),
      now,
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
    if (view) view.sawOut = turn;
  }

  turnEnded(turn: number): void {
    for (const v of this.views.values()) if (v.sawOut === turn && v.turn === turn) v.turn = turn + 1;
  }

  newGame(): void {
    this.merges.clear();
    this.touches = [];
  }

  /** Something other than a camera's report changed the game. `seq`: the state that follows from it. */
  changed(cmd: GameCommand, before: GameState, after: GameState, seq: number, at: number): void {
    // An undo that only takes back a Next changes no dart.
    const sameTurn = after.turnIndex === before.turnIndex;
    if (cmd.type === "correct" || cmd.type === "throw" || cmd.type === "visit" || (cmd.type === "undo" && sameTurn)) {
      const turn = cmd.type === "correct" ? cmd.turn : before.turnIndex;
      this.touches.push({ turn, seq, at, camera: cmd.type === "throw" ? cmd.view?.id : undefined });
      this.touches = this.touches.slice(-MAX_TOUCHES);
    }
    // What someone changed in a turn that was undone doesn't matter for the turn that comes in its place.
    this.touches = this.touches.filter((t) => t.turn <= after.turnIndex);
    if (cmd.type === "takeout") this.turnEnded(before.turnIndex);
    // So it knows where a corrected dart was, also when no camera has reported anything since a server restart.
    if (cmd.type === "correct" && cmd.turn === before.turnIndex) this.current(before);
    if (cmd.type === "throw") this.current(before).tapped(cmd.dart);
    else if (cmd.type === "correct") this.merges.get(cmd.turn)?.corrected(cmd.index, cmd.dart);
    else if (cmd.type === "undo" && after.turnIndex === before.turnIndex) this.merges.get(before.turnIndex)?.undoLast();
    // A turn that was undone doesn't exist any more: what the cameras see now belongs to the one that is back.
    for (const v of this.views.values()) if (v.turn > after.turnIndex) v.turn = after.turnIndex;
    for (const turn of this.merges.keys()) if (turn > after.turnIndex) this.merges.delete(turn);
    if (after.turnIndex < before.turnIndex) this.current(after, true);
    this.merges.get(after.turnIndex)?.align(dartsOf(after));
  }
}
