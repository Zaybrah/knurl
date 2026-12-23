/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { spokenSegment } from "./spoken";

const tokens = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

describe("spokenSegment", () => {
  it("reads segments the way players say them", () => {
    expect(spokenSegment("T20")).toBe("treble 20");
    expect(spokenSegment("D16")).toBe("double 16");
    expect(spokenSegment("S5")).toBe("single 5");
    expect(spokenSegment("SB")).toBe("single bull");
    expect(spokenSegment("DB")).toBe("bull");
    expect(spokenSegment("MISS")).toBe("miss");
  });
});

type Rgb = [number, number, number];

function token(name: string): Rgb {
  const hex = new RegExp(`--k-${name}:\\s*#([0-9a-f]{6})`, "i").exec(tokens)?.[1];
  if (!hex) throw new Error(`No hex token --k-${name}`);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function alphaToken(name: string, ground: Rgb): Rgb {
  const m = new RegExp(`--k-${name}:\\s*rgb\\((\\d+) (\\d+) (\\d+) / ([\\d.]+)\\)`).exec(tokens);
  if (!m) throw new Error(`No rgb token --k-${name}`);
  const a = Number(m[4]);
  return [1, 2, 3].map((i, j) => Math.round(Number(m[i]) * a + ground[j]! * (1 - a))) as Rgb;
}

function contrast(a: Rgb, b: Rgb): number {
  const lum = (c: Rgb) => {
    const [r, g, bl] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("colour tokens", () => {
  it.each([
    ["ink", "bg"],
    ["ink-muted", "bg"],
    ["ink-dim", "bg"],
    ["ink", "surface"],
    ["ink-muted", "surface"],
    ["ink", "raise"],
    ["ink-muted", "raise"],
    ["brass", "bg"],
    ["on-brass", "brass"],
    ["on-brass", "brass-hover"],
    ["ok", "bg"],
    ["bad", "bg"],
    ["bg", "ink"],
    ["toast-action", "ink"],
  ])("%s text on %s reaches 4.5:1", (fg, bg) => {
    expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["bg", "surface"])("bad text on its own tint over %s reaches 4.5:1", (ground) => {
    expect(contrast(token("bad"), alphaToken("bad-tint", token(ground)))).toBeGreaterThanOrEqual(4.5);
  });

  it("control borders reach 3:1", () => {
    const bg = token("bg");
    expect(contrast(alphaToken("line-strong", bg), bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(token("brass"), bg)).toBeGreaterThanOrEqual(3);
  });
});
