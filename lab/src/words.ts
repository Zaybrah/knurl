import type { Comparison } from "./result";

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

const turns = (n: number) => (n === 1 ? "1 turn" : `${n} turns`);
