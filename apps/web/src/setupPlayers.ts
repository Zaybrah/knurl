import {
  computerOf,
  isComputer,
  MAX_COMPUTER_AVERAGE,
  MAX_PLAYERS,
  MIN_COMPUTER_AVERAGE,
  type ComputerPlayer,
  type GameConfig,
} from "@knurl/rules";

/** A row in the form for a new game. `board`: picked by hand before anybody had typed a name there. See pickBoard. */
export type Row =
  { name: string; board?: number | undefined } | { /** The computer, with this average. */ average: number };

const FIRST_AVERAGE = 40;
const STEP = 10;

type Person = Extract<Row, { name: string }>;
export const isPerson = (row: Row): row is Person => "name" in row;
export const computerIn = (rows: readonly Row[]) => rows.find((r) => !isPerson(r));

/** The rows for the next game: as in the last one, or for two people. */
export function rowsFrom(previous: GameConfig | undefined): Row[] {
  if (!previous) return [{ name: "Player 1" }, { name: "Player 2" }];
  const average = computerOf(previous)?.average;
  return previous.players.map((name, i) => (average !== undefined && isComputer(previous, i) ? { average } : { name }));
}

const nameKey = (name: string) => name.trim().toLocaleLowerCase("en");
/** Where each name played last. `games`: of this room, the newest first. In practice everybody is where it was set up. */
export function lastBoards(games: readonly { players: readonly string[]; config: GameConfig }[]): Map<string, number> {
  const boards = new Map<string, number>();
  for (const { players, config } of games) {
    if (config.kind !== "x01" && config.kind !== "cricket") continue;
    for (const [i, name] of players.entries()) {
      const board = config.boards?.[i];
      if (board !== undefined && !boards.has(nameKey(name))) boards.set(nameKey(name), board);
    }
  }
  return boards;
}

/** The boards that somebody picked by hand, by name: another name in the same row is somebody else. */
export type Picks = ReadonlyMap<string, number>;

/** Without a name yet, the board stays with the row, for whoever gets typed there. */
export const pickBoard = ({ name }: Person, board: number, picks: Picks): { row: Person; picks: Picks } =>
  isFree({ name })
    ? { row: { name, board }, picks }
    : { row: { name }, picks: new Map([...picks, [nameKey(name), board]]) };

/** Before somebody types in this row: a board that was picked for it belongs to the name that it has now. */
export const settle = (row: Person, picks: Picks) =>
  row.board === undefined ? { row, picks } : pickBoard(row, row.board, picks);

/** The one board that has this name in its own: "Ann" and "Ann's board", but not "An". */
function namedAfter(name: string, boards: readonly { board: number; name: string }[]): number | undefined {
  const who = nameKey(name);
  if (!who) return undefined;
  const all = boards.filter((b) => {
    const text = nameKey(b.name);
    for (let i = text.indexOf(who); i >= 0; i = text.indexOf(who, i + 1))
      // After an apostrophe it is only the end of a word.
      if (!/[\p{L}\p{N}'’]$/u.test(text.slice(0, i)) && !/^[\p{L}\p{N}]/u.test(text.slice(i + who.length))) return true;
    return false;
  });
  return all.length === 1 ? all[0]!.board : undefined;
}

/**
 * The board of each row in a match between two homes: as somebody picked it, where that name played last, or the one that
 * is named after them. Otherwise the second person is where the first one isn't, and the rest where the game is set up
 * (`here`). The computer throws at none, so it goes with them. Before anybody has joined, everybody is here.
 */
export function boardsFor(
  rows: readonly Row[],
  {
    here,
    boards,
    last,
    picks,
  }: {
    here: number;
    boards: readonly { board: number; name: string }[];
    last: ReadonlyMap<string, number>;
    picks: Picks;
  },
): number[] {
  if (!boards.some((b) => b.board !== here && b.name !== "")) return rows.map(() => here);
  const known = ({ name, board }: Person) =>
    picks.get(nameKey(name)) ?? board ?? last.get(nameKey(name)) ?? namedAfter(name, boards);
  const [first, second] = rows.filter(isPerson);
  return rows.map((row) => {
    if (!isPerson(row)) return here;
    return known(row) ?? (row === second ? 3 - (known(first!) ?? here) : here);
  });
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
  if (free >= 0) return rows.map((r, i) => (i === free ? (isPerson(row) ? { ...r, ...row } : row) : r));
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
