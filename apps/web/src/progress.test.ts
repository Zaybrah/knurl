import { describe, expect, it } from "vitest";
import { barGeometry, doublesExtremes, progressSeries, type HistoryEntry } from "./progress";

const day = (d: number, h = 12) => new Date(2026, 11, d, h).getTime();

describe("progressSeries", () => {
  it("charts each kind of game with two results or more, oldest first, per game within one day", () => {
    const history: HistoryEntry[] = [
      { at: day(20, 21), kind: "x01", value: 60, darts: 30 },
      { at: day(20, 20), kind: "x01", value: 40, darts: 60 },
      { at: day(20, 19), kind: "cricket", value: 2, darts: 30 },
    ];
    const [x01, ...rest] = progressSeries(history);
    expect(rest).toEqual([]);
    expect(x01).toMatchObject({
      kind: "x01",
      by: "game",
      points: [
        { label: "1", value: 40 },
        { label: "2", value: 60 },
      ],
    });
    expect(x01!.format(52.25)).toBe("52.3");
  });

  it("goes by day across days, weighing each game by its darts; Bob's 27 takes the mean", () => {
    const history: HistoryEntry[] = [
      { at: day(20, 21), kind: "x01", value: 60, darts: 30 },
      { at: day(20, 20), kind: "x01", value: 40, darts: 60 },
      { at: day(18), kind: "x01", value: 50, darts: 45 },
      { at: day(20), kind: "bobs27", value: 100, darts: 63 },
      { at: day(20), kind: "bobs27", value: 50, darts: 63 },
      { at: day(19), kind: "bobs27", value: -3, darts: 15 },
    ];
    const [x01, bobs] = progressSeries(history);
    expect(x01!.by).toBe("day");
    // 18 Dec: 50; 20 Dec: (60 × 30 + 40 × 60) / 90.
    expect(x01!.points.map((p) => p.value)).toEqual([50, (60 * 30 + 40 * 60) / 90]);
    expect(bobs!.points.map((p) => p.value)).toEqual([-3, 75]);
    expect(bobs!.format(75)).toBe("75");
  });

  it("has a chart of its own for each of the newer practice games, with what it needs to be understood", () => {
    const of = (kind: HistoryEntry["kind"], ...more: Partial<HistoryEntry>[]): HistoryEntry[] =>
      more.map((m, i) => ({ at: day(20, 20 - i), kind, value: 50, darts: 30, ...m }));
    const history = [
      ...of("checkout", {}, {}),
      ...of("checkout-turns", {}, {}),
      ...of("121", { highest: 122 }, { highest: 124 }, {}),
      ...of("doubles", {}, { weakest: true }),
    ];
    expect(progressSeries(history).map((s) => [s.title, s.note])).toEqual([
      ["Checkouts", undefined],
      ["Checkouts, three turns", undefined],
      ["121, finishes made", "Highest finish: 124"],
      ["Weakest doubles hit rate", expect.stringContaining("mostly your weaker doubles")],
    ]);
    const scoring = [...of("high-score", {}, {}), ...of("halve-it", {}, {})];
    expect(progressSeries(scoring).map((s) => [s.title, s.format(212.4), s.note])).toEqual([
      ["High score", "212", undefined],
      ["Halve it", "212", undefined],
    ]);
    const shanghai = of("shanghai", { shanghai: true }, {}, { shanghai: true });
    expect(progressSeries(shanghai)[0]).toMatchObject({ title: "Shanghai hit rate", note: "Shanghai: 2 times" });
    expect(progressSeries(shanghai.slice(1))[0]!.note).toBe("Shanghai: 1 time");
    expect(progressSeries(of("shanghai", {}, {}))[0]!.note).toBeUndefined();
    // At random, and nothing finished: then there is nothing to say.
    expect(progressSeries([...of("121", {}, {}), ...of("doubles", {}, {})]).map((s) => s.note)).toEqual([
      undefined,
      undefined,
    ]);
    // Only of the games in the chart.
    const old = [
      ...of("doubles", ...Array.from({ length: 10 }, () => ({}))),
      ...of("doubles", { weakest: true, at: 1 }),
    ];
    expect(progressSeries(old.map((h) => ({ ...h, at: h.at === 1 ? day(20, 1) : h.at })))[0]!.note).toBeUndefined();
  });

  it("takes the mean of a day for 121 and the darts for weakest doubles", () => {
    const days = (kind: HistoryEntry["kind"]): HistoryEntry[] => [
      { at: day(20), kind, value: 100, darts: 10 },
      { at: day(20), kind, value: 0, darts: 30 },
      { at: day(19), kind, value: 50, darts: 30 },
    ];
    expect(progressSeries(days("121"))[0]!.points.at(-1)!.value).toBe(50);
    expect(progressSeries(days("checkout-turns"))[0]!.points.at(-1)!.value).toBe(50);
    expect(progressSeries(days("doubles"))[0]!.points.at(-1)!.value).toBe(25);
    expect(progressSeries(days("high-score"))[0]!.points.at(-1)!.value).toBe(50);
    expect(progressSeries(days("halve-it"))[0]!.points.at(-1)!.value).toBe(50);
    expect(progressSeries(days("shanghai"))[0]!.points.at(-1)!.value).toBe(25);
  });

  it("keeps the ten most recent", () => {
    const history = Array.from({ length: 14 }, (_, i): HistoryEntry => ({
      at: day(1 + i),
      kind: "clock",
      value: i,
      darts: 21,
    }));
    const [clock] = progressSeries(history.reverse());
    expect(clock!.points).toHaveLength(10);
    expect(clock!.points.at(-1)!.value).toBe(13);
    expect(clock!.format(64.4)).toBe("64%");
  });
});

describe("doublesExtremes", () => {
  it("names the best and weakest double with five darts or more", () => {
    expect(
      doublesExtremes({
        D20: { attempts: 10, hits: 4 },
        D16: { attempts: 8, hits: 1 },
        D1: { attempts: 2, hits: 2 }, // too few darts to count
      }),
    ).toEqual({ best: "D20", weakest: "D16" });
    expect(doublesExtremes({ D20: { attempts: 10, hits: 4 } })).toBeNull();
    expect(doublesExtremes({ D20: { attempts: 5, hits: 1 }, D10: { attempts: 5, hits: 1 } })).toBeNull();
  });
});

describe("barGeometry", () => {
  it("draws from zero: negative scores go down, and the bigger one is the longer bar", () => {
    const g = barGeometry([-3, -11]);
    expect(g.zero).toBe(0);
    expect(g.bars.map((b) => [b.top, Math.round(b.height)])).toEqual([
      [0, 27],
      [0, 100],
    ]);
    const mixed = barGeometry([30, -10]);
    expect(mixed.zero).toBe(75);
    expect(mixed.bars).toEqual([
      { top: 0, height: 75 },
      { top: 75, height: 25 },
    ]);
  });

  it("keeps a chart of zeros, on a zero line at the bottom: all misses is a result", () => {
    const zeros: HistoryEntry[] = [
      { at: day(20, 21), kind: "cricket", value: 0, darts: 30 },
      { at: day(20, 20), kind: "cricket", value: 0, darts: 30 },
    ];
    const [cricket] = progressSeries(zeros);
    expect(cricket!.points.map((p) => p.value)).toEqual([0, 0]);
    expect(cricket!.format(0)).toBe("0.00");
    expect(barGeometry([0, 0])).toEqual({
      zero: 100,
      bars: [
        { top: 100, height: 0 },
        { top: 100, height: 0 },
      ],
    });
    expect(barGeometry([0, 50]).zero).toBe(100);
  });
});
