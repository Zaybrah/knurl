import type { Scorer } from "./engine";
import { baseNumber, multiplier } from "./segment";
import { CRICKET_TARGETS, type CricketConfig } from "./types";

export function cricketScorer(config: CricketConfig) {
  const n = config.players.length;
  const marks = Array.from({ length: n }, () => CRICKET_TARGETS.map(() => 0));
  const points = Array<number>(n).fill(0);
  let turnPoints = 0;
  const closedAll = (p: number) => marks[p]!.every((m) => m >= 3);
  const others = (p: number) => [...Array(n).keys()].filter((o) => o !== p);
  const scorer: Scorer = {
    startTurn() {
      turnPoints = 0;
    },
    dart(p, d) {
      const target = CRICKET_TARGETS.indexOf(baseNumber(d.segment) as (typeof CRICKET_TARGETS)[number]);
      if (target < 0) return { points: 0, marks: 0, outcome: "ok" };
      const hits = multiplier(d.segment);
      const before = marks[p]![target]!;
      const extra = Math.max(0, before + hits - 3);
      marks[p]![target] = Math.min(3, before + hits);
      const open = others(p).filter((o) => marks[o]![target]! < 3);
      let earned = 0;
      if (extra > 0 && open.length > 0) {
        earned = extra * CRICKET_TARGETS[target]!;
        if (config.mode === "standard") points[p]! += earned;
        else for (const o of open) points[o]! += earned;
        turnPoints += earned;
      }
      const won =
        closedAll(p) &&
        others(p).every((o) => (config.mode === "standard" ? points[p]! >= points[o]! : points[p]! <= points[o]!));
      return { points: earned, marks: hits, outcome: won ? "win" : "ok" };
    },
    endTurn() {
      return turnPoints;
    },
  };
  return { scorer, marks, points };
}
