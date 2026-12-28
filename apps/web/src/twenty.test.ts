import { CALIBRATION_MM, slantOf } from "@knurl/detector-onnx";
import { fromFrameDetector, type DetectorEvent, type FrameDart, type FrameResult } from "@knurl/protocol/detector";
import { segmentAt } from "@knurl/rules";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyFirst } from "./emptyFirst";
import { Twenty, type NoCheck, type TwentyNote } from "./twenty";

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
type Seen = Parameters<Twenty["look"]>[0];

/** Looks 5 times a second. `agrees`: what the next checks find; the last one goes on. */
function setup(...agrees: boolean[]) {
  const notes: TwentyNote[] = [];
  let happened: string | null = "5";
  let busy = false;
  /** Why a check can't be done, and null when it can't be done yet. */
  let without: NoCheck | null | "nothing" = "nothing";
  const twenty = new Twenty(
    (n) => notes.push(n),
    () => happened,
    () => busy,
  );
  let at = 0;
  let checks = 0;
  /** What happens while the check with that number runs. */
  let during: [number, () => void] | null = null;
  /** Whether it counts now, and how it goes on. */
  const step = (seen: Seen) => {
    at += 200;
    const says = twenty.look(seen, at);
    let counts = says === "counts";
    if (says === "check" && without !== "nothing") counts = twenty.unchecked(at, without);
    else if (says === "check") {
      checks++;
      if (during?.[0] === checks) during[1]();
      const right = agrees.length > 1 ? agrees.shift()! : agrees[0]!;
      counts = twenty.checked({ slant: slantOf(seen.calibration)!, turned: [], sure: [], agrees: right }, at);
    }
    return { says, counts, goes: counts && seen.boardFound ? twenty.goesOn() : "on" };
  };
  /**
   * For each look: "c" when it counts, "." when it waits, in capitals when it was checked. Before it "!" when everything
   * begins again, and "~" when it goes on after a gap. "X" also when the check couldn't be done.
   */
  const look = (seen: Seen, times = 1) =>
    Array.from({ length: times }, () => {
      const { says, counts, goes } = step(seen);
      const mark = goes === "again" ? "!" : goes === "gap" ? "~" : "";
      return mark + (says === "check" ? (counts ? "C" : "X") : counts ? "c" : ".");
    }).join("");
  return {
    ...{ twenty, step, look, notes, checks: () => checks, time: () => at },
    now: (next: boolean) => void (agrees = [next]),
    happens: (what: string | null) => void (happened = what),
    touches: (on: boolean) => void (busy = on),
    during: (check: number, what: () => void) => void (during = [check, what]),
    can: (why: NoCheck | null | "nothing") => void (without = why),
  };
}

