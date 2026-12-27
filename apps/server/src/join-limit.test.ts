import { expect, it } from "vitest";
import { JoinLimit } from "./join-limit";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function setup(options: { unknownPerMinute?: number; maxKnown?: number } = {}) {
  const clock = { now: 1_000_000 };
  return { clock, limit: new JoinLimit({ now: () => clock.now, ...options }) };
}

it("refuses every room above the limit until the minute is over, also after more tries", () => {
  const { clock, limit } = setup();
  const guesser = limit.for("1.2.3.4");
  for (let i = 0; i < 120; i++) {
    expect(guesser.allows(`WRONG${i}`)).toBe(true);
    guesser.noSuchRoom();
    clock.now += 100;
  }
  expect([guesser.allows("WRONG"), guesser.allows("RIGHT")]).toEqual([false, false]);
  expect(limit.for("5.6.7.8").allows("RIGHT")).toBe(true);
  clock.now += MINUTE - 120 * 100 - 1;
  expect(guesser.allows("RIGHT")).toBe(false);
  clock.now += 1;
  expect(guesser.allows("RIGHT")).toBe(true);
});

it("lets an address back into the rooms it was in for a day after it left, and into no other", () => {
  const { clock, limit } = setup({ unknownPerMinute: 1 });
  const home = limit.for("1.2.3.4");
  home.wasIn("HOME");
  clock.now += 30 * HOUR;
  // It leaves after a long time.
  home.wasIn("HOME");
  const full = () => {
    home.noSuchRoom();
    return [home.allows("HOME"), home.allows("OTHER"), limit.for("5.6.7.8").allows("HOME")];
  };
  expect(full()).toEqual([true, false, true]);
  clock.now += 24 * HOUR - 1;
  expect(full()).toEqual([true, false, true]);
  clock.now += 1;
  expect(full()).toEqual([false, false, true]);
});

it("remembers a fixed number of rooms, and forgets the ones from longest ago first", () => {
  const { limit } = setup({ unknownPerMinute: 1, maxKnown: 3 });
  const home = limit.for("1.2.3.4");
  for (const room of ["A", "B", "C", "A", "D"]) home.wasIn(room);
  home.noSuchRoom();
  expect(["A", "B", "C", "D"].map((room) => home.allows(room))).toEqual([true, false, true, true]);
});

it("remembers nothing about an address after a day, once it has cleaned up", () => {
  const { clock, limit } = setup();
  const remembered = () => {
    const of = limit as unknown as Record<"known" | "unknown" | "wrongKeys", Map<string, unknown>>;
    return [...of.known.keys(), ...of.unknown.keys(), ...of.wrongKeys.keys()];
  };
  limit.for("1.2.3.4").wasIn("HOME");
  limit.for("1.2.3.4").noSuchRoom();
  limit.for("1.2.3.4").wrongKey();
  clock.now += 12 * HOUR;
  limit.for("5.6.7.8").wasIn("LATER");
  limit.cleanup();
  expect(remembered()).toEqual(["1.2.3.4 HOME", "5.6.7.8 LATER"]);
  clock.now += 12 * HOUR;
  limit.cleanup();
  expect(remembered()).toEqual(["5.6.7.8 LATER"]);
});

it("keeps what still matters when it cleans up", () => {
  const { clock, limit } = setup({ unknownPerMinute: 1 });
  const home = limit.for("1.2.3.4");
  home.wasIn("HOME");
  home.noSuchRoom();
  limit.cleanup();
  expect([home.allows("HOME"), home.allows("OTHER")]).toEqual([true, false]);
  clock.now += 2 * MINUTE;
  limit.cleanup();
  home.noSuchRoom();
  expect([home.allows("HOME"), home.allows("OTHER")]).toEqual([true, false]);
});
