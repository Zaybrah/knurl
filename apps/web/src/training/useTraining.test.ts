import { expect, it } from "vitest";
import type { TrainingSession } from "./trainingSession";
import { Training } from "./useTraining";

/** Writes down what is asked of the session, which only comes after \`arrive\`. */
function start() {
  const asked: string[] = [];
  const say = (name: string) => () => void asked.push(name);
  const session = {
    camera: { look: say("look"), event: say("event"), received: say("received"), release: say("release") },
    outbox: {
      ...{ start: say("start"), stop: say("stop"), tryAgain: say("tryAgain") },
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
