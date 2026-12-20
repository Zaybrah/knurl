import { describe, expect, it } from "vitest";
import { english, englishNumber } from "./phrasebook";

describe("english phrasebook", () => {
  it.each([
    [0, "zero"],
    [7, "seven"],
    [13, "thirteen"],
    [20, "twenty"],
    [26, "twenty-six"],
    [100, "one hundred"],
    [101, "one hundred and one"],
    [140, "one hundred and forty"],
    [170, "one hundred and seventy"],
    [180, "one hundred and eighty"],
    [999, "nine hundred and ninety-nine"],
  ])("says %i as %s", (n, words) => {
    expect(englishNumber(n)).toBe(words);
  });

  it("calls visits, busts, Cricket marks, finishes and game shots like a caller", () => {
    expect(english.visit(180)).toBe("One hundred and eighty!");
    expect(english.visit(0)).toBe("No score");
    expect(english.visit(26)).toBe("Twenty-six");
    expect(english.visit(100)).toBe("One hundred");
    expect(english.bust()).toBe("No score");
    expect(english.marks(0)).toBe("No score");
    expect(english.marks(1)).toBe("One mark");
    expect(english.marks(7)).toBe("Seven marks");
    expect(english.require("Ann", 32)).toBe("Ann, you require thirty-two");
    expect(english.gameShot()).toBe("Game shot");
    expect(english.gameShotAndMatch()).toBe("Game shot, and the match");
  });
});
