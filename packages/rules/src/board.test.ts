import { describe, expect, it } from "vitest";
import { ALL_SEGMENTS, segmentAt, segmentCenter, polar } from "./index";

// Independent reference: the detection spike's scoring formula (angle measured with y up).
const NUMBERS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
function reference(x: number, y: number): string {
  const r = Math.hypot(x, y);
  if (r <= 6.35) return "DB";
  if (r <= 15.9) return "SB";
  if (r > 170) return "MISS";
  const angle = ((((Math.atan2(-y, x) * 180) / Math.PI) % 360) + 360) % 360;
  const n = NUMBERS[Math.floor(((((99 - angle) % 360) + 360) % 360) / 18)];
  if (r >= 160) return `D${n}`;
  if (r >= 97.4 && r <= 107.4) return `T${n}`;
  return `S${n}`;
}

describe("board geometry", () => {
  it.each([
    [0, -165, "D20"],
    [0, -103, "T20"],
    [0, -50, "S20"],
    [165, 0, "D6"],
    [0, 165, "D3"],
    [-165, 0, "D11"],
    [0, 0, "DB"],
    [10, 0, "SB"],
    [0, -171, "MISS"],
  ])("(%d, %d) is %s", (x, y, s) => {
    expect(segmentAt(x, y)).toBe(s);
  });

  it("treats non-finite positions as a miss", () => {
    expect(segmentAt(NaN, 0)).toBe("MISS");
    expect(segmentAt(0, Infinity)).toBe("MISS");
  });

  it("splits sectors at 9 degrees either side of the centre", () => {
    expect(segmentAt(polar(8.9, 50).x, polar(8.9, 50).y)).toBe("S20");
    expect(segmentAt(polar(9.1, 50).x, polar(9.1, 50).y)).toBe("S1");
    expect(segmentAt(polar(-9.1, 50).x, polar(-9.1, 50).y)).toBe("S5");
  });

  it("agrees with the reference formula on a fine grid", () => {
    let checked = 0;
    for (let x = -180; x <= 180; x += 1.7) {
      for (let y = -180; y <= 180; y += 1.3) {
        expect(segmentAt(x, y)).toBe(reference(x, y));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50000);
  });

  it("puts every segment's centre inside that segment", () => {
    for (const s of ALL_SEGMENTS) {
      const p = segmentCenter(s);
      expect(segmentAt(p.x, p.y)).toBe(s);
    }
  });
});