describe("at the start", () => {
  it("counts from the first look at a board when the check agrees, and doesn't check again", () => {
    const s = setup(true);
    expect(s.look(NONE, 3)).toBe("ccc");
    expect(s.look(board(), 20)).toBe("C" + "c".repeat(19));
    expect(s.twenty.current()).toEqual({ doubts: false, sees: true, whose: false, answered: false, checks: false });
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

it("says once that the board is somewhere else, also when the check there agrees", () => {
  const s = setup(true);
  s.look(board(), 5);
  expect(s.twenty.hasMoved()).toBe(false);
  // It trembles, and somebody's arm moves it for a moment.
  s.look(board(0, 8), 3);
  s.look(board(0, 40), 2);
  s.look(board(), 10);
  expect(s.twenty.hasMoved()).toBe(false);
  s.look(board(0, 40), 10);
  expect([s.twenty.hasMoved(), s.twenty.hasMoved()]).toEqual([true, false]);
  s.look(board(0, 40), 10);
  expect(s.twenty.hasMoved()).toBe(false);
});

describe("while it doubts", () => {
  it("looks again every 3 seconds, so that the camera has time for the rest", () => {
    const s = setup(false);
    expect(s.look(board(), 40)).toBe("XX" + (".".repeat(14) + "X").repeat(2) + "........");
  });

  it("checks once the phone was put straight and stands still, and counts after two that agree, from the beginning", () => {
    const s = setup(false);
    s.look(board(9), 4);
    s.now(true);
    // One second in the new place.
    expect(s.look(board(1), 10)).toBe(".....X!Cccc");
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
    expect(s.twenty.current()).toEqual({ doubts: true, sees: true, whose: false, answered: false, checks: false });
    s.look(NONE, 2);
    expect(s.twenty.current()).toEqual({ doubts: true, sees: false, whose: false, answered: false, checks: false });
    s.look(board());
    expect(s.twenty.current()).toEqual({ doubts: true, sees: true, whose: false, answered: false, checks: false });
  });
});

describe("when the board moves in the picture", () => {
  it("waits until it has stood still for a second, checks once, and goes on where it was", () => {
    const s = setup(true);
    s.look(board(), 5);
    expect(s.look(board(0, 20)) + s.look(board(0, 40)) + s.look(board(0, 60)) + s.look(board(0, 61), 8)).toBe(
      ".......Cccc",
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

  it("goes on without a check when an arm moved some points and they go back", () => {
    const s = setup(true, false);
    s.look(board(), 5);
    // All kinds of places, for 3 seconds.
    for (let i = 0; i < 15; i++) expect(s.look(board(3 * (i % 3), 12 + 7 * (i % 4)))).toBe(".");
    expect(s.look(board(), 3)).toBe("ccc");
    expect([s.checks(), s.twenty.current().doubts]).toEqual([1, false]);
  });

  it("notices a slow slide, a picture of another size, and other numbers in about the same place", () => {
    const s = setup(true);
    s.look(board());
    for (let mm = 1; mm <= 30; mm++) s.look(board(0, mm));
    expect(s.checks()).toBeGreaterThanOrEqual(2);
    const before = s.checks();
    s.look(board(0, 30, { width: 1080, height: 1920 }), 8);
    expect(s.checks()).toBe(before + 1);
    // A phone that suddenly stands 35 degrees turned, with wires that are 36 degrees off: 1 degree, and a little aside.
    s.look(board(1, 40, { width: 1080, height: 1920 }), 8);
    expect(s.checks()).toBe(before + 2);
  });

  it("doubts when two checks in the new place don't agree", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    expect(s.look(board(5), 9)).toBe(".....XX..");
    expect(s.twenty.current().doubts).toBe(true);
  });

  it("doesn't wait for ever for a board that keeps trembling", () => {
    const s = setup(true);
    s.look(board());
    const said = Array.from({ length: 30 }, (_, i) => s.look(board(0, 30 + (i % 2) * 8))).join("");
    expect(said).toContain("C");
    const d = setup(false);
    d.look(board(), 3);
    d.now(true);
    expect(Array.from({ length: 40 }, (_, i) => d.look(board(0, 30 + (i % 2) * 8))).join("")).toContain("!C");
  });
});

describe("after a doubt during a game", () => {
  /** The board moved, and it doubts. */
  const doubting = () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    s.look(board(5, 9), 9);
    expect(s.twenty.current().doubts).toBe(true);
    return s;
  };

  it("goes on with its darts when the board is back in its place and nothing happened", () => {
    const s = doubting();
    expect(s.look(board(1, 2), 3)).toBe("~ccc");
    expect(s.twenty.current().doubts).toBe(false);
  });

  it.each([
    ["something happened, also when the score is the same again", "7"],
    ["the phone lost its connection", null],
  ])("begins again when %s", (_, what) => {
    const s = doubting();
    s.happens(what);
    expect(s.look(board(), 3)).toBe("!ccc");
  });

  it("also when it didn't know what happened at the start of the doubt", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    s.happens(null);
    s.look(board(5, 9), 9);
    s.happens("5");
    expect(s.look(board(), 3)).toBe("!ccc");
  });

  it("begins again when the board stays somewhere else", () => {
    const s = doubting();
    s.now(true);
    expect(s.look(board(1, 30), 9)).toBe(".....X!Ccc");
  });

  it("checks a board that is back in its place when it turned meanwhile: the phone can be on its side now", () => {
    for (const s of [setup(true), doubting()]) {
      s.look(board(), 5);
      s.now(false);
      const turned = s.look(board(12, 9), 2) + s.look(board(17, 9)) + s.look(board(-14)) + s.look(board(-7));
      expect(turned + s.look(board(1), 12)).not.toMatch(/c/i);
      expect(s.twenty.current().doubts).toBe(true);
    }
  });

  it("also when only the first look after the doubt began showed that it turned", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    expect(s.look(board(5, 9), 7)).toBe(".....XX");
    s.look(board(17, 9));
    expect(s.look(board(1), 12)).not.toMatch(/c/i);
    expect(s.twenty.current().doubts).toBe(true);
  });

  it("takes what is new for old when it only waited, but for long", () => {
    const s = setup(true);
    s.look(board(), 5);
    const moves = Array.from({ length: 18 }, (_, i) => s.look(board(3 * (i % 3), 12 + 7 * (i % 4)))).join("");
    expect(moves).toBe(".".repeat(18));
    expect(s.look(board(), 2)).toBe("cc");
    // And after more than 5 seconds. Such a board is checked too, and doesn't agree once.
    s.now(false);
    const longer = Array.from({ length: 22 }, (_, i) => s.look(board(3 * (i % 3), 12 + 7 * (i % 4)))).join("");
    expect(longer).toMatch(/^\.+X$/);
    s.look(NONE, 6);
    expect(s.look(board(), 2)).toBe("~cc");
  });
});

describe("someone who says that this is the 20", () => {
  const answered = () => {
    const s = setup(false);
    s.look(board(), 3);
    s.twenty.answer();
    expect(s.twenty.current().doubts).toBe(false);
    return s;
  };

  it("is never overruled while the board stays there, also after a restart or somebody in front of it", () => {
    const s = answered();
    expect(s.look(board(), 3)).toBe("!ccc");
    expect(s.look(board(2, 3), 3) + s.look(NONE, 20) + s.look(board(), 3)).toBe("c".repeat(26));
    s.twenty.cameraStarts();
    expect(s.look(board(), 5)).toBe("ccccc");
    expect(s.checks()).toBe(2);
  });

  it("isn't forgotten because of a check that was running at the press", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.during(3, () => s.twenty.answer());
    s.look(board(), 20);
    expect(s.checks()).toBe(3);
    s.twenty.cameraStarts();
    expect(s.look(board(), 5)).toBe("ccccc");
  });

  it("is over when the phone was put on its side since then, also with the board in the same place", () => {
    const s = answered();
    s.look(board(), 3);
    for (const slant of [12, 12, 17, -14, -7]) s.look(board(slant, 9));
    s.look(board(1), 12);
    s.twenty.cameraStarts();
    expect(s.look(board(1), 5)).not.toMatch(/c/i);
  });

  it("said it of the board in that place, not only at that angle", () => {
    const s = answered();
    s.look(board(), 3);
    s.look(board(1, 40), 9);
    expect(s.twenty.current().doubts).toBe(true);
    // Also not after a restart: that answer is over.
    s.twenty.cameraStarts();
    expect(s.look(board(), 3)).toBe("XX.");
  });

  it("needn't say it again when the check agrees in the new place", () => {
    const s = answered();
    s.look(board(), 3);
    s.now(true);
    expect(s.look(board(1, 40), 8)).toBe(".....Ccc");
  });

  it("said it of what they saw, also when the model took other wires just before the press", () => {
    const s = setup(false);
    s.look(board(3), 3);
    const saw = s.twenty.place()!;
    s.look(board(-15));
    s.twenty.answer(saw);
    // Not the number that the model takes now.
    expect(s.look(board(-15)) + s.look(board(3), 2)).toBe(".!cc");
    expect(s.look(board(-15), 9)).toBe(".....XX..");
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
  const check = (slant: number, agrees: boolean) => ({
    slant: expect.closeTo(slant, 5) as number,
    ...{ turned: [], sure: [], agrees, counts: agrees },
  });
  expect(s.notes).toEqual([check(3, true)]);
  s.look(board(40), 8);
  s.twenty.answer();
  expect(s.notes.slice(1)).toEqual([
    check(40, false),
    check(40, false),
    { slant: expect.closeTo(40, 5) as number, said: "20" },
  ]);
  s.twenty.isAnother();
  expect(s.notes.at(-1)).toEqual({ slant: expect.closeTo(40, 5) as number, said: "another" });
});

describe("without the model that checks it", () => {
  it("counts nothing and asks after 10 seconds, and goes on by itself when the check comes later and agrees", () => {
    const s = setup(true);
    s.can(null);
    expect(s.look(board(), 50)).toBe("X".repeat(50));
    expect(s.twenty.current()).toMatchObject({ doubts: false, checks: true });
    s.look(board());
    expect(s.twenty.current()).toMatchObject({ doubts: true, checks: false });
    expect(s.notes).toEqual([{ slant: expect.closeTo(0, 5) as number, none: "slow" }]);
    expect(s.look(board(), 100)).not.toMatch(/c/i);
    s.can("nothing");
    // Two in a row, as after any doubt.
    expect(s.look(board(), 4)).toBe("X!Ccc");
    expect(s.twenty.current()).toMatchObject({ doubts: false, checks: false });
  });

  it("asks at once when it can't be there", () => {
    const s = setup(true);
    s.can("missing");
    s.look(board());
    expect(s.twenty.current().doubts).toBe(true);
    expect(s.notes).toEqual([{ slant: expect.closeTo(0, 5) as number, none: "missing" }]);
    // A person can still say it.
    s.twenty.answer();
    expect(s.look(board(), 30)).toBe("!c" + "c".repeat(29));
  });

  it("counts the 10 seconds for each check, also after a bump during a game", () => {
    const s = setup(true);
    s.can(null);
    s.look(board(), 40);
    s.can("nothing");
    s.look(board(), 100);
    s.can(null);
    // Five looks until the board stands still, and then 10 seconds.
    s.look(board(1, 30), 5 + 50);
    expect(s.twenty.current()).toMatchObject({ doubts: false, checks: true });
    s.look(board(1, 30));
    expect(s.twenty.current().doubts).toBe(true);
    expect(s.look(board(), 2)).toBe("~cc");
  });

  it("goes on when the board is back in its place before the check could be done", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.can(null);
    s.look(board(1, 30), 10);
    expect(s.look(board(), 3)).toBe("ccc");
    expect(s.twenty.current()).toMatchObject({ doubts: false, checks: false });
    // The next bump has its own 10 seconds, and so has the camera when it starts again.
    s.look(board(1, 30), 50);
    expect(s.twenty.current().doubts).toBe(false);
    s.twenty.cameraStarts();
    s.look(board(1, 30), 50);
    expect(s.twenty.current().doubts).toBe(false);
  });

  it("asks which number is the 20 after somebody said that it is our board", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.look({ ...board(1, 60), elsewhere: true }, 3);
    expect(s.twenty.current()).toMatchObject({ whose: true });
    s.twenty.isOurs(s.twenty.place()!);
    s.can(null);
    s.look(board(1, 60), 50);
    expect(s.twenty.current()).toMatchObject({ doubts: true, answered: true });
    s.look(board(1, 60), 2);
    expect(s.twenty.current()).toMatchObject({ doubts: true, answered: false, whose: false });
  });
});

describe("someone who reads another number", () => {
  const denied = () => {
    const s = setup(false);
    s.look(board(), 3);
    s.twenty.isAnother();
    s.now(true);
    return s;
  };

  it("isn't overruled by checks that agree: it doesn't even check there", () => {
    const s = denied();
    const before = s.checks();
    expect(s.look(board(), 400) + s.look(board(1, 5), 100) + s.look(NONE, 10) + s.look(board(), 100)).not.toMatch(/C/);
    expect(s.twenty.current().doubts).toBe(true);
    expect(s.checks()).toBe(before);
  });

  it("is asked again when the camera starts again, without a check", () => {
    const s = denied();
    s.twenty.cameraStarts();
    const before = s.checks();
    s.look(board());
    expect([s.twenty.current().doubts, s.checks()]).toEqual([true, before]);
  });

  it.each([
    ["was moved", board(1, 40)],
    ["was turned", board(-12)],
  ])("needn't do anything when the phone %s and the checks agree there", (_, there) => {
    const s = denied();
    s.look(board(), 5);
    expect(s.look(there, 10)).toMatch(/!Cc+$/);
    // Back in the old place they still know better.
    s.look(board(), 12);
    expect(s.twenty.current().doubts).toBe(true);
  });

  it("can say later that it is the 20 after all", () => {
    const s = denied();
    s.look(board(), 5);
    s.twenty.answer();
    s.twenty.cameraStarts();
    expect(s.look(board(), 5)).toBe("ccccc");
    // Later that place is checked as any other.
    s.look(board(1, 40), 10);
    expect(s.look(board(), 10)).toMatch(/Cc+$/);
  });

  it("isn't overruled either when the checks agreed just before the press", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.now(true);
    s.touches(true);
    s.look(board(), 60);
    s.twenty.isAnother();
    s.touches(false);
    expect(s.look(board(), 100)).not.toMatch(/c/i);
  });

  it("isn't overruled by a check that was running at the press, also when the one before it agreed", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.now(true);
    s.during(4, () => s.twenty.isAnother());
    expect(s.look(board(), 100)).not.toMatch(/c/i);
    expect([s.checks(), s.twenty.current().doubts]).toEqual([4, true]);
    expect(s.notes.slice(-2)).toMatchObject([{ said: "another" }, { agrees: true, counts: false }]);
    // Also when one would be enough.
    const again = setup(false);
    again.look(board(), 3);
    again.now(true);
    again.twenty.checkAgain();
    again.during(3, () => again.twenty.isAnother());
    expect(again.look(board(), 100)).not.toMatch(/c/i);
    expect(again.twenty.current().doubts).toBe(true);
  });

  it("isn't overruled by where it was sure before, when the board trembles back to that", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    s.look(board(0, 11), 9);
    expect(s.twenty.current().doubts).toBe(true);
    s.twenty.isAnother();
    s.now(true);
    expect(Array.from({ length: 50 }, (_, i) => s.look(board(0, 9 + 2 * (i % 2)))).join("")).not.toMatch(/c/i);
  });

  it("goes before what somebody said there earlier, also when the camera starts again", () => {
    const s = setup(true);
    s.can("missing");
    s.look(board());
    s.twenty.answer();
    s.look(board(0, 11), 9);
    s.twenty.isAnother();
    s.twenty.cameraStarts();
    expect(s.look(board(), 10)).not.toMatch(/c/i);
    expect(s.twenty.current().doubts).toBe(true);
  });

  it("is heard as well when the question was gone just before the press", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.twenty.isAnother();
    expect(s.twenty.isSure()).toBe(false);
    expect(s.look(board(), 10)).toBe("..........");
    expect(s.twenty.current().doubts).toBe(true);
  });

  it.each([
    ["29 mm", board(0, 29), false],
    ["31 mm", board(0, 31), true],
    ["9.5 degrees", board(9.5), false],
    ["10.5 degrees", board(10.5), true],
  ])("isn't asked any more when the checks agree %s further: that has to be 30 mm or 10 degrees", (_, there, goes) => {
    const s = denied();
    expect(/C/.test(s.look(there, 100))).toBe(goes);
    expect(s.twenty.current().doubts).toBe(!goes);
  });

  it("isn't asked again and again when the board trembles at that edge", () => {
    const s = denied();
    s.look(board(0, 32), 10);
    expect(Array.from({ length: 20 }, (_, i) => s.look(board(0, 28 + 4 * (i % 2)))).join("")).toBe("c".repeat(20));
  });

  it("needs two checks in another place: one that agreed before the press says nothing", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.now(true);
    while (s.checks() < 3) s.look(board());
    s.twenty.isAnother();
    expect(s.look(board(0, 60), 10)).toMatch(/^\.+X!Cc+$/);
  });

  it("can say that it is the 20 after a bump", () => {
    const s = denied();
    s.look(board(0, 20), 5);
    s.twenty.answer();
    expect(s.look(board(0, 20), 5)).toBe("!ccccc");
  });

  it("said it of our board: another one is checked", () => {
    const s = denied();
    s.twenty.otherBoard();
    expect(s.look(board())).toBe("!C");
  });
});

