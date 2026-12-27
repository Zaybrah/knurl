import {
  isComputer,
  MAX_COMPUTER_AVERAGE,
  MAX_PLAYERS,
  MIN_COMPUTER_AVERAGE,
  type ComputerPlayer,
  type GameConfig,
} from "@knurl/rules";

/** A row in the form for a new game. */
export type Row = { name: string } | { /** The computer, with this average. */ average: number };

const FIRST_AVERAGE = 40;
const STEP = 10;

export const isPerson = (row: Row): row is { name: string } => "name" in row;
export const computerIn = (rows: readonly Row[]) => rows.find((r) => !isPerson(r));

/** The rows for the next game: as in the last one, or for two people. */
export function rowsFrom(previous: GameConfig | undefined): Row[] {
  if (!previous) return [{ name: "Player 1" }, { name: "Player 2" }];
  const average = previous.kind === "x01" ? previous.computer?.average : undefined;
  return previous.players.map((name, i) => (average !== undefined && isComputer(previous, i) ? { average } : { name }));
}

/** The level that the computer begins with. */
export const averageFrom = (previous: GameConfig | undefined): number =>
  (previous?.kind === "x01" && previous.computer?.average) || FIRST_AVERAGE;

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

/** Who plays, for the game's config. Only X01 has a computer. Null when no person has a name. */
export function playersOf(
  rows: readonly Row[],
  hasComputer: boolean,
): { players: string[]; computer?: ComputerPlayer } | null {
  const named = rows.filter((r) => (isPerson(r) ? r.name.trim() !== "" : hasComputer));
  if (!named.some(isPerson)) return null;
  const players = named.map((r) => (isPerson(r) ? r.name.trim() : `Computer ${r.average}`));
  const player = named.findIndex((r) => !isPerson(r));
  const its = named[player];
  return { players, ...(its && !isPerson(its) && { computer: { player, average: its.average } }) };
}
