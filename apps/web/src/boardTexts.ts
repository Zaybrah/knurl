import type { Member, Role } from "@knurl/protocol";
import { turnDarts, type GameState } from "@knurl/rules";
import { doubleTap } from "./computersTurn";
import { isElsewhere } from "./elsewhere";
import { currentTurn } from "./format";
import type { Denied, RoomConnection } from "./useRoom";

type Boards = RoomConnection["boards"];
const nameOf = (boards: Boards, board: number) => boards?.find((b) => b.board === board)?.name || "The other board";
const other = (board: number) => (board === 1 ? 2 : 1);
const thing = (role: Role) => (role === "scoreboard" ? "TV" : "phone");
/** Where it matters what somebody let in. */
const kind = (role: Role) => (role === "camera" ? "camera phone" : thing(role));

/** The other home took out the device that the first one let in. */
export function outText(role: Role, boards: Boards, board: number | undefined): string | null {
  if (!boards || board === undefined) return null;
  const them = nameOf(boards, other(board));
  return board === 1
    ? `${them} took out the ${thing(role)} that you let in.`
    : `${them} took out the ${thing(role)} that it let in at your board.`;
}

/** Where somebody pressed it. */
export function tookOutText(role: Role, boards: Boards, board: number): string {
  if (board === 1) return `The ${thing(role)} is out at ${nameOf(boards, 2)}.`;
  return role === "scoreboard"
    ? "The TV is out."
    : "The phone is out. What it entered is still in the score, so check your last visit.";
}

/** It didn't: somebody was first. `theirs`: the other home said that it belongs to them. */
export function keptText(theirs: boolean, boards: Boards, board: number): string {
  if (!theirs) return "Somebody else answered just before you.";
  return board === 1
    ? `${nameOf(boards, 2)} has said that it's theirs, so it stays.`
    : "Somebody at your board has said that it's yours, so it stays.";
}

/** Before the first home takes out what it let in: it can be the only device that the other home has. */
export const askTakeOut = (role: Role, name: string) =>
  role === "scoreboard"
    ? "Take the TV out? It can still show the score."
    : `Take the phone out? It can't throw for ${name} any more. What it entered stays in the score.`;
export const letInText = (role: Role, name: string) => `You let a ${kind(role)} in at ${name}.`;

/** How many devices are at a board, for who chooses one. */
export function atBoard(members: readonly Member[], board: number): string {
  const n = members.filter((m) => m.board === board).length;
  return n === 0 ? "Not connected" : `${n} ${n === 1 ? "device" : "devices"} connected`;
}

/** What a device reads while it asks. `goHome`: it is probably from the first home, and gets in through its own room. */
export function askingText(
  { members, boards }: Pick<RoomConnection, "members" | "boards">,
  { board, from }: NonNullable<Member["asks"]>,
): { title: string; line: string; goHome?: true } {
  const name = nameOf(boards, board);
  const isThere = (b: number) => members.some((m) => m.board === b && m.role !== "camera");
  if (from === board)
    return { title: `Waiting for ${name}.`, line: "Somebody there has to say yes, on a remote or the TV." };
  if (from !== undefined)
    return {
      title: `Waiting for ${nameOf(boards, from)}.`,
      line: `Nobody is connected at ${name}, so somebody at ${nameOf(boards, from)} has to say yes.`,
    };
  if (board === 1)
    return {
      title: `Nobody is connected at ${name}.`,
      line: "Is this device from there? Open your own room on it, and it comes here by itself.",
      goHome: true,
    };
  if (!isThere(1))
    return { title: "Nobody is connected at the two boards.", line: "Somebody there has to open Knurl first." };
  return {
    title: `Waiting for ${name}.`,
    line: `Nobody is connected there now. After 2 minutes, ${nameOf(boards, 1)} can say yes too.`,
  };
}

