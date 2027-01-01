import { CALIBRATION_MM, secondOpinion, type TwentyCheck, type TwentyDoubt } from "@knurl/detector-onnx";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SaidTwenty } from "./components/SaidTwenty";
import { isAsThen, keepable, type Keeps, keptTwenty, type KeptTwenty } from "./keptTwenty";
import cases from "./keptTwenty.cases.json";
import { type BoardPlace, Twenty, type TwentyNote } from "./twenty";

const HOUR = 3_600_000;
const FRAME = { width: 1920, height: 1080 };
/** A board seen from the front, turned this far, with its middle this many mm to the right. */
const board = (slant = 0, right = 0, frame = FRAME): BoardPlace => {
  const a = (slant * Math.PI) / 180;
  const points = CALIBRATION_MM.map(({ x, y }) => ({
    x: 960 + 2 * (right + x * Math.cos(a) - y * Math.sin(a)),
    y: 540 + 2 * (x * Math.sin(a) + y * Math.cos(a)),
  }));
  return { points, frame, slant };
};
/** On a board that is always asked about: the same 20 upside down, but less sure. */
const unsure = (more: Partial<TwentyCheck> = {}): TwentyCheck => ({
  ...{ slant: 0, turned: [0, 0, 0, 180, 180, 180], sure: [0.9, 0.9, 0.9, 0.8, 0.8, 0.8], agrees: false, why: "steady" },
  ...more,
});
const kept = () => keepable(unsure(), board(), 0)!;

describe("the cases that were measured on real boards", () => {
  type Found = { slant: number; points: number[][]; looks: (number[] | null)[] };
  /** What the check says when the second model finds this. */
  const check = ({ slant, looks }: Found) => {
    const left = [...looks];
    return secondOpinion(slant, (turn) => {
      expect(left.length).toBeGreaterThan(0);
      const look = left.shift()!;
      return Promise.resolve(look && { slant: ((((look[0]! + turn + 180) % 360) + 360) % 360) - 180, sure: look[1]! });
    });
  };
  const place = ({ slant, points }: Found): BoardPlace => ({
    ...{ slant, frame: { width: 800, height: 800 } },
    points: points.map(([x, y]) => ({ x: x!, y: y! })),
  });

  it.each(cases.map((c) => [`${c.case}: ${c.what}`, c] as const))("%s", async (_, c) => {
    const keeps = keepable(await check(c.then), place(c.then), 0);
    const now = await check(c.now);
    const isUsed = keeps !== null && isAsThen(keeps, now, place(c.now), HOUR);
    expect(now.agrees ? "counts" : isUsed ? "used" : "asks").toBe(c.answer);
    if (c.why === "not kept") expect(keeps).toBeNull();
    if (c.why === "slanted") expect(now.why).toBe("slanted");
    if (c.why === "another 20") expect(now.why).toBe("another");
  });
});

describe("what is kept", () => {
  it("is only what a check found that was unsure, and surer of the picture as it is", () => {
    expect(kept()).toMatchObject({ slant: 0, at: 0, looks: [{ twenty: 0, sure: 0.9 }, {}, {}, {}, {}, {}] });
    const no = (more: Partial<TwentyCheck>) => expect(keepable(unsure(more), board(), 0)).toBeNull();
    for (const why of ["another", "slanted"] as TwentyDoubt[]) no({ why, turned: [40], sure: [0.9] });
    no({ sure: [0.8, 0.8, 0.8, 0.8, 0.8, 0.8] });
    no({ sure: [0.8, 0.8, 0.8, 0.9, 0.9, 0.9] });
    // The page is told from outside what the check says, or both agree.
    no({ turned: [], sure: [] });
    const { why: _, ...agrees } = unsure({ agrees: true });
    expect(keepable(agrees, board(), 0)).toBeNull();
    // On average, and not the least sure look of each, as the check itself does.
    expect(keepable(unsure({ sure: [0.9, 0.9, 0.5, 0.7, 0.7, 0.7], why: "surer" }), board(), 0)).not.toBeNull();
  });
});

