import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOOK_EVERY_MS, lookUntil, MatchError } from "./matchApi";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the page behind the link", () => {
  /** What the server says, one after the other. */
  const start = (...answers: (string | MatchError)[]) => {
    const said: string[] = [];
    let asked = 0;
    const stop = lookUntil(
      () => {
        const answer = answers[asked++]!;
        return typeof answer === "string" ? Promise.resolve(answer) : Promise.reject(answer);
      },
      (t) => said.push(t),
      (e) => said.push((e as MatchError).why),
    );
    return { said, stop, asked: () => asked };
  };

  it("asks again until the server can be reached, and then no more", async () => {
    const g = start(new MatchError("offline"), new MatchError("busy"), "the match");
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS - 1);
    expect([g.said, g.asked()]).toEqual([["offline"], 1]);
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS + 1);
    expect(g.said).toEqual(["offline", "busy", "the match"]);
    await vi.advanceTimersByTimeAsync(10 * LOOK_EVERY_MS);
    expect(g.asked()).toBe(3);
  });

  it("doesn't ask again about a link that doesn't work any more", async () => {
    const g = start(new MatchError("gone"), "the match");
    await vi.advanceTimersByTimeAsync(10 * LOOK_EVERY_MS);
    expect([g.said, g.asked()]).toEqual([["gone"], 1]);
  });

  it("stops when the page is left, also while an answer is on its way", async () => {
    const early = start("the match");
    early.stop();
    const waiting = start(new MatchError("offline"), "the match");
    await vi.advanceTimersByTimeAsync(1);
    waiting.stop();
    await vi.advanceTimersByTimeAsync(10 * LOOK_EVERY_MS);
    expect([early.said, waiting.said, waiting.asked()]).toEqual([[], ["offline"], 1]);
  });
});
