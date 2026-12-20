import { describe, expect, it } from "vitest";
import { playerId, playerName } from "./index";

describe("player ids", () => {
  it.each(["Ann", "100%", "%41", "a/b?#", "Ömer", "Zoë 🎯", "", "x".repeat(24)])("round-trips %j", (name) => {
    const id = playerId(name);
    expect(id).toMatch(/^[A-Za-z0-9_-]*$/);
    expect(playerName(id)).toBe(name);
  });

  it("uses no characters that need escaping in a URL path", () => {
    expect(playerId("100%")).toBe("MTAwJQ");
    expect(playerId("a/b")).toBe("YS9i");
  });

  it("rejects ids that are not valid", () => {
    expect(playerName("abc%")).toBeNull();
    expect(playerName("A")).toBeNull();
    expect(playerName("_w")).toBeNull(); // not valid UTF-8
    expect(playerName("QR")).toBeNull(); // not canonical: trailing bits set
    expect(playerName("97-_vw")).toBeNull(); // F7 BF BF BF: past U+10FFFF
    expect(playerName("9JCAgA")).toBeNull(); // U+110000
    expect(playerName("7aCA")).toBeNull(); // a lone surrogate, U+D800
  });
});