describe("whether it still holds", () => {
  const holds = (more: Partial<TwentyCheck> = {}, place = board(), at = HOUR) =>
    isAsThen(kept(), unsure(more), place, at);

  it("does with the same angles, within 4 degrees", () => {
    expect(holds()).toBe(true);
    expect(holds({ slant: 4, turned: [4, -4, 0, -176, 176, 180] })).toBe(true);
    expect(holds({ slant: 4.1 })).toBe(false);
    for (let i = 0; i < 6; i++)
      expect(holds({ turned: unsure().turned.map((t, n) => (n === i ? t! + 4.1 : t)) }), `look ${i}`).toBe(false);
  });

  it("doesn't when a look has no board that had one, or the other way round", () => {
    const missing = { turned: [0, 0, 0, 180, null, 180], sure: [0.9, 0.9, 0.9, 0.8, null, 0.8], why: "surer" as const };
    expect(holds(missing)).toBe(false);
    const then = keepable(unsure(missing), board(), 0)!;
    expect(isAsThen(then, unsure(missing), board(), HOUR)).toBe(true);
    expect(isAsThen(then, unsure(), board(), HOUR)).toBe(false);
  });

  it("doesn't for a phone that is upside down by now, with the same angles", () => {
    expect(holds({ sure: [0.8, 0.8, 0.8, 0.9, 0.9, 0.9], why: "surer" })).toBe(false);
    expect(holds({ sure: [0.8, 0.8, 0.8, 0.8, 0.8, 0.8] })).toBe(false);
  });

  it("doesn't when it finds another 20, or hangs too slanted", () => {
    for (const why of ["another", "slanted"] as TwentyDoubt[]) expect(holds({ why })).toBe(false);
  });

  it("does with the board in the same place, within 10 mm, in a picture of the same size", () => {
    expect([holds({}, board(0, 9.9)), holds({}, board(0, 10.1))]).toEqual([true, false]);
    expect(holds({}, board(0, 0, { width: 1080, height: 1920 }))).toBe(false);
    expect(holds({}, board(0, 0, { width: 1920, height: 1081 }))).toBe(false);
    expect(holds({}, board(0, 0, { width: 1921, height: 1080 }))).toBe(false);
  });

  it("does for 12 hours, and not when the clock was set back", () => {
    expect([holds({}, board(), 12 * HOUR), holds({}, board(), 12 * HOUR + 1), holds({}, board(), -1)]).toEqual([
      ...[true, false, false],
    ]);
  });
});

describe("in the browser", () => {
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
      removeItem: (k: string) => void saved.delete(k),
    });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const load = (check = "b", now = HOUR) => keptTwenty(check, () => now).load();

  it("comes back as it was, only for the same check, and only for 12 hours", () => {
    const save = () => keptTwenty("b").save(kept());
    save();
    expect(load()).toMatchObject(kept());
    for (const other of [() => load("c"), () => load("b", 13 * HOUR), () => load("b", -1)]) {
      save();
      expect(other()).toBeNull();
      // It is gone, and not only passed over.
      expect(saved.size).toBe(0);
    }
    save();
    keptTwenty("b").forget();
    expect(saved.size).toBe(0);
  });

  it("isn't misled by something else there, or by a browser that keeps nothing", () => {
    const good = { ...kept(), by: "/models/knurl-darts-0.4.0.onnx b" };
    // As the page kept it when 0.4.0 counted.
    saved.set("knurl.the20", JSON.stringify(good));
    expect(load()).toMatchObject(kept());
    for (const bad of [
      ...["", "{", "null", "7", "[]", "{}"],
      ...[
        { ...good, points: good.points.slice(1) },
        { ...good, points: [{ x: 1 }, {}, {}, {}] },
        { ...good, looks: good.looks.slice(1) },
        { ...good, looks: [...good.looks.slice(1), { twenty: "0", sure: 1 }] },
        { ...good, frame: { width: 800 } },
        { ...good, frame: null },
        { ...good, slant: null },
        { ...good, at: "1" },
      ].map((x) => JSON.stringify(x)),
    ]) {
      saved.set("knurl.the20", bad);
      expect(load(), bad).toBeNull();
    }
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    const keeps = keptTwenty("b");
    expect(() => (keeps.save(kept()), keeps.forget())).not.toThrow();
    expect(keeps.load()).toBeNull();
  });
});

