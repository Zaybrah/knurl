import type { Bull } from "@knurl/protocol";
import { BOARD, BULL_APART_MM, DARTS_PER_TURN } from "@knurl/rules";
import type { GameConfig } from "@knurl/rules";
import type { PhoneText } from "./askFirst";

/** Where people are while they throw for the bull. "hand": no camera measures, so nobody knows who has thrown. */
export type BullStep = "measures" | "hand" | "asks" | "clears" | "starts";

export const bullStep = (b: Bull): BullStep =>
  b.starts !== undefined ? "starts" : b.asks ? "asks" : b.clears ? "clears" : b.measures ? "measures" : "hand";

/** Whether a rematch begins with a throw for the bull again. */
export const throwsForBull = (config: GameConfig): boolean => "bull" in config && config.bull === true;

const listed = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;

const namesOf = ({ config }: Bull, players: readonly number[]) => listed(players.map((p) => config.players[p]!));

/** Who is up or has to throw again, or who starts. */
export function brassPlayers(b: Bull): readonly number[] {
  if (b.starts !== undefined) return [b.starts];
  return b.asks ?? (b.up === undefined ? [] : [b.up]);
}

/** These are almost equally close. Otherwise it asks because the cameras don't agree, or saw a dart too many. */
function isClose(b: Bull): boolean {
  const mm = (b.asks ?? []).map((p) => b.distances[p] ?? Infinity);
  return Math.max(...mm) - Math.min(...mm) < BULL_APART_MM;
}

/** Not without a camera, after a tap, or after a dart too many: then they can stand beside the wrong names. */
export function showsDistances(b: Bull): boolean {
  const step = bullStep(b);
  if (step === "asks") return isClose(b);
  return step !== "hand" && !(step === "starts" && b.measured !== true);
}

export const distanceText = (mm: number | null) =>
  mm === null ? "–" : mm > BOARD.doubleOuter ? "Missed" : `${Math.round(mm)} mm`;

/** What a screen reader says after the name on a button. */
export function afterName(b: Bull, player: number): string {
  if (b.up === player) return ", throws now. Was closest";
  const mm = showsDistances(b) ? b.distances[player]! : null;
  if (mm === null) return ". Was closest";
  return `, ${mm > BOARD.doubleOuter ? "missed" : `${Math.round(mm)} millimetres`}. Was closest`;
}

const CLOSEST = "The closest to the middle starts.";
const TAP_CLOSEST = "Tap who was closest.";
/**
 * When no camera saw a dart, the next one gets the wrong name, and the screens ask somebody to throw who has thrown already.
 * With two darts of that player the camera would decide between those.
 */
const ALREADY = "Already thrown? Don't throw again.";

/** What people can press. "here": only the TV itself. */
type Where = "remote" | "phone" | "here";
const pressClosest = (where: Where) =>
  where === "here" ? "Press who was closest below." : `Tap who was closest on the ${where}.`;

const whyAsks = (b: Bull): string =>
  isClose(b) ? `${namesOf(b, b.asks!)} are almost equally close.` : "The camera isn't sure.";

/** Who throw again, and why. */
function whyAgain(b: Bull): string {
  const out = "Take the darts out first.";
  if (b.clears === "missed") return `Nobody hit the board. ${out}`;
  const names = namesOf(b, b.throwers);
  if (b.clears === "bull") return `${names} are ${b.throwers.length === 2 ? "both" : "all"} in the bull. ${out}`;
  return b.throwers.length < b.config.players.length ? `Only ${names}. ${out}` : out;
}

/** Everybody has thrown as far as the cameras know, and they can still say something about the last dart. */
export const isMeasuring = (b: Bull): boolean => bullStep(b) === "measures" && b.up === undefined;

/**
 * `warns`: whoever has thrown shouldn't do it again. `isQuiet`: only the room of that is there, so that no name below it moves
 * under a finger. `isLong`: it has been measuring for longer than it should.
 */
export function bullOnTv(
  b: Bull,
  where: Where,
  isLong = false,
): { title: string; line: string; warns?: string; isQuiet?: boolean } {
  const step = bullStep(b);
  if (step === "starts")
    return {
      title: `${b.config.players[b.starts!]!} starts`,
      line: b.measured ? "Take the darts out, then the game begins." : "The game begins in a few seconds.",
    };
  if (step === "asks") {
    const how = where === "here" ? "Press it below" : `Tap it on the ${where}`;
    return { title: "Who was closest?", line: `${whyAsks(b)} ${how}, or throw again.` };
  }
  if (step === "clears") return { title: "Throw again", line: whyAgain(b) };
  if (step === "measures")
    return {
      // Everybody has thrown, and another camera can still say something about the last one.
      title: b.up === undefined ? "Measuring" : `${b.config.players[b.up]!} throws`,
      line: `One dart each. ${CLOSEST}`,
      warns: `${ALREADY} ${pressClosest(where)}`,
      ...(isMeasuring(b) && !isLong && { isQuiet: true }),
    };
  return { title: "One dart each", line: `${CLOSEST} ${pressClosest(where)}` };
}

/** `live`: what a screen reader hears when it changes. */
export function bullOnRemote(b: Bull): { title: string; line: string | null; label: string[]; live: string } {
  const label = [TAP_CLOSEST];
  const step = bullStep(b);
  if (step === "starts") {
    const title = `${b.config.players[b.starts!]!} starts`;
    return { title, line: null, label: ["Not right?", TAP_CLOSEST], live: `${title}.` };
  }
  if (step === "asks") {
    const [line, how] = [whyAsks(b), "Tap who was closest, or throw again."];
    return { title: "Who was closest?", line, label: [how], live: `Who was closest? ${line} ${how}` };
  }
  if (step === "clears") return { title: "Throw again", line: whyAgain(b), label, live: `Throw again. ${whyAgain(b)}` };
  const [first, second, ...more] = b.throwers.map((p) => b.config.players[p]!);
  const order =
    more.length > 0 ? "One dart each, in this order." : `${first} throws first, then ${second}. One dart each.`;
  return {
    title: "Throw for the bull",
    line: `${order} ${CLOSEST}`,
    label: step === "measures" ? [ALREADY, TAP_CLOSEST] : label,
    live: b.up === undefined ? "Throw for the bull." : `${b.config.players[b.up]!} throws.`,
  };
}

/**
 * Beside the picture on a camera phone that sees the board. `isGood`: with a green dot. `waiting`: it started with darts in
 * the board, and measures once those are out. Without a `line` what stands above the names says enough.
 */
export function bullOnCamera(
  b: Bull,
  waiting = false,
): Pick<PhoneText, "status"> & { line: string | null; isGood: boolean } {
  const step = bullStep(b);
  if (waiting && (step === "measures" || step === "hand") && b.throwers.length <= DARTS_PER_TURN)
    return { status: "Take old darts out", line: "Then throw for the bull.", isGood: false };
  if (step === "starts" && b.measured)
    return { status: "Take the darts out", line: "Then the game begins.", isGood: true };
  if (step === "starts") return { status: "The game begins", line: "In a few seconds.", isGood: true };
  if (step === "asks") return { status: "Who was closest?", line: "Tap it below.", isGood: false };
  if (step === "clears") return { status: "Take the darts out", line: "Then throw again.", isGood: false };
  if (step === "measures") return { status: "Measuring", line: "One dart each, at the bull.", isGood: true };
  return { status: "Board found", line: null, isGood: true };
}
