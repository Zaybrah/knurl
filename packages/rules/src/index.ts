/** Darts game rules, board geometry and stats. Pure functions only: no I/O, no clocks, no randomness. */
export * from "./segment";
export * from "./board";
export * from "./types";
export { isOneDartFinish, isValidFinish, suggestCheckout } from "./checkout";
export { engineStats } from "./engine";
export { bobs27Target } from "./bobs27";
export { hitsClockTarget } from "./clock";
export { CHECKOUT_RANGES, CHECKOUT_ROUNDS, MAX_CHECKOUT_ROUNDS, checkoutTargets } from "./checkout-practice";
export { addDoubles, doubleAttempts, type DoubleRecord, type DoubleRecords } from "./doubles";
export {
  correctDart,
  dartsLostBy,
  removeDart,
  visitAfter,
  enterVisit,
  gameState,
  gameTie,
  newGame,
  rematchConfig,
  roundPosition,
  takeout,
  throwDart,
  undo,
  validateConfig,
  windowState,
} from "./game";
export { MAX_VISIT, canCheckOut, visitProblem } from "./visit";
export { addTotals, legWindow, playerStats, playerTotals, type HeatPoint, type PlayerStats } from "./stats";
