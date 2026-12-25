import { CALIBRATION_MM, slantOf } from "@knurl/detector-onnx";
import { describe, expect, it, vi } from "vitest";
import { Twenty, type TwentyNote } from "./twenty";

const FRAME = { width: 1920, height: 1080 };
/** A board seen from the front, turned this far, with its middle this many mm to the right. */
const board = (slant = 0, right = 0, frame = FRAME) => {
  const a = (slant * Math.PI) / 180;
  const calibration = CALIBRATION_MM.map(({ x, y }) => ({
    x: 960 + 2 * (right + x * Math.cos(a) - y * Math.sin(a)),
    y: 540 + 2 * (x * Math.sin(a) + y * Math.cos(a)),
  }));
  return { boardFound: true, calibration, frame };
};
const NONE = { boardFound: false, calibration: [], frame: FRAME };

/** Looks 5 times a second. `agrees`: what the next checks find; the last one goes on. */
function setup(...agrees: boolean[]) {
  const notes: TwentyNote[] = [];
  const twenty = new Twenty((n) => notes.push(n));
  let at = 0;
  let checks = 0;
  /** For each look: "c" when it counts, "." when it waits, in capitals when it was checked, and "!" before a new start. */
  const look = (seen: Parameters<Twenty["look"]>[0], times = 1) =>
    Array.from({ length: times }, () => {
      at += 200;
      const says = twenty.look(seen, at);
      let counts = says === "counts";
      if (says === "check") {
        checks++;
        const right = agrees.length > 1 ? agrees.shift()! : agrees[0]!;
        counts = twenty.checked({ slant: slantOf(seen.calibration)!, turned: [], agrees: right }, at);
      }
      const again = counts && seen.boardFound && twenty.startsAgain() ? "!" : "";
      return again + (says === "check" ? (counts ? "C" : "X") : counts ? "c" : ".");
    }).join("");
  return { twenty, look, notes, checks: () => checks, now: (next: boolean) => void (agrees = [next]) };
}

describe("at the start", () => {
  it("counts from the first look at a board when the check agrees, and doesn't check again", () => {
    const s = setup(true);
    expect(s.look(NONE, 3)).toBe("ccc");
    expect(s.look(board(), 20)).toBe("C" + "c".repeat(19));
    expect(s.twenty.current()).toEqual({ doubts: false, sees: true });
  });

  it("lets one odd check stop nobody, and says nothing about it", () => {
    const s = setup(false, true, true);
    const heard = vi.fn();
    s.twenty.subscribe(() => void heard(s.twenty.current().doubts));
    expect(s.look(board(), 5)).toBe("XXCcc");
    expect(heard).not.toHaveBeenCalledWith(true);
  });

  it.each([
    [[false, false], 2],
    [[false, true, false], 3],
  ])("doubts after two that don't agree: %s", (agrees, looks) => {
    const s = setup(...agrees);
    s.look(board(), looks - 1);
    expect(s.twenty.current().doubts).toBe(false);
    s.look(board());
    expect(s.twenty.current().doubts).toBe(true);
  });
});

describe("while it doubts", () => {
  it("looks again every 3 seconds, so that the camera has time for the rest", () => {
    const s = setup(false);
    expect(s.look(board(), 40)).toBe("XX" + (".".repeat(14) + "X").repeat(2) + "........");
  });

  it("checks at once when the phone was put straight, and counts after two that agree, from the beginning", () => {
    const s = setup(false);
    s.look(board(9), 4);
    s.now(true);
    expect(s.look(board(1), 6)).toBe(".X!Cccc");
    expect(s.twenty.current().doubts).toBe(false);
  });

  it("doesn't count after one that agrees", () => {
    const s = setup(false, false, true, false);
    expect(s.look(board(), 50)).not.toMatch(/c/i);
  });

  it("goes on while someone is in front of the board, and says when it is gone", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.look(NONE, 4);
    expect(s.twenty.current()).toEqual({ doubts: true, sees: true });
    s.look(NONE, 2);
    expect(s.twenty.current()).toEqual({ doubts: true, sees: false });
    expect(s.look(board(), 1)).toMatch(/[.X]/);
    expect(s.twenty.current()).toEqual({ doubts: true, sees: true });
  });
});