/** After a no, or after somebody took this device out. `isOver`: the minute after it is. `again`: it can still ask. */
export function deniedText(
  { by, times, out }: Pick<Denied, "by" | "times" | "out">,
  boards: Boards,
  role: Role,
  isOver: boolean,
): { title: string; line: string; again: boolean } {
  const name = nameOf(boards, by);
  if (out && role === "scoreboard")
    return { title: `${name} took this TV out.`, line: "It still shows the score.", again: times < 3 };
  if (times >= 3)
    return {
      title: "You can't ask again in this match.",
      line: "To join, scan the QR code on the TV at your board.",
      again: false,
    };
  const once = times === 2;
  const when = isOver
    ? `You can ask ${once ? "one more time" : "again now"}.`
    : `You can ask ${once ? "one more time, in a minute" : "again in a minute"}.`;
  return out
    ? {
        title: `${name} took this phone out.`,
        line: `Darts that you enter here don't count any more. Is that a mistake? ${when}`,
        again: true,
      }
    : { title: `${name} said no.`, line: when, again: true };
}

/** What people at a board have to answer. */
export type BoardQuestion =
  /** The other home let one in here. */
  | { is: "ours"; id: string; text: string; more: string }
  /** Another one asks, and only one can be in. */
  | { is: "first"; to: string; guest: string; text: string; more: string }
  | { is: "join"; to: string; board: number; text: string; more: string | null };

export function questionFor({
  clientId,
  members,
  boards,
  board,
  guest,
}: Pick<RoomConnection, "clientId" | "members" | "boards" | "board" | "guest">): BoardQuestion | null {
  if (!boards || board === undefined) return null;
  if (guest && board === 2)
    return {
      ...{ is: "ours", id: guest.id },
      text: `${nameOf(boards, 1)} let a ${kind(guest.role)} in at your board while you were away.`,
      more: `${guest.role === "scoreboard" ? "" : "It can enter scores for you. "}Is it yours?`,
    };
  const asker = members.find((m) => m.clientId !== clientId && m.asks?.from === board);
  if (!asker) return null;
  const [to, at] = [asker.clientId, asker.asks!.board];
  const what = thing(asker.role);
  if (at === board)
    return { is: "join", to, board: at, text: `A ${what} wants to join ${nameOf(boards, at)}.`, more: "Is it yours?" };
  if (guest)
    return {
      ...{ is: "first", to, guest: guest.id },
      text: `Another ${what} wants to join ${nameOf(boards, at)}.`,
      more: `You let one in there already, and only one can be in. The first one ${guest.connected ? "is" : "isn't"} connected now.`,
    };
  return {
    ...{ is: "join", to, board: at },
    text: `A ${what} wants to join ${nameOf(boards, at)}.`,
    more: "Nobody is connected there. Is it theirs?",
  };
}

/** So long an answer can be on its way. After that somebody can press again: it was probably lost. */
export const ANSWER_MS = 5000;

/**
 * A question can come up where somebody was just tapping, or in the place of the one that they answered. So for a moment
 * nothing counts as an answer, for each new question. The same one can come again with every message about the room. And
 * nobody answers the same one twice while the first answer is on its way.
 */
export function answering(now: () => number = () => performance.now()) {
  const tap = doubleTap(now);
  let last: string | null = null;
  let answeredAt = -Infinity;
  return {
    shows: (q: BoardQuestion) => {
      // The same device can ask for the other board instead: that is another question.
      const key = [q.is, q.is === "ours" ? q.id : q.to, q.is === "join" && q.board].join(" ");
      if (key === last) return;
      tap.begins();
      answeredAt = -Infinity;
      last = key;
    },
    canAnswer: () => tap.isOver() && now() - answeredAt >= ANSWER_MS,
    answered: () => void (answeredAt = now()),
  };
}

/**
 * Whether a remote can show it now. The board moves for it, so not while somebody is tapping a turn. A question about a
 * device that is throwing for them already waits only once the turn has darts.
 */
export function canShow(question: BoardQuestion, game: GameState | null, board: number | undefined): boolean {
  if (!game || game.finished || game.legWinner !== null || isElsewhere(game, board)) return true;
  return question.is === "ours" && turnDarts(currentTurn(game)) === 0;
}
