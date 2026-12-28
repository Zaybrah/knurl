import {
  computerOf,
  isComputer,
  MAX_COMPUTER_AVERAGE,
  MAX_PLAYERS,
  MIN_COMPUTER_AVERAGE,
  type ComputerPlayer,
  type GameConfig,
} from "@knurl/rules";

/** A row in the form for a new game. `board`: chosen by hand, or that of the last game, in a match between two homes. */
export type Row =
  { name: string; board?: number | undefined } | { /** The computer, with this average. */ average: number };

const FIRST_AVERAGE = 40;
const STEP = 10;

export const isPerson = (row: Row): row is Extract<Row, { name: string }> => "name" in row;
export const computerIn = (rows: readonly Row[]) => rows.find((r) => !isPerson(r));

/** The rows for the next game: as in the last one, or for two people. */
export function rowsFrom(previous: GameConfig | undefined): Row[] {
  if (!previous) return [{ name: "Player 1" }, { name: "Player 2" }];
  const average = computerOf(previous)?.average;
  return previous.players.map((name, i) =>
    average !== undefined && isComputer(previous, i)
      ? { average }
      : { name, ...(previous.boards && { board: previous.boards[i] }) },
  );
}

const nameKey = (name: string) => name.trim().toLocaleLowerCase("en");
/** Where each name played last. `games`: of this room, the newest first. */
export function lastBoards(games: readonly { players: readonly string[]; config: GameConfig }[]): Map<string, number> {
  const boards = new Map<string, number>();
  for (const { players, config } of games)
    for (const [i, name] of players.entries()) {
      const board = config.boards?.[i];
      if (board !== undefined && !boards.has(nameKey(name))) boards.set(nameKey(name), board);
    }
  return boards;
}

/**
 * The board of each row in a match between two homes: as somebody chose it, or where that name played last. Otherwise the
 * second person is at the other board, and the rest where the game is set up (`here`). The computer throws at none, so it
 * goes with them.
 */
export function boardsFor(rows: readonly Row[], here: number, last: ReadonlyMap<string, number>): number[] {
  const people = rows.filter(isPerson);
  return rows.map((row) =>
    isPerson(row) ? (row.board ?? last.get(nameKey(row.name)) ?? (people.indexOf(row) === 1 ? 3 - here : here)) : here,
  );
}

/** Whether people with a name are at both boards. Then the computer can't play. */
export const isSplit = (rows: readonly Row[], boards: readonly number[]) =>
  new Set(boards.filter((_, i) => isPerson(rows[i]!) && rows[i].name.trim() !== "")).size > 1;

/** The level that the computer begins with. */
export const averageFrom = (previous: GameConfig | undefined): number =>
  (previous && computerOf(previous)?.average) ?? FIRST_AVERAGE;

/** Nobody has filled this one in: "", "Player 2". */
const isFree = (row: Row) => isPerson(row) && (row.name.trim() === "" || /^Player \d+$/i.test(row.name.trim()));

/** In the first free place, or else a new one. Null when there is no room. */
function put(rows: readonly Row[], row: Row, from = 0): Row[] | null {
  const free = rows.findIndex((r, i) => i >= from && isFree(r));
  if (free >= 0) return rows.map((r, i) => (i === free ? row : r));
  return rows.length < MAX_PLAYERS ? [...rows, row] : null;
}

export const withRecent = (rows: readonly Row[], name: string) => put(rows, { name });

export const withPlayer = (rows: readonly Row[]): Row[] | null =>
  rows.length < MAX_PLAYERS ? [...rows, { name: `Player ${rows.length + 1}` }] : null;

/** One at most, not when everyone is there already, and never in the place of the first player when that one is free too: somebody has to play against it. */
export const withComputer = (rows: readonly Row[], average: number): Row[] | null =>
  computerIn(rows) || rows.length >= MAX_PLAYERS
    ? null
    : put(rows, { average }, isPerson(rows[0]!) && isFree(rows[0]) ? 1 : 0);

/** One level up or down, or null at the end. */
export function nextAverage(average: number, up: boolean): number | null {
  const next = Math.min(MAX_COMPUTER_AVERAGE, Math.max(MIN_COMPUTER_AVERAGE, average + (up ? STEP : -STEP)));
  return next === average ? null : next;
}

/**
 * Who plays, for the game's config. Practice has no computer, nor does a game at two boards. Null when no person has a
 * name. `boards`: of each row, in a match between two homes.
 */
export function playersOf(
  rows: readonly Row[],
  hasComputer: boolean,
  boards?: readonly number[],
): { players: string[]; computer?: ComputerPlayer; boards?: number[] } | null {
  const withIt = hasComputer && !(boards && isSplit(rows, boards));
  const plays = (r: Row) => (isPerson(r) ? r.name.trim() !== "" : withIt);
  const named = rows.filter(plays);
  if (!named.some(isPerson)) return null;
  const players = named.map((r) => (isPerson(r) ? r.name.trim() : `Computer ${r.average}`));
  const player = named.findIndex((r) => !isPerson(r));
  const its = named[player];
  // With everybody at one board the computer is there too.
  const people = rows.findIndex((r) => isPerson(r) && plays(r));
  const at = boards?.flatMap((b, i) => (plays(rows[i]!) ? [isPerson(rows[i]!) ? b : boards[people]!] : []));
  return {
    players,
    ...(its && !isPerson(its) && { computer: { player, average: its.average } }),
    ...(at && { boards: at }),
  };
}
