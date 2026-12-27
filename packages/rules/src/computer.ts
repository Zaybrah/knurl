import { polar, segmentAt, segmentCenter, type Point } from "./board";
import { suggestCheckout } from "./checkout";
import { cricketTarget } from "./computer-cricket";
import { baseNumber, segmentValue, type Segment } from "./segment";
import { generatorFor } from "./random";
import { computerOf, DARTS_PER_TURN, dartsIn, type Dart, type GameState, type X01Config } from "./types";

export const MIN_COMPUTER_AVERAGE = 20;
export const MAX_COMPUTER_AVERAGE = 100;

/** What the computer has in front of it when it throws a dart. */
export interface ComputerSituation {
  remaining: number;
  /** It has scored in this leg (always true for straight in). */
  opened: boolean;
  /** Darts it still has in this visit, this one included. */
  dartsLeft: number;
  outMode: X01Config["outMode"];
}

/**
 * How far its darts land from where it aims, in mm: the standard deviation to each side, for an average of 20, 25, 30
 * and so on up to 100. The average is the one that the screens show after many legs of 501, straight in and double out,
 * against somebody who is just as good. So half of the legs are lost, before the misses at the last double: over legs that
 * it always finishes, it would be about 5 lower. computer.test.ts plays those legs.
 */
const SPREAD_MM: readonly number[] = [
  60.68, 47.81, 38.43, 31.11, 25.97, 22.38, 19.69, 17.64, 15.98, 14.61, 13.45, 12.42, 11.48, 10.62, 9.8, 9.08, 8.4,
];

/**
 * The spread that belongs to an average. In another game than 501 double out it is the same hand, not the same average. In
 * Cricket that is about 1.8 marks per round for 40, 2.9 for 60, 4 for 80 and 5.1 for 100.
 */
export function computerSpread(average: number): number {
  const at = (Math.min(MAX_COMPUTER_AVERAGE, Math.max(MIN_COMPUTER_AVERAGE, average)) - MIN_COMPUTER_AVERAGE) / 5;
  const i = Math.min(SPREAD_MM.length - 2, Math.floor(at));
  return SPREAD_MM[i]! + (at - i) * (SPREAD_MM[i + 1]! - SPREAD_MM[i]!);
}

/** What people like to have left, best first: doubles that leave another double when a dart lands just inside. */
const GOOD_LEAVES = [40, 32, 36, 24, 20, 16, 28, 12, 8, 4, 50, 38, 34, 30, 26, 22, 18, 14, 10, 6, 2];
const SCORING: readonly Segment[] = ["T20", "T19", "T18", "T17", "T16", "T15"];
const SINGLES = Array.from({ length: 20 }, (_, i) => `S${i + 1}` as Segment);

const routes = new Map<string, Segment[] | null>();
function routeFor(remaining: number, darts: number, outMode: X01Config["outMode"]): Segment[] | null {
  const key = `${remaining} ${darts} ${outMode}`;
  let route = routes.get(key);
  if (route === undefined) {
    route = suggestCheckout(remaining, darts, outMode);
    routes.set(key, route);
  }
  return route;
}

/** What the computer aims at. It never aims at something that busts when it hits. */
export function computerTarget({ remaining, opened, dartsLeft, outMode }: ComputerSituation): Segment {
  if (!opened) return openingDouble(remaining, outMode);
  const route = routeFor(remaining, dartsLeft, outMode);
  // With a dart to spare, 50 is easier as S10 and D20 than as the bull.
  if (route) return remaining === 50 && dartsLeft > 1 && outMode !== "straight" ? "S10" : route[0]!;
  return dartsLeft > 1 ? "T20" : lastDart(remaining, outMode);
}

/** With double in: D20, or with a very low start score one that finishes, or else one that doesn't bust. */
function openingDouble(remaining: number, outMode: X01Config["outMode"]): Segment {
  if (remaining <= 40 && remaining % 2 === 0) return `D${remaining / 2}` as Segment;
  const least = outMode === "straight" ? 1 : 2;
  const double = GOOD_LEAVES.find((v) => v <= 40 && remaining - v >= least) ?? 2;
  return `D${double / 2}` as Segment;
}

/** The last dart of a visit without a finish: what it leaves is for the next visit. */
function lastDart(remaining: number, outMode: X01Config["outMode"]): Segment {
  const leave = GOOD_LEAVES.find((l) => remaining - l >= 1 && remaining - l <= SINGLES.length);
  if (leave !== undefined) return SINGLES[remaining - leave - 1]!;
  const canFinish = (left: number) => routeFor(left, 3, outMode) !== null;
  // A treble that leaves a finish, also when the dart lands in the single beside it.
  return SCORING.find((s) => canFinish(remaining - segmentValue(s)) && canFinish(remaining - baseNumber(s))) ?? "T20";
}

/** Where a dart lands: around the place it was aimed at, as easily to one side as to another. `random`: from 0 up to 1. */
export function landing(aim: Point, spreadMm: number, random: () => number): Point {
  // Box-Muller: any direction, and the distance that belongs to a normal spread both sideways and up and down.
  const { x, y } = polar(360 * random(), spreadMm * Math.sqrt(-2 * Math.log(1 - random())));
  return { x: aim.x + x, y: aim.y + y };
}

/** One dart of the computer: it lands around the place that it aims at, and the board says what it hit. */
export function dartAt(target: Segment, spreadMm: number, random: () => number): Dart {
  const { x, y } = landing(segmentCenter(target), spreadMm, random);
  return { segment: segmentAt(x, y), x, y };
}

export const computerDart = (at: ComputerSituation, spreadMm: number, random: () => number): Dart =>
  dartAt(computerTarget(at), spreadMm, random);

/**
 * What the computer does now in this game: throw this dart, or end its turn ("next"). Null when it isn't up, or when its
 * turn won the leg: a person starts the next one. `game`: the game's id. The same dart of the same game is always the
 * same, so asking twice, a restart or an undo can't give another one.
 */
export function computerStep(s: GameState, game: string): Dart | "next" | null {
  const { config, turns } = s.log;
  const computer = computerOf(config);
  if (!computer) return null;
  const { player, average } = computer;
  if (s.finished || s.legWinner !== null || s.currentPlayer !== player) return null;
  if (s.turnClosed) return "next";
  const thrown = dartsIn(turns.at(-1)!);
  const target = targetOf(s, player, DARTS_PER_TURN - thrown);
  return target && dartAt(target, computerSpread(average), generatorFor(`${game} ${s.turnIndex} ${thrown}`));
}

function targetOf(s: GameState, player: number, dartsLeft: number): Segment | null {
  const { config } = s.log;
  if (s.kind === "x01" && config.kind === "x01") {
    const { outMode } = config;
    return computerTarget({ remaining: s.remaining[player]!, opened: s.opened[player]!, dartsLeft, outMode });
  }
  if (s.kind === "cricket" && config.kind === "cricket") return cricketTarget(s, player, config.mode);
  return null;
}
