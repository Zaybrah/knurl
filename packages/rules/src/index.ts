/** Darts game rules, board geometry and stats. Pure functions only: no I/O, no clocks, no randomness. */
export * from "./segment";
export * from "./board";
export * from "./types";
export { isOneDartFinish, isValidFinish, suggestCheckout } from "./checkout";
export { computerDart, computerSpread, computerStep, computerTarget, type ComputerSituation } from "./computer";
export { cricketTarget } from "./computer-cricket";
export { cricketSpread } from "./cricket-level";
export { MAX_COMPUTER_AVERAGE, MIN_COMPUTER_AVERAGE } from "./level";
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
  madeFinish,
  newGame,
  rematchConfig,
  roundPosition,
  startingWith,
  takeout,
  throwDart,
  undo,
  validateConfig,
  windowState,
} from "./game";
export {
  BULL_APART_MM,
  bullAgain,
  bullAsks,
  bullByHand,
  bullDistances,
  bullIsClear,
  bullStarts,
  bullStopped,
  canMeasure,
  decideBull,
  gameAfterBull,
  newBull,
  type BullAgain,
  type BullDart,
  type BullLog,
} from "./bull";
export { DOUBLES, KNOWN_DARTS, KNOWN_DOUBLES, dealDoubles, weakestDoubles } from "./doubles-practice";
export { FIRST_121, TURNS_121, finishingOf, highestFinish } from "./finishing";
export { generatorFor } from "./random";
export { HALVE_IT, HALVE_IT_START, SHANGHAI_ROUNDS, roundTarget, type RoundTarget } from "./scoring";
export { MAX_VISIT, canCheckOut, visitProblem } from "./visit";
export { addTotals, legWindow, playerStats, playerTotals, type HeatPoint, type PlayerStats } from "./stats";