describe("the page", () => {
  /** What the phone keeps, from one page to the next. */
  const phone = () => {
    const store: { now: KeptTwenty | null } = { now: null };
    const keeps: Keeps = {
      load: () => store.now,
      save: (k) => void (store.now = k),
      forget: () => void (store.now = null),
    };
    const clock = { now: 20 * HOUR };
    /** Opens the page. `finds`: what each check finds there. */
    const open = (finds: TwentyCheck = unsure()) => {
      const notes: TwentyNote[] = [];
      const is = { finds, busy: false };
      const twenty = new Twenty(
        (n) => notes.push(n),
        () => "5",
        () => is.busy,
        keeps,
        () => clock.now,
      );
      let at = 0;
      let checks = 0;
      /** "c" counts, "." waits, in capitals when it was checked. */
      const look = (place = board(), times = 1) =>
        Array.from({ length: times }, () => {
          at += 200;
          const says = twenty.look({ boardFound: true, calibration: place.points, frame: place.frame }, at);
          if (says !== "check") return says === "counts" ? "c" : ".";
          checks++;
          return twenty.checked(is.finds, at) ? "C" : "X";
        }).join("");
      return { twenty, look, notes, is, checks: () => checks };
    };
    return { store, clock, open };
  };
  /** Somebody pressed "20" on such a board, on a page that is gone by now. */
  const pressed = () => {
    const p = phone();
    const page = p.open();
    expect(page.look(board(), 5)).toBe("XX...");
    const told: (number | null)[] = [];
    page.twenty.subscribe(() => void told.push(page.twenty.saidAt()));
    page.twenty.answer();
    expect(told).toEqual([20 * HOUR]);
    expect(page.look(board(), 3)).toBe("ccc");
    expect(p.store.now).not.toBeNull();
    return p;
  };

  it("counts at the first check after a reload, says since when, and writes it in the log", () => {
    const p = pressed();
    p.clock.now += 2 * HOUR;
    const page = p.open();
    const doubts = vi.fn();
    page.twenty.subscribe(() => void doubts(page.twenty.current().doubts));
    expect(page.look(board(0, 3), 10)).toBe("C" + "c".repeat(9));
    expect(doubts).not.toHaveBeenCalledWith(true);
    expect(page.twenty.saidAt()).toBe(20 * HOUR);
    expect(page.notes).toEqual([{ ...unsure(), counts: true, kept: true }]);
    // A reload doesn't make the 12 hours longer.
    expect(p.store.now!.at).toBe(20 * HOUR);
    p.clock.now += 11 * HOUR;
    expect(p.open().look(board(), 3)).toBe("XX.");
  });

  it("doesn't need it when both models agree, and then nobody said it", () => {
    const p = pressed();
    const page = p.open({ slant: 0, turned: [0, 0, 0], sure: [0.9, 0.9, 0.9], agrees: true });
    expect([page.look(), page.twenty.saidAt()]).toEqual(["C", null]);
    // It is still the same place.
    expect(p.store.now).not.toBeNull();
    // Elsewhere it isn't any more.
    page.look(board(0, 40), 10);
    expect(p.store.now).toBeNull();
  });

  it.each([
    ["another 20", unsure({ turned: [40], sure: [0.9], why: "another" }), board()],
    ["the board upside down", unsure({ sure: [0.8, 0.8, 0.8, 0.9, 0.9, 0.9], why: "surer" }), board()],
    ["the board in another place", unsure(), board(0, 12)],
  ])("asks and forgets it when it finds %s, but not after one odd look", (_, finds, place) => {
    const p = pressed();
    const page = p.open(finds);
    expect(page.look(place)).toBe("X");
    expect([page.twenty.current().doubts, p.store.now === null]).toEqual([false, false]);
    expect(page.look(place, 60)).not.toMatch(/c/i);
    expect([page.twenty.current().doubts, p.store.now]).toEqual([true, null]);
    // Also when it would find the same again later.
    page.is.finds = unsure();
    expect(page.look(board(), 60)).not.toMatch(/c/i);
  });

  it("still counts after one odd look, and when the check comes only after the question", () => {
    const p = pressed();
    const odd = p.open(unsure({ turned: [40], sure: [0.9], why: "another" }));
    odd.look();
    odd.is.finds = unsure();
    expect(odd.look()).toBe("C");
    const late = pressed().open();
    late.twenty.look({ boardFound: true, calibration: board().points, frame: FRAME }, 0);
    late.twenty.unchecked(0, "missing");
    expect(late.twenty.current().doubts).toBe(true);
    // Not from under a finger.
    late.is.busy = true;
    expect(late.look(board(), 40)).not.toMatch(/c/i);
    late.is.busy = false;
    expect(late.look(board(), 2)).toBe("cc");
    expect(late.twenty.saidAt()).toBe(20 * HOUR);
  });

  it("keeps nothing of a 20 that was pressed when the check found another one, or couldn't be done", () => {
    for (const before of [phone(), pressed()]) {
      const other = before.open(unsure({ turned: [40], sure: [0.9], why: "another" }));
      other.look(board(), 5);
      other.twenty.answer();
      expect([other.look(), before.store.now]).toEqual(["c", null]);
    }
    // Then what was kept before is gone too.
    const p = pressed();
    const page = p.open();
    page.twenty.look({ boardFound: true, calibration: board().points, frame: FRAME }, 0);
    page.twenty.unchecked(0, "missing");
    page.twenty.answer();
    expect(p.store.now).toBeNull();
    // Nor when the check is about where the board is by now, and the press about where it was.
    page.look(board(0, 30), 40);
    page.twenty.answer(board());
    expect(p.store.now).toBeNull();
  });

  it("keeps nothing that was found before the camera was off: the phone can have been turned since", () => {
    const p = phone();
    const page = p.open();
    page.look(board(), 5);
    page.twenty.cameraStarts();
    page.twenty.look({ boardFound: true, calibration: board().points, frame: FRAME }, 9000);
    page.twenty.unchecked(9000, "missing");
    page.twenty.answer();
    expect(p.store.now).toBeNull();
  });

  it("doesn't say so while the page asks whose board it is, nor once the board is somewhere else", () => {
    const page = pressed().open();
    page.look();
    expect(page.twenty.saidAt()).not.toBeNull();
    page.twenty.look({ boardFound: true, calibration: board().points, frame: FRAME, elsewhere: true }, 400);
    expect([page.twenty.current().whose, page.twenty.saidAt()]).toEqual([true, null]);
    const moved = pressed().open();
    moved.look();
    moved.is.finds = unsure({ agrees: true });
    expect([moved.look(board(0, 40), 10), moved.twenty.saidAt()]).toEqual([expect.stringMatching(/Cc+$/), null]);
  });

  it("keeps nothing when the board had moved between the check and the press", () => {
    const p = phone();
    const page = p.open();
    page.look(board(), 5);
    page.look(board(0, 30));
    page.twenty.answer();
    expect(p.store.now).toBeNull();
  });

  it("forgets it after another number, with another board, and after a move that the check agrees with", () => {
    for (const ends of [
      (t: Twenty) => t.isAnother(),
      (t: Twenty) => t.otherBoard(),
      (t: Twenty) => t.isOurs(board(0, 300)),
    ]) {
      const p = pressed();
      const page = p.open();
      page.look();
      ends(page.twenty);
      expect(p.store.now).toBeNull();
    }
    const p = pressed();
    const page = p.open();
    page.look();
    page.is.finds = unsure({ agrees: true });
    page.look(board(0, 40), 10);
    expect([p.store.now, page.twenty.saidAt()]).toEqual([null, null]);
  });

  it("keeps nothing when the check worked there before, but not for the picture that somebody looked at", () => {
    // It can't be done any more.
    const late = phone();
    const failed = late.open();
    failed.look(board(), 5);
    failed.twenty.unchecked(20_000, "failed");
    failed.twenty.answer();
    expect([failed.look(), late.store.now]).toEqual(["c", null]);
    // The phone was turned in between, and ended in the same place. The next check still has to come.
    const other = phone();
    const turned = other.open();
    turned.look(board(), 5);
    turned.look(board(36));
    turned.look(board());
    turned.twenty.answer();
    expect([turned.look(), other.store.now]).toEqual(["c", null]);
  });

  describe("with the page open in two tabs", () => {
    /** Somebody pressed "20", and both tabs count because of that. */
    const both = () => {
      const p = pressed();
      const [a, b] = [p.open(), p.open()];
      expect([a.look(board(), 2), b.look(board(), 2)]).toEqual(["Cc", "Cc"]);
      return { p, a, b };
    };

    it("takes the answer back in the other one too, at once or when its camera starts", () => {
      for (const takesBack of [(t: Twenty) => t.isAnother(), (t: Twenty) => t.askAgain()])
        for (const hears of [(t: Twenty) => t.hearOfTabs(), (t: Twenty) => t.cameraStarts()]) {
          const { a, b } = both();
          takesBack(b.twenty);
          const told: (number | null)[] = [];
          a.twenty.subscribe(() => void told.push(a.twenty.saidAt()));
          hears(a.twenty);
          expect(told[0]).toBeNull();
          expect(a.look(board(), 30)).toMatch(/^XX/);
          expect(a.look(board(), 30)).not.toMatch(/c/i);
          expect(a.twenty.current().doubts).toBe(true);
        }
      // Also when the "20" was pressed in that tab itself.
      const p = phone();
      const a = p.open();
      a.look(board(), 5);
      a.twenty.answer();
      expect(a.look(board(), 2)).toBe("cc");
      p.open().twenty.isAnother(board());
      a.twenty.hearOfTabs();
      expect(a.look(board(), 30)).not.toMatch(/c/i);
    });

    it("also takes back an answer that this one only heard of, or that waits for a finger to go", () => {
      const p = phone();
      const [a, b] = [p.open(), p.open()];
      b.look(board(), 5);
      b.twenty.answer();
      a.twenty.hearOfTabs();
      expect(a.look(board(), 2)).toBe("Cc");
      b.twenty.askAgain();
      a.twenty.hearOfTabs();
      expect(a.look(board(), 30)).not.toMatch(/c/i);

      const other = pressed();
      const busy = other.open();
      busy.twenty.look({ boardFound: true, calibration: board().points, frame: FRAME }, 0);
      busy.twenty.unchecked(0, "missing");
      busy.is.busy = true;
      busy.look(board(), 40);
      other.open().twenty.isAnother(board());
      busy.twenty.hearOfTabs();
      busy.is.busy = false;
      expect(busy.look(board(), 30)).not.toMatch(/c/i);
    });

    it("goes by the new answer when somebody says it again there", () => {
      const { p, a, b } = both();
      b.twenty.askAgain();
      b.look(board(), 5);
      p.clock.now += HOUR;
      b.twenty.answer();
      a.twenty.hearOfTabs();
      expect([a.look(board(), 2), a.twenty.saidAt()]).toEqual(["Cc", 21 * HOUR]);
    });

    it("changes nothing in a tab that counts because the checks agree, or in a browser that keeps nothing", () => {
      const p = pressed();
      const sure = p.open({ slant: 0, turned: [0, 0, 0], sure: [0.9, 0.9, 0.9], agrees: true });
      sure.look();
      p.open().twenty.isAnother(board());
      sure.twenty.hearOfTabs();
      expect(sure.look(board(), 5)).toBe("ccccc");
      const twenty = new Twenty();
      const { points: calibration, frame } = board();
      const look = (at: number) => twenty.look({ boardFound: true, calibration, frame }, at);
      look(0);
      twenty.answer();
      twenty.hearOfTabs();
      expect(look(200)).toBe("counts");
      twenty.cameraStarts();
      expect(look(400)).toBe("counts");
    });
  });

  describe("when somebody lets it ask again", () => {
    it("asks at once, and no check takes the question away", () => {
      for (const agrees of [false, true]) {
        const p = pressed();
        const page = p.open();
        page.look(board(), 3);
        page.is.finds = unsure({ agrees });
        page.twenty.askAgain();
        expect(page.twenty.current()).toMatchObject({ doubts: true, whose: false });
        expect([page.twenty.saidAt(), p.store.now]).toEqual([null, null]);
        expect(page.notes.at(-1)).toMatchObject({ said: "again" });
        expect(page.look(board(), 100)).not.toMatch(/c/i);
        // Nor a start of the camera, on the same page.
        page.twenty.cameraStarts();
        expect(page.look(board(), 20)).not.toMatch(/c/i);
      }
    });

    it("goes on after an answer, or once the phone was moved and the checks agree", () => {
      const p = pressed();
      const page = p.open();
      page.look();
      page.twenty.askAgain();
      page.look(board(), 5);
      p.clock.now += HOUR;
      page.twenty.answer();
      expect([page.look(), page.twenty.saidAt()]).toEqual(["c", 21 * HOUR]);
      page.twenty.askAgain();
      page.is.finds = unsure({ agrees: true });
      expect(page.look(board(0, 40), 12)).toMatch(/Cc+$/);
    });

    it("does nothing before it has seen a board", () => {
      const page = phone().open();
      page.twenty.askAgain();
      expect([page.twenty.current().doubts, page.notes]).toEqual([false, []]);
    });
  });
});

it("says since when, and how to undo it", () => {
  const at = new Date(2026, 11, 28, 19, 40).getTime();
  const html = renderToStaticMarkup(createElement(SaidTwenty, { at, onAgain: () => undefined }));
  expect(html).toContain(
    "Somebody said at 19:40 which number is the 20. Are all the scores wrong? Then let the phone ask again.",
  );
  expect(html).toContain(">Ask again</button>");
});
