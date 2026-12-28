import type { GameSnapshot, Member } from "@knurl/protocol";
import { turnDarts, type GameState, type TurnSummary } from "@knurl/rules";
import { cut } from "./askFirst";
import { isElsewhere } from "./elsewhere";
import { CHECK_DARTS, currentTurn } from "./format";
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

/** Null in a room for one home, on a device that isn't at a board, and before anybody has joined: it has no name then. */
export function otherHome({ board, boards, members }: Pick<RoomConnection, "board" | "boards" | "members">) {
  const other = board === undefined ? undefined : boards?.find((b) => b.board !== board);
  if (!other?.name) return null;
  const theirs = members.filter((m: Member) => m.board === other.board);
  return {
    ...other,
    isThere: theirs.length > 0,
    canEnter: theirs.some((m) => m.role !== "scoreboard"),
  } satisfies OtherHome;
}

/** Somebody is at this board, but only with screens: nobody there can enter scores. */
export function onlyScreens(members: readonly Member[], board: number): boolean {
  const there = members.filter((m) => m.board === board);
  return there.length > 0 && there.every((m) => m.role === "scoreboard");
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

/** What the remote says while the other home is up. `isNews`: it keeps the match waiting, or asks something. */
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
}): { text: string; isNews: boolean } {
  const news = (text: string) => ({ text, isNews: true });
  const calm = (text: string) => ({ text, isNews: false });
  if (!other) return calm("Choose your board first.");
  const name = cut(game.log.config.players[game.currentPlayer]!);
  if (fourth)
    return news(
      turnDarts(currentTurn(game)) > 0
        ? `${name} has thrown already. Give the wrong dart the score of the missing one.`
        : "The cameras saw a 4th dart. Tap a wrong one to fix it.",
    );
  if (offline === "long") return news(`${other.name} isn't back yet. Wait, or end the game under Game options.`);
  if (offline) return news(`${other.name} is offline. The match waits, and no dart is lost.`);
  if (!other.canEnter) return news(`Nobody can enter scores at ${other.name}.`);
  if (held) {
    if (held.complete || held.darts >= 3) return calm(`${name} is throwing. Your turn is already entered.`);
    return calm(
      `${name} is throwing. Your ${held.darts === 1 ? "dart counts" : `${held.darts} darts count`} when you're up.`,
    );
  }
  return calm(`${name} is throwing at ${other.name}.`);
}

/**
 * The board that let this device in at the other one, as long as nobody there has said that it is theirs. It only throws,
 * and what it can't do doesn't show on it. Null on any other device.
 */
export function letInBy({ clientId, members, boards }: Pick<RoomConnection, "clientId" | "members" | "boards">) {
  const isGuest = members.some((m: Member) => m.clientId === clientId && m.guest === true);
  return isGuest ? (boards?.find((b) => b.board === 1)?.name ?? null) : null;
}

/**
 * The other home that is in while this one plays in its own room, or null. Nobody hears it during a game, and not between
 * its legs either. `wasIn`: it was in a moment ago. What stands below the message would jump with each short break.
 */
export const whoWaits = (
  waiting: RoomConnection["waiting"],
  game: Pick<GameState, "finished"> | null,
  wasIn = false,
): string | null =>
  waiting && (waiting.connected || wasIn) && (!game || game.finished) ? (waiting.name ?? null) : null;

/**
 * What the home that joined reads between games, while the first one isn't there. `seen`: it was there before. Then it can
 * have dropped out for a moment, so only after a while (`gone`).
 */
export const notHere = (
  other: OtherHome | null,
  board: number | undefined,
  { gone, seen }: { gone: boolean; seen: boolean },
): string | null =>
  board === 2 && other && !other.isThere && (gone || !seen)
    ? `${other.name} isn't here now. They'll see in Knurl that you're in.`
    : null;

/** What a start or an end of a game goes with: both homes can press it at the same moment, and then only one counts. */
export const follows = (boards: RoomConnection["boards"], snapshot: GameSnapshot | null) =>
  boards ? { follows: snapshot?.id ?? null } : {};

/** What stands beside the name on the TV, and how: brass is for something to do here, now. */
export interface TvState {
  text: string;
  is: "bad" | "next" | "away" | "ink" | null;
}

/** On the TV of the home that isn't up. `dartsLeft`: its camera still sees its own darts. See remoteElsewhere for the rest. */
export function tvElsewhere({
  other,
  offline,
  fourth,
  dartsLeft,
}: {
  other: OtherHome | null;
  offline: boolean;
  fourth: boolean;
  dartsLeft: boolean;
}): TvState {
  if (fourth) return { text: CHECK_DARTS, is: null };
  if (dartsLeft) return { text: "Take your darts out", is: null };
  if (!other) return { text: "", is: "away" };
  if (offline) return { text: "The other board is offline", is: "ink" };
  if (!other.canEnter) return { text: `Nobody can enter scores at ${other.name}`, is: "ink" };
  return { text: `At ${other.name}`, is: "away" };
}

/** On the TV of the home that is up, when that is something else than in a game for one home. */
export function tvHere(game: GameState, board: number | undefined, waitsForNext: number | null): TvState | null {
  if (!game.log.config.boards) return null;
  if (game.turnClosed) {
    const next = upNextElsewhere(game, board);
    if (next === null) return null;
    return waitsForNext === game.turnIndex
      ? { text: "Press Next when it's right", is: null }
      : { text: `Next: ${next}`, is: "next" };
  }
  return turnDarts(currentTurn(game)) === 0 ? { text: "You're up", is: null } : null;
}

/** The other home in the lobby: "TV, remote and camera connected". */
export function connectedLine(members: readonly Member[], board: number): string {
  const has = (role: Member["role"]) => members.some((m) => m.board === board && m.role === role);
  const all = [has("scoreboard") && "TV", has("remote") && "remote", has("camera") && "camera"].filter(Boolean);
  if (all.length === 0) return "Not connected";
  const text = `${all.slice(0, -1).join(", ")}${all.length > 1 ? " and " : ""}${all.at(-1)} connected`;
  return `${text[0]!.toUpperCase()}${text.slice(1)}`;
}
