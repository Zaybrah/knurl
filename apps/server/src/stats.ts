import {
  addDoubles,
  finishingOf,
  hasWinner,
  isComputer,
  type DoubleRecords,
  type GameConfig,
  type PracticeConfig,
  type HeatPoint,
  type Segment,
} from "@knurl/rules";
import type { GameRecord } from "./store";
import { gameFacts, type GameFacts } from "./summaries";

export interface PlayerSummary {
  name: string;
  /** Without games against the computer: those only count for the darts. */
  games: number;
  wins: number;
  x01: {
    /** With games against the computer. */
    games: number;
    darts: number;
    points: number;
    threeDartAverage: number;
    highestTurn: number;
    tons: number;
    maxes: number;
    checkoutAttempts: number;
    checkouts: number;
    checkoutRate: number | null;
  };
  cricket: { games: number; darts: number; marks: number; marksPerRound: number };
  segments: Partial<Record<Segment, number>>;
  /** Most recent board positions first, for a heatmap. */
  heat: HeatPoint[];
  /** Darts aimed at each double and how many hit it, where the target is known (see doubleAttempts). */
  doubles: DoubleRecords;
  /**
   * One entry per game the player threw in, newest first, for progress over time. `value` is the X01
   * 3-dart average, Cricket marks per round, the Bob's 27 score (finished games only), the Around the
   * Clock hit rate in percent. For the other practice games, only when they are finished: the share of finishes made in
   * checkout practice and 121, or of darts that hit in weakest doubles and Shanghai, in percent, and the score in high
   * score and halve it. Not for Shanghai: who throws one early stops with few points.
   */
  history: HistoryEntry[];
}

/** Each of these gets a chart of its own. A page leaves out what it doesn't know. */
export type HistoryKind =
  Exclude<GameConfig["kind"], "practice"> | "checkout-turns" | Exclude<PracticeConfig["game"], "checkouts">;

export interface HistoryEntry {
  /** When the game started, in ms. */
  at: number;
  kind: HistoryKind;
  value: number;
  darts: number;
  /** In 121: the highest finish that was made, if any. */
  highest?: number;
  /** In weakest doubles: some were chosen because they looked weak. Otherwise all were at random. */
  weakest?: true;
  /** This player threw a Shanghai. */
  shanghai?: true;
}

/** Checkout practice with more turns for each finish is another game: together it would look as if people got better. */
function historyKind(config: GameConfig): HistoryKind {
  if (config.kind !== "practice") return config.kind;
  if (config.game !== "checkouts") return config.game;
  return config.turns === 1 ? "checkout" : "checkout-turns";
}

const round2 = (v: number) => Math.round(v * 100) / 100;
export const MAX_HEAT_POINTS = 2000;

/** All-time stats for one player name (case-insensitive) over the given games. */
export function summarisePlayer(
  name: string,
  games: GameRecord[],
  factsOf: (g: GameRecord) => GameFacts = gameFacts,
): PlayerSummary {
  const out: PlayerSummary = {
    name,
    games: 0,
    wins: 0,
    x01: {
      games: 0,
      darts: 0,
      points: 0,
      threeDartAverage: 0,
      highestTurn: 0,
      tons: 0,
      maxes: 0,
      checkoutAttempts: 0,
      checkouts: 0,
      checkoutRate: null,
    },
    cricket: { games: 0, darts: 0, marks: 0, marksPerRound: 0 },
    segments: {},
    heat: [],
    doubles: {},
    history: [],
  };
  const key = name.toLowerCase();
  for (const g of games) {
    const { stats, winner, tie, doubles, highest, shanghai } = factsOf(g);
    const againstComputer = g.log.config.players.some((_, seat) => isComputer(g.log.config, seat));
    g.log.config.players.forEach((player, seat) => {
      // A person can have the same name.
      if (player.toLowerCase() !== key || isComputer(g.log.config, seat)) return;
      const s = stats[seat]!;
      if (s.darts === 0) return;
      if (!againstComputer) {
        out.games++;
        if (winner === seat && !tie && hasWinner(g.log.config)) out.wins++;
      }
      if (g.log.config.kind === "x01") {
        const x = out.x01;
        x.games++;
        x.darts += s.darts;
        x.points += s.points;
        x.highestTurn = Math.max(x.highestTurn, s.highestTurn);
        x.tons += s.tons;
        x.maxes += s.maxes;
        x.checkoutAttempts += s.checkoutAttempts;
        x.checkouts += s.checkouts;
      } else if (g.log.config.kind === "cricket") {
        out.cricket.games++;
        out.cricket.darts += s.darts;
        out.cricket.marks += s.marks;
      }
      addDoubles(out.doubles, doubles[seat] ?? {});
      const config = g.log.config;
      const kind = historyKind(config);
      // A Bob's 27 score or a checkout count is a result only once the game is over.
      const finished = g.status === "finished";
      const finishes = finishingOf(config)?.total;
      const value =
        kind === "x01"
          ? s.threeDartAverage
          : kind === "cricket"
            ? s.marksPerRound
            : kind === "bobs27" || kind === "high-score" || kind === "halve-it"
              ? finished
                ? s.points
                : null
              : finishes !== undefined
                ? finished
                  ? Math.round((s.points / finishes) * 100)
                  : null
                : (kind === "doubles" || kind === "shanghai") && !finished
                  ? null
                  : Math.round((s.marks / s.darts) * 100);
      const best = kind === "121" ? highest?.[seat] : null;
      const hadWeakest =
        config.kind === "practice" && config.game === "doubles" && (config.deals?.[seat]?.weakest.length ?? 0) > 0;
      if (value !== null)
        out.history.push({
          ...{ at: g.createdAt, kind, value, darts: s.darts },
          ...(typeof best === "number" && { highest: best }),
          ...(hadWeakest && { weakest: true as const }),
          ...(shanghai === seat && { shanghai: true as const }),
        });
      for (const [seg, n] of Object.entries(s.segments) as [Segment, number][]) {
        out.segments[seg] = (out.segments[seg] ?? 0) + n;
      }
      for (let i = s.heat.length - 1; i >= 0 && out.heat.length < MAX_HEAT_POINTS; i--) out.heat.push(s.heat[i]!);
    });
  }
  const x = out.x01;
  x.threeDartAverage = x.darts ? round2((x.points / x.darts) * 3) : 0;
  x.checkoutRate = x.checkoutAttempts ? round2(x.checkouts / x.checkoutAttempts) : null;
  out.cricket.marksPerRound = out.cricket.darts ? round2((out.cricket.marks / out.cricket.darts) * 3) : 0;
  return out;
}
