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
   * The camera's visit this command belongs to: its key, and the turn (-1 when that is over for good). A visit
   * keeps the turn it had at its first report, so a late report never lands on the next player. A camera that
   * doesn't send `view` is known by its connection, and is always in the current turn.
   */
  visitOf(member: string, cmd: FromCamera, game: string, current: number): { key: string; turn: number } {
    if (!cmd.view) {
      this.remember(member, { member, game, visit: 0, turn: current });
      return { key: member, turn: current };
    }
    const { id, visit } = cmd.view;
    const key = `${id}/${visit}`;
    const known = this.views.get(id);
    if (known && visit <= known.visit) {
      known.member = member;
      // A visit from before the one we know, or one that began in a game that has since been replaced, is over.
      return { key, turn: visit === known.visit && known.game === game ? known.turn : -1 };
    }
    // Without `expect` a camera means now; made for another game, it is too late.
    const turn = cmd.expect === undefined ? current : cmd.expect.game === game ? cmd.expect.turn : -1;
    this.remember(id, { member, game, visit, turn });
    return { key, turn };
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
  current(state: GameState): VisitMerge {
    let merge = this.merges.get(state.turnIndex);
    if (!merge) {
      merge = new VisitMerge(RULES);
      merge.align(dartsOf(state));
      this.merges.set(state.turnIndex, merge);
      for (const turn of [...this.merges.keys()].sort((a, b) => b - a).slice(2)) this.merges.delete(turn);
    }
    return merge;
  }

  newGame(): void {
    this.merges.clear();
  }

  /** Something other than a camera's report changed the game. */
  changed(cmd: GameCommand, before: GameState, after: GameState): void {
    if (cmd.type === "throw") this.current(before).tapped(cmd.dart);
    else if (cmd.type === "correct") this.merges.get(cmd.turn)?.corrected(cmd.index, cmd.dart);
    else if (cmd.type === "undo" && after.turnIndex === before.turnIndex) this.merges.get(before.turnIndex)?.undoLast();
    for (const turn of this.merges.keys()) if (turn > after.turnIndex) this.merges.delete(turn);
    this.merges.get(after.turnIndex)?.align(dartsOf(after));
  }
}
