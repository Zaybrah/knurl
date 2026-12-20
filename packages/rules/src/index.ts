/** Darts game rules, board geometry and stats. Pure functions only: no I/O, no clocks, no randomness. */
export * from "./segment";
export * from "./board";
export * from "./types";
export { isOneDartFinish, isValidFinish, suggestCheckout } from "./checkout";
export { engineStats } from "./engine";
export { correctDart, gameState, newGame, takeout, throwDart, undo, validateConfig } from "./game";
export { playerStats, type HeatPoint, type PlayerStats } from "./stats";
