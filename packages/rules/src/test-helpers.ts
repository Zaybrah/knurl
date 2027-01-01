import { newGame, parseSegment, takeout, throwDart, type GameConfig, type GameLog } from "./index";

/** Plays a script like "T20 T20 T20 | S1 S1 S1 |" where "|" is a takeout. */
export function play(config: GameConfig | GameLog, script: string): GameLog {
  let log = "config" in config ? config : newGame(config);
  for (const tok of script.split(/\s+/).filter(Boolean)) {
    log = tok === "|" ? takeout(log) : throwDart(log, { segment: parseSegment(tok) });
  }
  return log;
}

export const x01 = (
  players: string[] = ["A", "B"],
  over: Partial<Extract<GameConfig, { kind: "x01" }>> = {},
): GameConfig => ({
  kind: "x01",
  players,
  startScore: 501,
  inMode: "straight",
  outMode: "double",
  ...over,
});

export const cricket = (players: string[] = ["A", "B"], mode: "standard" | "cutthroat" = "standard"): GameConfig => ({
  kind: "cricket",
  players,
  mode,
});
