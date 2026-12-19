import { describe, expect, it } from "vitest";
import { parseTypedDart } from "./typedDart";

describe("parseTypedDart", () => {
  it.each([
    ["T20", "T20"],
    ["t20", "T20"],
    [" d16 ", "D16"],
    ["S5", "S5"],
    ["5", "S5"],
    ["20", "S20"],
    ["25", "SB"],
    ["sb", "SB"],
    ["50", "DB"],
    ["bull", "DB"],
    ["M", "MISS"],
    ["miss", "MISS"],
    ["0", "MISS"],
  ])("%j is %s", (input, segment) => {
    expect(parseTypedDart(input)).toBe(segment);
  });

  it.each(["", "21", "T21", "D25", "X", "T", "100"])("rejects %j", (input) => {
    expect(parseTypedDart(input)).toBeNull();
  });
});
