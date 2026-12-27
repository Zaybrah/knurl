import { expect, it } from "vitest";
import { countedByPage } from "./counted";
import type { Tip } from "./format";
import { NOTHING, sees, tip } from "./made-up";

const segments = (...tips: Tip[]) => countedByPage(sees(...tips)).map((t) => t.segment);

it("counts what the page counts", () => {
  const [a, b, c] = [tip("T20"), tip("S5", 0.5), tip("DB", 0.35)];
  expect(countedByPage(sees(a, b, c))).toEqual([a, b, c]);
});

it("leaves out what the page leaves out", () => {
  expect(segments(tip("T20"), tip("S5", 0.29))).toEqual(["T20"]);
  // More than the detector gives as darts, however sure it is of them.
  expect(segments(tip("T20"), { ...tip("S5"), isDart: false })).toEqual(["T20"]);
  // Mostly a flight or a barrel of the same dart. A sure one is another dart.
  expect(segments(tip("S6"), tip("S6", 0.6, 0, 8))).toEqual(["S6"]);
  expect(segments(tip("S6"), tip("S6", 0.7, 0, 8))).toEqual(["S6", "S6"]);
  expect(segments(tip("S1", 0.5), tip("S2", 0.9), tip("S3", 0.8), tip("S4", 0.7))).toEqual(["S2", "S3", "S4"]);
});

it("counts a dart beside the board, because the board was empty before", () => {
  expect(segments(tip("MISS"), tip("S5"))).toEqual(["MISS", "S5"]);
});

it("counts nothing without a board", () => {
  expect(countedByPage({ ...NOTHING, tips: [tip("T20")] })).toEqual([]);
});
