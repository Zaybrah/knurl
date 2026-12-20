/** What the caller says, in one language. Add a language by adding a phrasebook like `english`. */
export interface Phrasebook {
  /** BCP 47 tag for the speech voice. */
  lang: string;
  /** An X01 visit's score; 0 is "no score". */
  visit(scored: number): string;
  /** An X01 visit that went bust. */
  bust(): string;
  /** A Cricket visit's marks. */
  marks(marks: number): string;
  /** The visit that won a leg, and the visit that won the match. */
  gameShot(): string;
  gameShotAndMatch(): string;
  /** A player starting a visit on a finish. */
  require(name: string, points: number): string;
  /** Said once when the caller is switched on, so the TV shows it can speak. */
  callerOn(): string;
}

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** A whole number from 0 to 999 in British English words: "one hundred and eighty". */
export function englishNumber(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : "");
  const rest = n % 100;
  return `${ONES[Math.floor(n / 100)]} hundred${rest ? ` and ${englishNumber(rest)}` : ""}`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const english: Phrasebook = {
  lang: "en-GB",
  visit: (scored) =>
    scored === 0 ? "No score" : scored === 180 ? "One hundred and eighty!" : capital(englishNumber(scored)),
  bust: () => "No score",
  marks: (marks) => (marks === 0 ? "No score" : marks === 1 ? "One mark" : `${capital(englishNumber(marks))} marks`),
  gameShot: () => "Game shot",
  gameShotAndMatch: () => "Game shot, and the match",
  require: (name, points) => `${name}, you require ${englishNumber(points)}`,
  callerOn: () => "Caller on",
};
