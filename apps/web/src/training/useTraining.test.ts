import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveKey } from "./phone";
import type { TrainingSession } from "./trainingSession";
import { Training } from "./useTraining";

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  saveKey({ id: 1, key: "k1", saving: true });
});
afterEach(() => void vi.unstubAllGlobals());

/** Writes down what is asked of the session, which only comes after \`arrive\`. */
function start() {
  const asked: string[] = [];
  const say = (name: string) => () => void asked.push(name);
  const session = {
    camera: {
      ...{ look: say("look"), event: say("event"), received: say("received") },
      ...{ release: say("release"), discard: say("discard") },
    },
    outbox: {
      ...{ start: say("start"), stop: say("stop"), tryAgain: say("tryAgain"), turnOff: say("turnOff") },
      scoring: (s: { dartsWait: boolean }) => void asked.push(`scoring ${s.dartsWait}`),
    },
  } as unknown as TrainingSession;
  let arrive!: () => void;
  let made = 0;
  const loading = new Promise<void>((resolve) => (arrive = resolve));
  const training = new Training("ROOM22", async () => {
    await loading;
    return { trainingSession: () => (made++, session) };
  });
  return { training, asked, arrive, made: () => made };
}

it("does nothing until its code has come, and then knows that a dart goes first", async () => {
  const t = start();
  const started = t.training.start();
  t.training.scores({ dartsWait: true, playing: true });
  t.training.event({ type: "takeout" });
  expect(t.asked).toEqual([]);
  t.arrive();
  await started;
  expect(t.asked).toEqual(["scoring true", "start"]);
  t.training.event({ type: "takeout" });
  expect(t.asked.at(-1)).toBe("event");
});

it("doesn't start sending when the page was closed in the meantime, and has one session", async () => {
  const t = start();
  const first = t.training.start();
  t.training.stop();
  t.arrive();
  await first;
  expect(t.asked).toEqual([]);
  // React starts, stops and starts everything during development.
  await Promise.all([t.training.start(), t.training.start()]);
  expect(t.made()).toBe(1);
  expect(t.asked.filter((a) => a === "start")).not.toEqual([]);
});

it("stops and keeps nothing when it was turned off, or got another key, in another tab", async () => {
  for (const next of [null, { id: 1, key: "k1", saving: false }, { id: 2, key: "k2", saving: true }]) {
    saveKey({ id: 1, key: "k1", saving: true });
    const t = start();
    t.arrive();
    await t.training.start();
    // Something else about it, such as its number.
    saveKey({ id: 1, key: "k1", saving: true, deletes: 9 });
    t.training.changed();
    expect(t.asked).not.toContain("turnOff");
    saveKey(next);
    t.training.changed();
    expect(t.asked.slice(-2)).toEqual(["discard", "turnOff"]);
    t.training.event({ type: "takeout" });
    t.training.scores({ dartsWait: false, playing: true });
    expect(t.asked.at(-1)).toBe("turnOff");
  }
  // Also while its code is still on its way.
  saveKey({ id: 1, key: "k1", saving: true });
  const early = start();
  const started = early.training.start();
  saveKey(null);
  early.training.changed();
  early.arrive();
  await started;
  expect(early.made()).toBe(0);
});
