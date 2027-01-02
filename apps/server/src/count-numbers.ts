import { COUNT_NUMBERS } from "@knurl/protocol";
import { createHash, createHmac, randomBytes } from "node:crypto";

/** For a computer that counts for a phone, and for the two of them together. */
export const newCountKey = (): string => randomBytes(32).toString("base64url");
export const countName = (key: string): string => createHash("sha256").update(key).digest("base64url");

/**
 * The number that people see. It follows from the name, so a computer gets the same one again after a reload without
 * anything being kept. Nobody can work out which key gives which number: that needs the salt, and a restart makes a new one.
 */
export class CountNumbers {
  constructor(private readonly salt: Buffer = randomBytes(32)) {}

  /** The first free one from there. Null when all are taken. */
  numberOf(name: string, taken: ReadonlySet<number>): number | null {
    const { from, to } = COUNT_NUMBERS;
    const all = to - from + 1;
    const first = createHmac("sha256", this.salt).update(name).digest().readUInt32BE() % all;
    for (let i = 0; i < all; i++) {
      const number = from + ((first + i) % all);
      if (!taken.has(number)) return number;
    }
    return null;
  }
}
