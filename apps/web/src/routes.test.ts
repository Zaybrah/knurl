import { describe, expect, it } from "vitest";
import { statsName, statsPath } from "./routes";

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
  });
});