describe("when the board moves in the picture", () => {
  it("waits until it stands still, checks once, and goes on where it was", () => {
    const s = setup(true);
    s.look(board(), 5);
    expect(s.look(board(0, 20)) + s.look(board(0, 40)) + s.look(board(0, 60)) + s.look(board(0, 61), 4)).toBe(
      "...Cccc",
    );
    expect(s.twenty.current().doubts).toBe(false);
  });

  it("does nothing for one odd look, for a tremble, or for somebody in front of the board", () => {
    const s = setup(true);
    s.look(board(), 5);
    // Its numbers can be wrong, so that look itself doesn't count.
    expect(s.look(board(20)) + s.look(board(), 3)).toBe(".ccc");
    expect(s.look(board(1, 4)) + s.look(board(-1, -4)) + s.look(board(2, 3))).toBe("ccc");
    expect(s.look(NONE, 30) + s.look(board(), 3)).toBe("c".repeat(33));
    expect(s.checks()).toBe(1);
  });

  it("notices a slow slide, and a picture of another size", () => {
    const s = setup(true);
    s.look(board());
    for (let mm = 1; mm <= 20; mm++) s.look(board(0, mm));
    expect(s.checks()).toBe(2);
    s.look(board(0, 20, { width: 1080, height: 1920 }), 3);
    expect(s.checks()).toBe(3);
  });

  it("doubts when it can't tell any more, and starts from the beginning afterwards", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    expect(s.look(board(5), 4)).toBe(".XX.");
    expect(s.twenty.current().doubts).toBe(true);
    s.now(true);
    expect(s.look(board(1, 20), 4)).toBe(".X!Cc");
  });

  it("goes on without a check when the board is back in its place, as after a hand in front of it", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    // For a moment, and long enough to doubt.
    expect(s.look(board(4, 9), 2) + s.look(board(), 2)).toBe(".Xcc");
    expect(s.look(board(4, 9), 3) + s.look(board(), 2)).toBe(".XX!cc");
    expect(s.twenty.current().doubts).toBe(false);
  });

  it("checks a board that is back in its place when it turned meanwhile: the phone can be on its side now", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    const turned = s.look(board(12)) + s.look(board(17)) + s.look(board(-14)) + s.look(board(-7));
    expect(turned + s.look(board(1), 6)).not.toMatch(/c/i);
    expect(s.twenty.current().doubts).toBe(true);
  });

  it("doesn't wait for ever for a board that keeps trembling", () => {
    const s = setup(true);
    s.look(board());
    const said = Array.from({ length: 14 }, (_, i) => s.look(board(0, 30 + (i % 2) * 8))).join("");
    expect(said).toContain("C");
    // And the same when it doubts already.
    const d = setup(false);
    d.look(board(), 3);
    d.now(true);
    expect(Array.from({ length: 40 }, (_, i) => d.look(board(0, 30 + (i % 2) * 8))).join("")).toContain("!C");
  });
});

describe("someone who says that this is the 20", () => {
  it("is never overruled, also after a small bump, a restart or somebody in front of the board", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.twenty.answer();
    expect(s.twenty.current().doubts).toBe(false);
    expect(s.look(board(), 3)).toBe("!ccc");
    expect(s.look(board(8, 30), 3) + s.look(NONE, 20) + s.look(board(-8), 3)).toBe("c".repeat(26));
    s.twenty.restart();
    expect(s.look(board(), 5)).toBe("ccccc");
    expect(s.checks()).toBe(2);
  });

  it("said it of that number, and of no other", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.twenty.answer();
    s.look(board());
    // One odd look changes nothing, but doesn't count either.
    expect(s.look(board(18)) + s.look(board(), 2)).toBe(".cc");
    expect(s.look(board(18), 3)).toBe(".XX");
    expect(s.twenty.current().doubts).toBe(true);
    // Back to where it was: that answer is over.
    expect(s.look(board(), 3)).not.toContain("c");
  });

  it("isn't asked anything without a board", () => {
    const s = setup(false);
    s.twenty.answer();
    expect(s.look(board(), 2)).toBe("XX");
  });
});

it("tells the camera log what each check found, and what a person said", () => {
  const s = setup(true, false);
  s.look(board(3));
  expect(s.notes).toEqual([{ slant: expect.closeTo(3, 5) as number, turned: [], agrees: true, counts: true }]);
  s.look(board(40), 3);
  s.twenty.answer();
  expect(s.notes.slice(1)).toEqual([
    { slant: expect.closeTo(40, 5) as number, turned: [], agrees: false, counts: false },
    { slant: expect.closeTo(40, 5) as number, turned: [], agrees: false, counts: false },
    { slant: expect.closeTo(40, 5) as number, said: true },
  ]);
});