describe("while somebody touches the page", () => {
  it("doesn't take the question away, and does as soon as they are done, without another check", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.now(true);
    s.touches(true);
    expect(s.look(board(), 60)).not.toMatch(/C/);
    expect(s.twenty.current().doubts).toBe(true);
    const before = s.checks();
    s.touches(false);
    expect(s.look(board(), 3)).toBe("!ccc");
    expect(s.checks()).toBe(before);
  });

  it("checks again when the board moved meanwhile", () => {
    const s = setup(false);
    s.look(board(), 3);
    s.now(true);
    s.touches(true);
    s.look(board(), 60);
    s.now(false);
    s.touches(false);
    expect(s.look(board(1, 40), 10)).not.toMatch(/c/i);
  });

  it("also not when the board is back in its old place", () => {
    const s = setup(true);
    s.look(board(), 5);
    s.now(false);
    s.look(board(5, 9), 9);
    s.touches(true);
    expect(s.look(board(), 10)).toBe(".".repeat(10));
    s.touches(false);
    expect(s.look(board(), 2)).toBe("~cc");
  });

  it("doesn't wait with a page that asks nothing", () => {
    const s = setup(true);
    s.touches(true);
    expect(s.look(board(), 3)).toBe("Ccc");
    expect(s.look(board(1, 40), 9)).toBe(".....Cccc");
  });
});

