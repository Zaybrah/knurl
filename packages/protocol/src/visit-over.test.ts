import { describe, expect, it } from "vitest";
import { TurnTracker, type FrameResult } from "./detector";

type Tip = FrameResult["darts"][number];
const tip = (boardX: number, boardY: number, segment: string, confidence = 0.8): Tip => ({
  boardX,
  boardY,
  segment,
  confidence,
});
const show = (t: TurnTracker, frames: number, darts: Tip[], others: Tip[] = []) =>
  Array.from({ length: frames }, () => t.update({ boardFound: true, darts, others })).flat();
const darts = (events: ReturnType<TurnTracker["update"]>) =>
  events.flatMap((e) =>
    e.type === "dart"
      ? [`${e.dart.segment}${e.newVisit ? " new visit" : ""}`]
      : e.type === "takeout"
        ? ["takeout"]
        : [],
  );

const [a, b, c] = [tip(-11, -117, "S20"), tip(60, 90, "S15"), tip(-41, -136, "S5")];
const [d, e, f] = [tip(100, 0, "S6"), tip(0, 60, "S3"), tip(-100, 10, "S11")];
/** Something on the board that the model takes for a dart, and that never goes away. */
const logo = tip(20, 130, "S17", 0.45);

describe("TurnTracker when a person ends the visit", () => {
  it("goes on after a false tip had kept the visit from ending", () => {
    const t = new TurnTracker();
    show(t, 5, [logo]);
    show(t, 5, [a, b, logo]);
    expect(darts(show(t, 20, [logo]))).toEqual([]);
    expect(darts(show(t, 20, [d, logo]))).toEqual([]);

    t.visitOver();
    show(t, 50, [logo]);
    expect(darts(show(t, 5, [e, logo]))).toEqual(["S3 new visit"]);
    expect(darts(show(t, 5, [e, f, logo]))).toEqual(["S11"]);
    // Three darts and the false tip, which is stronger than one of them.
    expect(darts(show(t, 5, [e, f, logo, { ...a, confidence: 0.4 }]))).toEqual(["S20"]);
    // From now on it is known, so the visits end by themselves again.
    expect(darts(show(t, 8, [logo]))).toEqual(["takeout"]);
    expect(darts(show(t, 5, [b, logo]))).toEqual(["S15"]);
    expect(darts(show(t, 8, [logo]))).toEqual(["takeout"]);
  });

  it("doesn't count darts again that are still in the board, however they come out", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, c]);
    t.visitOver();
    expect(darts(show(t, 30, [a, b, c]))).toEqual([]);
    expect(darts(show(t, 4, [b, c]))).toEqual([]);
    expect(darts(show(t, 4, [c]))).toEqual([]);
    expect(darts(show(t, 50, []))).toEqual(["takeout"]);
    expect(darts(show(t, 5, [a]))).toEqual(["S20"]);
  });

  it("doesn't count a dart that the camera had missed until then", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b]);
    // Too weak, or landed only just before.
    show(t, 5, [a, b], [{ ...c, confidence: 0.2 }]);
    show(t, 2, [a, b, d], [{ ...c, confidence: 0.2 }]);
    t.visitOver();
    expect(darts(show(t, 10, [a, b, d], [{ ...c, confidence: 0.4 }]))).toEqual([]);
    expect(darts(show(t, 10, [a, { ...c, confidence: 0.4 }]))).toEqual([]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
  });

  it("counts a new dart where one was that has come out", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, logo]);
    t.visitOver();
    // At 10 frames a second.
    show(t, 50, [logo]);
    expect(darts(show(t, 3, [a, logo]))).toEqual(["S20 new visit"]);
  });

  it("goes by the clock on a slow phone, but never by less than 5 frames", () => {
    for (const [ms, frames] of [
      [1000, 5],
      [3000, 5],
      [500, 10],
    ] as const) {
      const back = (after: number) => {
        const t = new TurnTracker();
        let at = 0;
        const look = (times: number, ...d: Tip[]) =>
          Array.from({ length: times }, () => t.update({ boardFound: true, darts: d }, (at += ms))).flat();
        look(5, a, b, logo);
        t.visitOver();
        look(after, logo);
        return darts(look(3, a, logo));
      };
      expect(back(frames - 1)).toEqual([]);
      expect(back(frames)).toEqual(["S20 new visit"]);
    }
  });

  it("doesn't count a dart again that was hidden while the others stayed in view", () => {
    for (const hidden of [5, 12, 40]) {
      const t = new TurnTracker();
      show(t, 5, [a, b, c]);
      t.visitOver();
      show(t, 3, [a, b, c]);
      show(t, hidden, [b, c]);
      expect(darts(show(t, 10, [a, b, c]))).toEqual([]);
    }
  });

  it("doesn't count darts again that come back after the board seemed empty for a moment", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, c]);
    t.visitOver();
    expect(darts(show(t, 12, []))).toEqual(["takeout"]);
    expect(darts(show(t, 10, [a, b, c]))).toEqual([]);
    // Nor when someone stands in front of the board, or the darts are only faintly visible.
    for (let i = 0; i < 40; i++) t.update({ boardFound: false, darts: [] });
    show(t, 15, []);
    for (let i = 0; i < 40; i++) t.update({ boardFound: false, darts: [] });
    expect(darts(show(t, 10, [a, b, c]))).toEqual([]);
    show(
      t,
      40,
      [],
      [a, b, c].map((d) => ({ ...d, confidence: 0.15 })),
    );
    expect(darts(show(t, 10, [a, b, c]))).toEqual([]);
  });

  it("doesn't count the last dart again after a hand in front of it, but says at once that the darts are out", () => {
    for (const [ms, frames] of [
      [100, 29],
      [200, 14],
    ] as const) {
      const t = new TurnTracker();
      let at = 0;
      const look = (times: number, ...d: Tip[]) =>
        Array.from({ length: times }, () => t.update({ boardFound: true, darts: d }, (at += ms))).flat();
      look(5, a, b, c);
      t.visitOver();
      look(3, a, b, c);
      look(3, a);
      // The end of a turn doesn't wait for it.
      expect(darts(look(5))).toEqual(["takeout"]);
      expect(darts([...look(frames - 5), ...look(10, a)])).toEqual([]);
    }
  });

  describe("with a dart close to one that only just came out", () => {
    const asides = (events: ReturnType<TurnTracker["update"]>) =>
      events.flatMap((e) => (e.type === "aside" ? [e.aside] : []));
    /** Next is pressed with these in the board, and then the board is empty for a moment. */
    const ended = (frames: number, ...old: Tip[]) => {
      const t = new TurnTracker();
      show(t, 5, old);
      t.visitOver();
      show(t, 3, old);
      expect(darts(show(t, frames, []))).toEqual(["takeout"]);
      return t;
    };

    it("doesn't count it, and says so once it has been in view for 3 seconds", () => {
      for (const mm of [0, 9, 14, 18])
        for (const frames of [5, 12, 28]) {
          const t = ended(frames, a, b, c);
          const near = { ...a, boardX: a.boardX + mm };
          expect(asides(show(t, 30, [near])), `${mm} mm`).toEqual([]);
          const events = show(t, 20, [near]);
          expect([darts(events), asides(events)], `${mm} mm`).toEqual([[], [true]]);
          expect(asides(show(t, 10, []))).toEqual([false]);
        }
      // Also when the visit had only one, and when it is missed in a look now and then, but not in the last ones.
      expect(asides(show(ended(8, a), 40, [a]))).toEqual([true]);
      const t = ended(8, a, b, c);
      for (const looks of [7, 7, 7, 5]) expect(asides([...show(t, looks, [a]), ...show(t, 1, [])])).toEqual([]);
      expect(asides(show(t, 2, [a]))).toEqual([]);
      expect(asides(show(t, 1, [a]))).toEqual([true]);
    });

    it("says nothing when they are all back: somebody was in front of them", () => {
      expect(asides(show(ended(12, a, b, c), 60, [a, b, c]))).toEqual([]);
      // Not all in the same look.
      const t = ended(12, a, b, c);
      expect(asides([...show(t, 10, [a]), ...show(t, 10, [a, b]), ...show(t, 60, [a, b, c])])).toEqual([]);
    });

    it("isn't misled by two new darts either, once the old ones that stay away are forgotten", () => {
      const beside = (d: Tip) => ({ ...d, boardX: d.boardX + 6 });
      for (const frames of [10, 15, 20, 25])
        for (const between of [10, 16, 22]) {
          const t = ended(frames, a, b, c);
          const first = show(t, between, [beside(a)]);
          const both = show(t, 200, [beside(a), beside(b)]);
          expect([darts([...first, ...both]), asides([...first, ...both])], `${frames}, ${between}`).toEqual([
            [],
            [true],
          ]);
        }
      // Nor when both are missed in a look, just after the third old one is forgotten.
      const t = ended(25, a, b, c);
      const both = [beside(a), beside(b)];
      const events = [...show(t, 10, [beside(a)]), ...show(t, 17, both), ...show(t, 1, []), ...show(t, 200, both)];
      expect([darts(events), asides(events)]).toEqual([[], [true]]);
    });

    it("isn't misled by old ones that were close together: one new dart isn't all of them", () => {
      const beside = { ...a, boardX: a.boardX + 8 };
      expect(asides(show(ended(12, a, beside), 40, [{ ...a, boardX: a.boardX + 4 }]))).toEqual([true]);
    });

    it("says nothing of an old one that shows for a moment between two hands", () => {
      const t = ended(8, a, b, c);
      expect(asides([...show(t, 29, [a]), ...show(t, 60, [])])).toEqual([]);
    });

    it("says nothing of one that was out of sight while others stayed", () => {
      const t = new TurnTracker();
      show(t, 5, [a, b, c]);
      t.visitOver();
      show(t, 12, [b, c]);
      expect(asides(show(t, 60, [a, b, c]))).toEqual([]);
    });

    it("says nothing of what is seen only for a moment, also not when a dart counts there later", () => {
      const t = ended(8, a, b, c);
      expect(asides([...show(t, 2, [a]), ...show(t, 60, [])])).toEqual([]);
      const later = show(t, 60, [a]);
      expect([darts(later), asides(later)]).toEqual([["S20"], []]);
    });

    it("says nothing of a dart that counts, further away", () => {
      const events = show(ended(8, a, b, c), 60, [d]);
      expect([darts(events), asides(events)]).toEqual([["S6"], []]);
    });
  });

  it("counts a new dart in the same place soon after the board was empty, for a quick next player", () => {
    for (const nextFirst of [true, false])
      for (const [ms, frames] of [
        [100, 31],
        [200, 16],
        [1000, 5],
      ] as const) {
        const t = new TurnTracker();
        let at = 0;
        const look = (times: number, ...d: Tip[]) =>
          Array.from({ length: times }, () => t.update({ boardFound: true, darts: d }, (at += ms))).flat();
        look(5, a, b, c);
        if (nextFirst) t.visitOver();
        else look(6);
        if (!nextFirst) t.visitOver();
        look(nextFirst ? frames : Math.max(0, frames - 6));
        expect(darts(look(4, a))).toEqual(["S20"]);
      }
  });

  it("doesn't count a dart again that was pushed aside when the one beside it came out", () => {
    for (const mm of [5, 9, 12, 18]) {
      const t = new TurnTracker();
      show(t, 5, [a, b, c]);
      t.visitOver();
      show(t, 3, [a, b, c]);
      const pushed = { ...a, boardX: a.boardX + mm };
      expect(darts(show(t, 10, [pushed, b]))).toEqual([]);
      show(t, 4, [b]);
      expect(darts(show(t, 10, [pushed]))).toEqual([]);
    }
  });

  it("doesn't count a dart that was hidden at that very moment", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, c]);
    show(t, 30, [b, c]);
    t.visitOver();
    show(t, 5, [b, c]);
    expect(darts(show(t, 10, [a, b, c]))).toEqual([]);
  });

  it("keeps two darts apart when one is pushed towards the other", () => {
    const t = new TurnTracker();
    const beside = { ...a, boardX: a.boardX + 18 };
    show(t, 5, [a, beside, c]);
    t.visitOver();
    show(t, 6, []);
    expect(darts(show(t, 10, [{ ...a, boardX: a.boardX + 10 }, beside]))).toEqual([]);
  });

  it("doesn't count a dart that was hardly visible until then", () => {
    const t = new TurnTracker();
    show(t, 5, [a], [{ ...c, confidence: 0.12 }]);
    t.visitOver();
    show(t, 6, [], [{ ...c, confidence: 0.12 }]);
    expect(darts(show(t, 10, [c]))).toEqual([]);
  });

  it("gives the darts back when that is undone", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b]);
    t.visitOver();
    show(t, 5, [a, b]);
    t.visitBack();
    expect(darts(show(t, 5, [a, b, c]))).toEqual(["S5"]);
    // They are darts again and not old: one that stays keeps the visit open.
    expect(darts(show(t, 10, [a]))).toEqual([]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
    // Nothing to give back any more.
    t.visitBack();
    expect(darts(show(t, 5, [a]))).toEqual(["S20"]);
  });

  it("says of darts that come out whether a person had ended their visit", () => {
    const outs = (t: TurnTracker, ...d: Tip[]) => show(t, 40, d).filter((e) => e.type === "takeout");
    const t = new TurnTracker();
    show(t, 5, [a, logo]);
    t.visitOver();
    show(t, 5, [a, logo]);
    expect(outs(t)).toEqual([{ type: "takeout", over: true }]);
    show(t, 5, [b]);
    expect(outs(t)).toEqual([{ type: "takeout" }]);
    // With a dart of the next visit, also while an old one stays, or after that was undone.
    show(t, 5, [a]);
    t.visitOver();
    show(t, 5, [a, b]);
    expect(outs(t, a)).toEqual([{ type: "takeout" }]);
    t.visitOver();
    show(t, 60, []);
    show(t, 5, [c]);
    t.visitOver();
    t.visitBack();
    expect(outs(t)).toEqual([{ type: "takeout" }]);
  });

  describe("on a board with logos, which never go away", () => {
    /** Measured on a real board: one that is seen well, one that comes and goes, and one too weak to count. */
    const [strong, weak, faint] = [
      tip(167, 95, "MISS", 0.78),
      tip(-170, 77, "MISS", 0.44),
      tip(176, -77, "MISS", 0.22),
    ];
    const beside = (logo: Tip, mm: number) => ({
      ...logo,
      boardX: logo.boardX,
      boardY: logo.boardY + mm,
      confidence: 0.8,
    });
    const board = () => {
      const t = new TurnTracker();
      const look = (frames: number, ...d: Tip[]) => darts(show(t, frames, [...d, strong, weak], [faint]));
      look(12);
      return { t, look };
    };

    it("counts a new dart in the same place as soon as on any other board", () => {
      const { t, look } = board();
      for (let turn = 0; turn < 3; turn++) {
        look(5, a, b, c);
        t.visitOver();
        look(5, a, b, c);
        expect(look(31)).toEqual(["takeout"]);
        expect(look(4, a)).toEqual(["S20"]);
        expect(look(8)).toEqual(["takeout"]);
      }
    });

    it("says nothing of the logos after the darts came out", () => {
      const { t } = board();
      const see = (frames: number, ...d: Tip[]) => show(t, frames, [...d, strong, weak], [faint]);
      see(5, a, b, beside(strong, 8));
      t.visitOver();
      see(5, a, b, beside(strong, 8));
      expect(see(40).filter((e) => e.type === "aside")).toEqual([]);
    });

    it("does that too for a logo that it only gets to know after the visit", () => {
      const t = new TurnTracker();
      show(t, 12, []);
      show(t, 5, [a, b]);
      // Seen only once, and it stays away for long enough to know it, but only after the visit.
      show(t, 1, [a, b, strong]);
      show(t, 1, [a, b]);
      t.visitOver();
      show(t, 6, [a, b]);
      expect(darts(show(t, 31, [strong]))).toEqual(["takeout"]);
      expect(darts(show(t, 4, [a, strong]))).toEqual(["S20"]);
    });

    it("doesn't count a dart beside a logo for the next player, also when it is pushed aside", () => {
      for (const mm of [0, 4, 7, 9])
        for (const aside of [0, 5, 11, 16]) {
          const { t, look } = board();
          look(5, a, b, beside(strong, mm));
          t.visitOver();
          look(3, a, b, beside(strong, mm));
          const counts = (...d: Tip[]) => look(10, ...d).filter((e) => e !== "takeout");
          expect(counts(b, beside(strong, mm + aside)), `${mm} mm, pushed ${aside} mm`).toEqual([]);
          expect(counts(beside(strong, mm + aside)), `${mm} mm, pushed ${aside} mm, alone`).toEqual([]);
        }
    });

    it("nor when that happens after a while", () => {
      // On the logo itself, while the others are still in the board.
      const first = board();
      first.look(5, a, b, beside(strong, 2));
      first.t.visitOver();
      first.look(60, a, b, beside(strong, 2));
      expect(first.look(10, a, b, beside(strong, 13))).toEqual([]);
      // Beside it, as the last one in the board.
      const second = board();
      second.look(5, a, b, beside(strong, 8));
      second.t.visitOver();
      second.look(60, beside(strong, 8));
      expect(second.look(10, beside(strong, 12))).toEqual([]);
    });

    it("isn't slower for the rest of the evening after a dart beside a logo", () => {
      const { t, look } = board();
      look(5, a, b, beside(strong, 8));
      t.visitOver();
      look(5, a, b, beside(strong, 8));
      look(60);
      look(5, a, b, c);
      t.visitOver();
      look(31);
      expect(look(4, a)).toEqual(["S20"]);
    });
  });

  it("changes nothing when the board was already empty", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, c]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
    t.visitOver();
    t.visitOver();
    show(t, 50, []);
    expect(darts(show(t, 3, [a]))).toEqual(["S20"]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
  });

  it("never counts what a detector leaves out, without a person ending a visit", () => {
    const t = new TurnTracker();
    expect(darts(show(t, 10, [a, b, c], [d, { ...e, confidence: 0.2 }]))).toEqual(["S20", "S15", "S5"]);
    expect(darts(show(t, 5, [], [{ ...e, confidence: 0.2 }]))).toEqual(["takeout"]);
  });
});
