import type { GameSnapshot, Member } from "@knurl/protocol";
import { turnDarts, type GameState, type TurnSummary } from "@knurl/rules";
import { cut } from "./askFirst";
import { isElsewhere } from "./elsewhere";
import { currentTurn } from "./format";
import type { RoomConnection } from "./useRoom";

/** The other home without any device for so long is offline. One that drops out while another is there is no news. */
export const OFFLINE_MS = 5000;
/** After so long the match can be over for that home. */
export const LONG_OFFLINE_MS = 120_000;

/** The other home in a match between two, as this one sees it. */
export interface OtherHome {
  board: number;
  /** "Sanne's board". */
  name: string;
  isThere: boolean;
  /** Somebody there can enter scores: on a remote, or with a camera phone. */
  canEnter: boolean;
}

/** Null in a room for one home, and on a device that isn't at a board. */
export function otherHome({ board, boards, members }: Pick<RoomConnection, "board" | "boards" | "members">) {
  const other = board === undefined ? undefined : boards?.find((b) => b.board !== board);
  if (!other) return null;
  const theirs = members.filter((m: Member) => m.board === other.board);
  return {
    ...other,
    isThere: theirs.length > 0,
    canEnter: theirs.some((m) => m.role !== "scoreboard"),
  } satisfies OtherHome;
}

/** Whether a turn was played at this board. Always, in a game for one home. */
export const isOwn = (
  game: Pick<GameState, "log">,
  { player }: Pick<TurnSummary, "player">,
  board: number | undefined,
) => game.log.config.boards === undefined || game.log.config.boards[player] === board;

/** Who throws after this turn at the other board, or null when that is somebody here. Not after a leg: people start the next. */
export function upNextElsewhere(game: GameState, board: number | undefined): string | null {
  const { players, boards } = game.log.config;
  const next = (game.currentPlayer + 1) % players.length;
  const isNext = boards !== undefined && game.legWinner === null && !isElsewhere(game, board);
  return isNext && boards[next] !== board ? players[next]! : null;
}

/** What the remote says while the other home is up. */
export function remoteElsewhere({
  game,
  other,
  held,
  offline,
  fourth,
}: {
  game: GameState;
  /** Null on a device without a board. */
  other: OtherHome | null;
  held: RoomConnection["held"];
  /** The other home isn't connected: for a moment, or for long. */
  offline: "short" | "long" | null;
  /** The cameras saw a fourth dart in the last turn here. */
  fourth: boolean;
}): string {
  if (!other) return "Choose your board first.";
  const name = cut(game.log.config.players[game.currentPlayer]!);
  if (fourth)
    return turnDarts(currentTurn(game)) > 0
      ? `${name} has thrown already. Give the wrong dart the score of the missing one.`
      : "The cameras saw a 4th dart. Tap a wrong one to fix it.";
  if (offline === "long") return `${other.name} isn't back yet. Wait, or end the game under Game options.`;
  if (offline) return `${other.name} is offline. The match waits, and no dart is lost.`;
  if (!other.canEnter) return `Nobody can enter scores at ${other.name}.`;
  if (held) {
    if (held.complete || held.darts >= 3) return `${name} is throwing. Your turn is already entered.`;
    return `${name} is throwing. Your ${held.darts === 1 ? "dart counts" : `${held.darts} darts count`} when you're up.`;
  }
  return `${name} is throwing at ${other.name}.`;
}

/**
 * The board that let this device in at the other one, as long as nobody there has said that it is theirs. It only throws,
 * and what it can't do doesn't show on it. Null on any other device.
 */
export function letInBy({ clientId, members, boards }: Pick<RoomConnection, "clientId" | "members" | "boards">) {
  const isGuest = members.some((m: Member) => m.clientId === clientId && m.guest === true);
  return isGuest ? (boards?.find((b) => b.board === 1)?.name ?? null) : null;
}

/** What a start or an end of a game goes with: both homes can press it at the same moment, and then only one counts. */
export const follows = (boards: RoomConnection["boards"], snapshot: GameSnapshot | null) =>
  boards ? { follows: snapshot?.id ?? null } : {};
