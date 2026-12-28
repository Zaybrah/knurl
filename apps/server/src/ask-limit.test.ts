import { describe, expect, it } from "vitest";
import { AskLimit, REST_MS } from "./ask-limit";

function setup() {
  const clock = { now: 1_000_000 };
  const limit = new AskLimit(() => clock.now);
  const asks = (address = "a", { room = "MATCH", since = clock.now, isAnother = false } = {}) =>
    limit.allows(room, address, { since, isAnother });
  /** How long that address still has to wait. */
  const wait = (address = "a") => Math.max(0, limit.denied("MATCH", address)!.until - clock.now);
  return { clock, limit, asks, wait };
}

describe("after a no", () => {
  it("an address waits a minute, also with a new connection, and after three it can't ask any more in this match", () => {
    const { clock, limit, asks, wait } = setup();
    expect([asks(), limit.denied("MATCH", "a")]).toEqual([true, undefined]);
    for (const times of [1, 2]) {
      limit.saidNo("MATCH", "a", 2);
      expect(limit.denied("MATCH", "a")).toEqual({ by: 2, times, until: clock.now + REST_MS });
      clock.now += REST_MS - 1;
      expect([asks(), wait()]).toEqual([false, 1]);
      clock.now += 1;
      expect([asks(), wait()]).toEqual([true, 0]);
    }
    limit.saidNo("MATCH", "a", 1);
    clock.now += 24 * 60 * REST_MS;
    expect([asks(), wait(), limit.denied("MATCH", "a")]).toMatchObject([false, 0, { by: 1, times: 3 }]);
    // Not even beside another one, or when it was there all the time.
    expect([asks("a", { isAnother: true }), asks("a", { since: 0 })]).toEqual([false, false]);
  });

  it("nothing changes for another address, or in another match", () => {
    const { limit, asks } = setup();
    for (let i = 0; i < 3; i++) limit.saidNo("MATCH", "a", 2);
    expect([asks("b"), asks("a", { room: "OTHER" })]).toEqual([true, true]);
    expect([limit.denied("MATCH", "b"), limit.denied("OTHER", "a")]).toEqual([undefined, undefined]);
  });

  it("somebody else at that address can ask at once: who was there already, or beside the one that got the no", () => {
    const { clock, limit, asks } = setup();
    const since = clock.now;
    clock.now += 1000;
    limit.saidNo("MATCH", "a", 2);
    expect(asks("a", { since })).toBe(true);
    clock.now += 1000;
    expect([asks("a"), asks("a", { isAnother: true })]).toEqual([false, true]);
  });

  it("taking out a device that the other home let in is one too, also when it isn't there", () => {
    const { limit, asks } = setup();
    limit.letIn("guest", "a");
    limit.tookOut("MATCH", "guest", 2);
    expect(limit.denied("MATCH", "a")).toEqual({ by: 2, times: 1, until: 1_000_000 + REST_MS, out: true });
    // Only once, and nothing for one that it doesn't know, as after a restart.
    limit.tookOut("MATCH", "guest", 2);
    limit.tookOut("MATCH", "strange", 2);
    expect([limit.denied("MATCH", "a")!.times, asks()]).toEqual([1, false]);
  });
});

it("nobody can ask all the time, not from one address and not from many", () => {
  const { clock, asks } = setup();
  const many = (address: string, times: number) => Array.from({ length: times }, () => asks(address)).filter(Boolean);
  expect(many("a", 20)).toHaveLength(10);
  // The first 3 of each are free, and of the others 30 fit in a match.
  const said = ["b", "c", "d", "e", "f"].map((address) => many(address, 20).length);
  expect(said).toEqual([10, 10, 10, 5, 3]);
  // So those who ask all the time can't keep somebody else from it.
  expect(many("somebody else", 20)).toHaveLength(3);
  expect(asks("b", { room: "OTHER" })).toBe(true);
  clock.now += 60_000;
  expect(many("f", 20)).toHaveLength(10);
});
it("remembers no more than it can hold, and forgets the oldest first", () => {
  const { limit } = setup();
  for (let i = 0; i <= 10_000; i++) limit.saidNo("MATCH", `address ${i}`, 2);
  expect(limit.denied("MATCH", "address 0")).toBeUndefined();
  expect(limit.denied("MATCH", "address 1")).toBeDefined();
});
