import { describe, expect, it } from "vitest";
import { legacyStatsName, statsName, statsPath } from "./routes";

describe("stats paths", () => {
  it.each(["Ann", "100%", "%41", "a/b?#", "Ömer"])("round-trips %j without percent-escapes", (name) => {
    const path = statsPath("ABCDEF", name);
    expect(path).not.toContain("%");
    expect(path.split("/")).toHaveLength(5);
    expect(statsName(path)).toBe(name);
  });

  it("returns null for an invalid or missing id", () => {
    expect(statsName("/r/ABCDEF/stats/100%25")).toBeNull();
    expect(statsName("/r/ABCDEF/stats")).toBeNull();
    expect(statsName("/r/ABCDEF/stats/97-_vw")).toBeNull(); // decodes past U+10FFFF
  });

  it("reads the name from a link made before player ids", () => {
    expect(legacyStatsName("/r/ABCDEF/stats/Ann")).toBe("Ann");
    expect(legacyStatsName("/r/ABCDEF/stats/Zo%C3%AB%20B")).toBe("Zoë B");
    expect(legacyStatsName("/r/ABCDEF/stats/%E0%A4%A")).toBeNull(); // malformed escape
    expect(legacyStatsName("/r/ABCDEF/stats/" + "x".repeat(25))).toBeNull();
  });
});