it("checks once a minute when nobody has answered for a minute, and at once when something moves", () => {
  const s = setup(false);
  s.look(board(), 300);
  const early = s.checks();
  expect(early).toBeGreaterThan(18);
  s.look(board(), 900);
  expect(s.checks() - early).toBeGreaterThanOrEqual(2);
  expect(s.checks() - early).toBeLessThanOrEqual(4);
  const before = s.checks();
  s.look(board(1, 40), 8);
  expect(s.checks()).toBeGreaterThan(before);
});

it("checks once more when somebody asks for it, and says so meanwhile", () => {
  const s = setup(true);
  s.can("off");
  s.look(board(), 3);
  s.can(null);
  s.twenty.checkAgain();
  expect(s.twenty.current()).toMatchObject({ doubts: false, checks: true });
  s.look(board(), 10);
  s.can("nothing");
  expect(s.look(board(), 2)).toBe("!Cc");
  // Not when it is sure already.
  s.twenty.checkAgain();
  expect(s.look(board(), 2)).toBe("cc");
});

/**
 * Ann and Bob, with the parts that the camera page uses: this check, the count of the darts and what decides whether they
 * count. What the camera reports changes a small game, as the server does.
 */
describe("in a game", () => {
  afterEach(() => void vi.useRealTimers());
  const tip = (x: number, y: number): FrameDart => ({
    boardX: x,
    boardY: y,
    segment: segmentAt(x, y),
    confidence: 0.9,
  });
  const [T20, S6, D3, S11] = [tip(0, -102), tip(120, 0), tip(0, 165), tip(-120, 0)];

  async function game() {
    vi.useFakeTimers();
    const s = setup(true);
    /** The darts of each turn: Ann, Bob, Ann and so on. */
    const turns: string[][] = [[]];
    let seq = 1;
    const says: string[] = [];
    const changed = () => s.happens(String(++seq));
    s.happens("1");
    let answer: ((f: FrameResult | null) => void) | undefined;
    const detector = fromFrameDetector({
      ...{ id: "camera", label: "Camera", maxFps: 1000, now: s.time },
      detector: { detect: () => new Promise<FrameResult | null>((r) => (answer = r)) },
    });
    const first = new EmptyFirst(
      () => `g ${turns.length - 1}`,
      () => undefined,
      () => undefined,
      () => turns.at(-1)!.length,
      (left) => {
        says.push(left === null ? "counts" : `left ${left}`);
        if (left === null) detector.visitOver!();
      },
    );
    const report = (e: DetectorEvent) => {
      if (!first.passes(e)) return;
      if (e.type === "dart" && turns.at(-1)!.length < 3) turns.at(-1)!.push(e.dart.segment);
      else if (e.type === "takeout" && turns.at(-1)!.length > 0) turns.push([]);
      else return;
      changed();
    };
    await detector.start({
      ...{ video: {}, emit: report },
      signal: { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined },
    });
    const look = async (seen: Seen, times: number, ...darts: FrameDart[]) => {
      for (let i = 0; i < times; i++) {
        await vi.advanceTimersByTimeAsync(10);
        const { counts, goes } = s.step(seen);
        if (counts) first.look({ boardFound: seen.boardFound, darts });
        const after = goes !== "on" && { after: goes };
        answer!(counts ? { boardFound: seen.boardFound, darts: seen.boardFound ? darts : [], ...after } : null);
        await vi.advanceTimersByTimeAsync(1);
      }
    };
    await look(board(), 8);
    return {
      ...{ s, look, turns, says },
      tap: (dart: string) => (turns.at(-1)!.push(dart), changed()),
      next: () => {
        turns.push([]);
        changed();
        detector.visitOver!();
        first.visitOver();
      },
      undoNext: () => {
        turns.pop();
        changed();
        detector.visitBack!();
        first.visitBack();
      },
    };
  }

  it("counts as always", async () => {
    const g = await game();
    await g.look(board(), 5, T20);
    await g.look(board(), 5, T20, S6);
    await g.look(board(), 8);
    await g.look(board(), 5, D3);
    expect(g.turns).toEqual([["T20", "S6"], ["D3"]]);
  });

  it("gives Bob's dart to Bob after Ann's arm was in front of the board, also when that led to a doubt", async () => {
    for (const looks of [6, 20]) {
      const g = await game();
      await g.look(board(), 5, T20);
      await g.look(board(), 5, T20, S6);
      g.s.now(false);
      // Her arm shifts the points while she pulls them out.
      await g.look(board(4, 9), looks, T20);
      expect(g.s.twenty.current().doubts).toBe(looks === 20);
      await g.look(board(), 8);
      await g.look(board(), 5, D3);
      expect(g.turns).toEqual([["T20", "S6"], ["D3"]]);
      expect(g.says).toEqual([]);
    }
  });

  it("doesn't give Bob's dart to Ann when he threw during the doubt: her turn ends, and he taps his", async () => {
    const g = await game();
    await g.look(board(), 5, T20);
    g.s.now(false);
    await g.look(board(4, 9), 20);
    await g.look(board(4, 9), 10, D3);
    await g.look(board(), 10, D3);
    expect(g.turns).toEqual([["T20"], []]);
  });

  describe("after somebody was in front of the board", () => {
    /** Ann has two darts in the score, and nobody sees the board for so many seconds. */
    async function hidden(seconds: number) {
      const g = await game();
      await g.look(board(), 5, T20);
      await g.look(board(), 5, T20, S6);
      await g.look(NONE, seconds * 5);
      return g;
    }

    it.each([4, 5, 7, 9, 11, 30])("doesn't give Bob's dart to Ann when hers are gone: %i seconds", async (seconds) => {
      const g = await hidden(seconds);
      await g.look(board(), 8, D3);
      expect(g.turns).toEqual([["T20", "S6"], []]);
      // He taps that one, and the next one counts.
      await g.look(board(), 5, D3, S11);
      expect(g.turns).toEqual([["T20", "S6"], ["S11"]]);
    });

    it("nor his second one, when there are only a few looks between them", async () => {
      const g = await hidden(11);
      await g.look(board(), 2, D3);
      await g.look(board(), 8, D3, S11);
      expect(g.turns).toEqual([["T20", "S6"], []]);
    });

    it("also when the board is somewhere else in the picture by then", async () => {
      const g = await hidden(7);
      await g.look(board(1, 60), 20, D3);
      expect(g.turns).toEqual([["T20", "S6"], []]);
    });

    it.each([4, 5, 7, 9, 11, 30])("counts Ann's third when one of hers is still there: %i seconds", async (seconds) => {
      const g = await hidden(seconds);
      await g.look(board(), 4, S6, D3);
      expect(g.turns).toEqual([["T20", "S6", "D3"]]);
    });

    it("waits for a dart of hers that isn't seen at once, and then counts the new one", async () => {
      const g = await hidden(5);
      await g.look(board(), 4, D3);
      expect(g.turns).toEqual([["T20", "S6"]]);
      await g.look(board(), 1, D3, S6);
      expect(g.turns).toEqual([["T20", "S6", "D3"]]);
    });

    it("counts her third as before when it was only for a moment", async () => {
      const g = await hidden(2);
      await g.look(board(), 3, D3);
      expect(g.turns).toEqual([["T20", "S6", "D3"]]);
    });
  });

  it("never counts a dart in another board while somebody is in front of ours, and goes on with ours after it", async () => {
    const theirs = { ...board(1, 500), elsewhere: true };
    const g = await game();
    await g.look(board(), 5, T20);
    await g.look(NONE, 50);
    await g.look(theirs, 20, D3);
    await g.look(theirs, 20, D3, S11);
    expect(g.turns).toEqual([["T20"]]);
    // Ann's dart is still there, and she throws on.
    await g.look(board(), 5, T20);
    await g.look(board(), 5, T20, S6);
    expect(g.turns).toEqual([["T20", "S6"]]);
    expect(g.says).toEqual([]);
  });

  it("leaves the turn to people when somebody says that the board is there now", async () => {
    const moved = { ...board(1, 500), elsewhere: true };
    const g = await game();
    await g.look(board(), 5, T20);
    await g.look(NONE, 50);
    await g.look(moved, 5, T20);
    g.s.twenty.isOurs(g.s.twenty.place()!);
    await g.look(moved, 1, T20, S6);
    // The camera takes it from here on.
    await g.look(board(1, 500), 9, T20, S6);
    expect(g.turns).toEqual([["T20"]]);
    expect(g.says).toEqual(["left g 0"]);
    g.next();
    await g.look(board(1, 500), 8);
    await g.look(board(1, 500), 5, S11);
    expect(g.turns).toEqual([["T20"], ["S11"]]);
  });

  describe("when it saw none of the darts of this turn", () => {
    /** Ann tapped a dart that fell out, and nobody sees the board for so many seconds. */
    async function hidden(seconds: number) {
      const g = await game();
      g.tap("MISS");
      await g.look(board(), 5);
      await g.look(NONE, seconds * 5);
      return g;
    }

    it("counts the next one for the turn", async () => {
      const g = await hidden(7);
      await g.look(board(), 5, D3);
      expect(g.turns).toEqual([["MISS", "D3"]]);
    });

    it("but not after more than 10 seconds, when it was there before anyone looked", async () => {
      const g = await hidden(11);
      await g.look(board(), 8, D3);
      expect(g.turns).toEqual([["MISS"]]);
      await g.look(board(), 5, D3, S11);
      expect(g.turns).toEqual([["MISS", "S11"]]);
    });
  });

  describe("with a board that can be another one than ours", () => {
    const theirs = { ...board(1, 500), elsewhere: true };

    it("asks whose it is, and counts nothing there, however well the check of the 20 would go", () => {
      const s = setup(true);
      s.look(board(), 3);
      expect(s.look(theirs, 30)).toBe(".".repeat(30));
      expect(s.checks()).toBe(1);
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: true });
    });

    /** The camera takes it from the next look on. */
    const taken = board(1, 500);

    it("checks the 20 there when a person says that it is ours, and then begins again", () => {
      const s = setup(true);
      s.look(board(), 3);
      s.look(theirs, 10);
      s.twenty.isOurs(s.twenty.place()!);
      // From the press on, until the check is done.
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: true, answered: true, checks: false });
      expect(s.look(theirs)).toBe("X");
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: true, answered: true, checks: false });
      expect(s.look(taken, 3)).toBe("!Ccc");
      expect(s.twenty.current()).toMatchObject({ doubts: false, whose: false, answered: false, checks: false });
    });

    it("asks about the 20 when it doubts that after the answer, and counts nothing", () => {
      const s = setup(true, false);
      s.look(board(), 3);
      s.look(theirs, 10);
      s.twenty.isOurs(s.twenty.place()!);
      s.look(theirs);
      expect(s.look(taken, 20)).not.toMatch(/c/i);
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: false, answered: false, checks: false });
      s.twenty.answer();
      expect(s.look(taken, 2)).toBe("!cc");
    });

    it("asks again when the camera sees one in yet another place by then", () => {
      const s = setup(true);
      s.look(board(), 3);
      s.look(theirs, 10);
      const pressed = s.twenty.place()!;
      const third = { ...board(1, -400), elsewhere: true };
      s.look(third);
      s.twenty.isOurs(pressed);
      expect(s.look(third, 10)).toBe(".".repeat(10));
      expect(s.twenty.current()).toMatchObject({ whose: true, answered: false, checks: false });
      // And ours is still where it was.
      expect(s.look(board(), 2)).toBe("~cc");
    });

    it("doesn't count in the old place either after the answer: the neighbours' board can be there now", () => {
      const s = setup(true);
      s.look(board(), 3);
      s.look(theirs, 10);
      s.twenty.isOurs(s.twenty.place()!);
      s.look(theirs);
      expect(s.look({ ...board(), elsewhere: true }, 10)).toBe(".".repeat(10));
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: true });
    });

    it("stops asking whose it is as soon as ours is back, also when it was bumped a little", () => {
      const s = setup(false);
      s.look(board(), 3);
      s.look(theirs, 10);
      s.look(board(0, 60));
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: false });
    });

    it("asks it also about a board that it was sure of before the game began", () => {
      const s = setup(true);
      s.look(taken, 10);
      expect(s.look(theirs, 10)).toBe(".".repeat(10));
      expect(s.twenty.current()).toMatchObject({ doubts: true, whose: true });
      // Ours is back: it wasn't sure of that one any more, so it checks it.
      expect(s.look(board(), 12)).toMatch(/^X\.+!Cc+$/);
      expect(s.twenty.current()).toMatchObject({ doubts: false, whose: false });
    });

    it("checks the 20 there after the answer, however sure it was before the game, and begins again", () => {
      const s = setup(true);
      s.look(taken, 10);
      s.look(theirs, 10);
      s.twenty.isOurs(s.twenty.place()!);
      expect(s.look(theirs) + s.look(taken, 3)).toBe("X!Ccc");
    });

    it("doesn't ask it without a game any more: then it only checks the 20", () => {
      const s = setup(true);
      s.look(board(), 3);
      s.look(theirs, 10);
      expect(s.look(taken, 10)).toMatch(/C/);
      expect(s.twenty.current()).toMatchObject({ doubts: false, whose: false });
    });

    it("goes on without an answer when ours is back in its place", () => {
      const s = setup(true);
      s.look(board(), 3);
      // Theirs hangs slanted: that says nothing about ours.
      s.look({ ...board(14, 500), elsewhere: true }, 20);
      expect(s.look(board(), 3)).toBe("~ccc");
      expect(s.twenty.current()).toMatchObject({ doubts: false, whose: false });
      s.look(theirs, 5);
      s.happens("6");
      expect(s.look(board(), 3)).toBe("!ccc");
    });
  });

  it("is sure of a board that it saw last where it checked it, also with somebody in front of it now", () => {
    const s = setup(true);
    const { isSure } = s.twenty;
    expect(isSure()).toBe(false);
    s.look(board());
    expect(isSure()).toBe(true);
    s.look(NONE, 50);
    expect(isSure()).toBe(true);
    // Another one, until it has checked that.
    s.look(board(2, 300));
    expect(isSure()).toBe(false);
    s.look(board(2, 300), 8);
    expect(isSure()).toBe(true);
    s.now(false);
    s.look(board(5), 9);
    expect(isSure()).toBe(false);
    s.twenty.answer();
    expect(isSure()).toBe(true);
    // In the same place, but the phone turned meanwhile.
    const turned = setup(true);
    turned.look(board(), 5);
    turned.now(false);
    turned.look(board(12, 9), 2);
    for (const slant of [17, -14, -7]) turned.look(board(slant, 9));
    turned.look(board(1), 12);
    expect([turned.twenty.current().doubts, turned.twenty.isSure()]).toEqual([true, false]);
    // After a start it has to see it first.
    s.twenty.cameraStarts();
    expect(isSure()).toBe(false);
  });

  it("begins again when the camera takes another board: what it knew was about the wrong one", () => {
    const s = setup(true);
    s.look(board(), 3);
    s.twenty.answer();
    s.twenty.otherBoard();
    expect(s.look(board(2, 300), 3)).toBe("!Ccc");
  });

  /** The phone fell and stands somewhere else, with one dart of Ann in the score. */
  async function moved() {
    const g = await game();
    await g.look(board(), 5, T20);
    g.s.now(false);
    await g.look(board(8, 40), 20, T20);
    expect(g.s.twenty.current().doubts).toBe(true);
    g.s.now(true);
    await g.look(board(1, 30), 12, T20);
    expect(g.s.twenty.current().doubts).toBe(false);
    expect(g.says).toEqual(["left g 0"]);
    return g;
  }

  it("leaves the rest of the turn to people when the phone stands somewhere else, whatever happens in the board", async () => {
    const g = await moved();
    await g.look(board(1, 30), 6, T20, S6);
    await g.look(board(1, 30), 10);
    // Bob already throws, nobody pressed anything, and his darts come out.
    await g.look(board(1, 30), 10, D3);
    await g.look(board(1, 30), 10);
    expect(g.turns).toEqual([["T20"]]);
    g.next();
    await g.look(board(1, 30), 5);
    await g.look(board(1, 30), 5, S11);
    expect(g.turns).toEqual([["T20"], ["S11"]]);
    expect(g.says).toEqual(["left g 0", "counts"]);
  });

  it("doesn't count what is still in the board at that Next, and waits again when it is undone", async () => {
    const g = await moved();
    await g.look(board(1, 30), 6, T20, S6);
    g.next();
    await g.look(board(1, 30), 8, T20, S6);
    expect(g.turns).toEqual([["T20"], []]);
    g.undoNext();
    await g.look(board(1, 30), 8, T20, S6, D3);
    expect(g.turns).toEqual([["T20"]]);
    expect(g.says).toEqual(["left g 0", "counts", "left g 0"]);
  });

  it("is over when no dart is left in the score of that turn, or when another camera ended it", async () => {
    const g = await moved();
    g.turns[0] = [];
    await g.look(board(1, 30), 10);
    await g.look(board(1, 30), 5, S6);
    expect(g.turns).toEqual([["S6"]]);
    const other = await moved();
    other.turns.push([]);
    await other.look(board(1, 30), 10);
    await other.look(board(1, 30), 5, S6);
    expect(other.turns).toEqual([["T20"], ["S6"]]);
  });

  it("starts as always in a turn without darts in the score", async () => {
    const g = await game();
    g.s.now(false);
    await g.look(board(8, 40), 20);
    g.s.now(true);
    await g.look(board(1, 30), 20);
    await g.look(board(1, 30), 5, S6);
    expect([g.turns, g.says]).toEqual([[["S6"]], []]);
  });

  it("leaves the turn to people when someone tapped during the doubt, also with the board back in its place", async () => {
    const g = await game();
    await g.look(board(), 5, T20);
    g.s.now(false);
    await g.look(board(4, 9), 20, T20, S6);
    g.tap("S6");
    await g.look(board(), 10, T20, S6);
    await g.look(board(), 10);
    expect([g.turns, g.says]).toEqual([[["T20", "S6"]], ["left g 0"]]);
  });
});
