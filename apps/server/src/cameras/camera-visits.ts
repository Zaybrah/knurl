import type { GameCommand } from "@knurl/protocol";
import type { Dart, GameState } from "@knurl/rules";
import { RULES } from "./rules";
import { VisitMerge } from "./visit-merge";

type FromCamera = Extract<GameCommand, { type: "throw" | "takeout" }>;

/** What a camera counts as one visit: its darts between two takeouts, and the turn they belong to. */
interface View {
  member: string;
  game: string;
  visit: number;
  turn: number;
}

/** More than the cameras of a full room, each restarted a few times. */
const MAX_VIEWS = 64;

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
    this.remember(camera, { member, game, visit, turn: expected });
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

  /** A camera saw an empty board, whether or not that ends the turn. */
  tookOut(): void {
    for (const merge of this.merges.values()) merge.tookOut();
  }

  newGame(): void {
    this.merges.clear();
  }

  /** Something other than a camera's report changed the game. */
  changed(cmd: GameCommand, before: GameState, after: GameState): void {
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
