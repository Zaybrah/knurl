import type { Known } from "./lab";
import type { Comparison, Totals } from "./result";

/** With fewer turns than this, only a big difference is certain. */
const FEW = 100;

/** Which of two models is better on these photos and whether that is certain, and why. `names`: the first and the second. */
export function inWords(
  c: Pick<Comparison, "both" | "onlyFirst" | "onlySecond" | "neither" | "canBeChance">,
  names: [string, string],
  boardIsKnown: boolean,
): { title: string; reason: string } {
  const [first, second] = [c.onlyFirst.length, c.onlySecond.length];
  const all = first + second + c.both.length + c.neither.length;
  const few = all < FEW ? ` With ${turns(all)}, only a big difference is certain.` : "";
  if (first === second) {
    const reason =
      first === 0 ? "They got the same turns right." : `Each got ${turns(first)} right that the other got wrong.`;
    return { title: "Both got the same number of turns right", reason: reason + few };
  }
  const [better, other] = first > second ? names : [names[1], names[0]];
  const [more, fewer] = [Math.max(first, second), Math.min(first, second)];
  const got = `${better} got more turns right`;
  const title = boardIsKnown
    ? `${got}, on boards it knows${c.canBeChance ? ". That can be chance" : ""}`
    : c.canBeChance
      ? `${got}, but that can be chance`
      : `${better} is better on these photos`;
  const reason = `It got ${turns(more)} right that ${other} got wrong, and ${other} got ${fewer || "none"} that ${better} got wrong.`;
  return { title, reason: reason + few };
}

/** The same with one model. */
export const alone = (name: string, { turns: { right, of } }: Totals, boardIsKnown: boolean): string =>
  `${name} got ${right} of ${turns(of)} right${boardIsKnown ? ", on boards it knows" : ""}`;

/** Whether a model still gives what it gave before. */
export function asKnown({ darts, extra, turns: whole }: Totals, known: Known[string] | undefined): string {
  if (!known) return "Not known";
  if (darts.right === known.darts && extra === known.extra && whole.right === known.turns) return "Yes";
  const were = known.extra === 1 ? "1 that isn't there" : `${known.extra} that aren't there`;
  return `No. It was ${known.darts} darts right, ${were}, and ${turns(known.turns)} right.`;
}

const turns = (n: number) => (n === 1 ? "1 turn" : `${n} turns`);
