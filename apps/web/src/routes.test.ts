import { describe, expect, it } from "vitest";
import { statsName } from "./routes";

describe("statsName", () => {
  it("decodes the player name from the raw path exactly once", () => {
    expect(statsName("/r/ABCDEF/stats/Ann")).toBe("Ann");
    expect(statsName("/r/ABCDEF/stats/100%25")).toBe("100%");
    expect(statsName("/r/ABCDEF/stats/%2541")).toBe("%41");
    expect(statsName("/r/ABCDEF/stats/a%2Fb%3F%23")).toBe("a/b?#");
    expect(statsName("/r/ABCDEF/stats/%C3%96mer")).toBe("Ömer");
  });

  it("returns null for a malformed or missing name", () => {
    expect(statsName("/r/ABCDEF/stats/100%")).toBeNull();
    expect(statsName("/r/ABCDEF/stats")).toBeNull();
  });
});
