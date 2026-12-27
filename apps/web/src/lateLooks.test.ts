/** What the page sends when the game goes on while the model looks at a picture. With the real parts of the page. */
import type { GameCommand, GameSnapshot, ServerMessage } from "@knurl/protocol";
import { fromFrameDetector, type DetectorEvent, type FrameResult } from "@knurl/protocol/detector";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cameraViews, pictureGame } from "./cameraView";
import { countedAfter, NOTHING_COUNTED, placeOf, type Counted } from "./counting";
import { visitEnds } from "./visitEnds";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const A = { boardX: 0, boardY: -103, segment: "T20", confidence: 0.9 };
const B = { boardX: 60, boardY: 20, segment: "S6", confidence: 0.9 };
const sees = (...darts: (typeof A)[]): FrameResult => ({ boardFound: true, darts });

/** A game as the page has it, and what the camera sends for it. As in Camera.tsx. */
async function setup() {
  let now = { id: "g1", turn: 4, darts: 0, seq: 10 };
  const ahead = () => ({
    game: { finished: false },
    expect: { game: now.id, turn: now.turn, darts: now.darts },
    seq: now.seq,
  });
  const picture = pictureGame(ahead);
  const answers: ((f: FrameResult) => void)[] = [];
  const model = fromFrameDetector({
    ...{ id: "model", label: "Model", maxFps: 10 },
    detector: {
      detect: () => {
        picture.taken();
        return new Promise<FrameResult>((r) => answers.push(r));
      },
    },
  });
  const views = cameraViews(() => "cam");
  const ends = visitEnds();
  ends.follow({
    visitOver: () => model.visitOver!(),
    visitBack: () => model.visitBack!(),
    newGame: () => model.visitOver!(),
  });
  const sent: { what: string; game: string; turn: number; darts: number; seq: number | undefined; visit: number }[] =
    [];
  let counted: Counted = NOTHING_COUNTED;
  const emit = (e: DetectorEvent) => {
    const place = picture.place();
    const view = views.of(e, place && { game: place.expect.game, seq: place.seq });
    counted = countedAfter(counted, e, placeOf(place));
    ends.event(e);
    if (e.type !== "dart" && e.type !== "takeout") return;
    const what = e.type === "dart" ? e.dart.segment : "out";
    sent.push({ what, ...place!.expect, seq: view.seq, visit: view.visit });
    if (e.type === "dart") now = { ...now, darts: now.darts + 1 };
  };
  const signal = { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined };
  await model.start({ video: {}, emit, signal });
  const state = () =>
    ({
      id: now.id,
      config: { kind: "x01" },
      summary: { turnIndex: now.turn, currentPlayer: 0 },
    }) as unknown as GameSnapshot;
  /** Someone on another device does this. */
  const does = (command: string, next: Partial<typeof now>, role = "remote") => {
    now = { ...now, seq: now.seq + 1, ...next };
    ends.received({
      ...{ type: "state", seq: now.seq, game: state() },
      cause: { command: { type: command } as GameCommand, by: { clientId: "x", role } },
    } as unknown as ServerMessage);
  };
  ends.received({ type: "state", seq: 10, game: state() } as unknown as ServerMessage);
  const look = async (f: FrameResult, meanwhile = () => {}) => {
    await vi.advanceTimersByTimeAsync(100);
    meanwhile();
    answers.shift()!(f);
    await vi.advanceTimersByTimeAsync(0);
  };
  for (let i = 0; i < 3; i++) await look(sees());
  return {
    does,
    look,
    ends,
    sent,
    now: () => now,
    counted: () => counted,
    darts: () => sent.filter((s) => s.what !== "out"),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** All that ends the turn, or the game, while the model looks. */
const ENDS: Record<string, (s: Setup) => void> = {
  "a Next": (s) => s.does("takeout", { turn: 5, darts: 0 }),
  "Darts out on this phone": (s) => {
    s.ends.clear(4);
    s.does("takeout", { turn: 5, darts: 0 }, "camera");
  },
  "an entered total": (s) => s.does("visit", { turn: 5, darts: 0 }),
  "the next leg": (s) => s.does("takeout", { turn: 5, darts: 0 }, "scoreboard"),
  "a rematch": (s) => s.does("game.start", { id: "g2", turn: 0, darts: 0 }),
};

for (const [what, end] of Object.entries(ENDS))
  for (const seen of [0, 1, 2])
    it(`never gives a dart to the next player when ${what} comes during a look, and it was seen ${seen} times before`, async () => {
      const s = await setup();
      for (let i = 0; i < seen; i++) await s.look(sees(A));
      await s.look(sees(A), () => end(s));
      for (let i = 0; i < 8; i++) await s.look(sees(A));
      const next = s.now();
      expect(s.darts().filter((d) => d.game === next.id && d.turn === next.turn)).toEqual([]);
      // The next player's own dart does count, for that turn.
      for (let i = 0; i < 3; i++) await s.look(sees(A, B));
      expect(s.darts().at(-1)).toMatchObject({ what: "S6", game: next.id, turn: next.turn });
    });

for (const [what, end] of Object.entries(ENDS))
  it(`never gives a dart to the next player that landed just before ${what}, and is only in the next picture`, async () => {
    const s = await setup();
    await s.look(sees(), () => end(s));
    for (let i = 0; i < 8; i++) await s.look(sees(A));
    expect(s.darts()).toEqual([]);
    for (let i = 0; i < 3; i++) await s.look(sees(A, B));
    expect(s.darts()).toEqual([expect.objectContaining({ what: "S6", game: s.now().id, turn: s.now().turn })]);
  });

it("counts the next player's dart from the second picture on", async () => {
  const s = await setup();
  await s.look(sees(), () => s.does("takeout", { turn: 5, darts: 0 }));
  await s.look(sees());
  for (let i = 0; i < 3; i++) await s.look(sees(A));
  expect(s.darts()).toEqual([expect.objectContaining({ what: "T20", turn: 5 })]);
});

it("counts a dart in the turn that is back when the Next is undone before the next picture", async () => {
  const s = await setup();
  await s.look(sees(), () => {
    s.does("takeout", { turn: 5, darts: 0 });
    s.does("undo", { turn: 4 });
  });
  for (let i = 0; i < 3; i++) await s.look(sees(A));
  expect(s.darts()).toEqual([expect.objectContaining({ what: "T20", turn: 4 })]);
});

it("changes nothing when the camera saw the darts come out, and nobody pressed anything", async () => {
  const s = await setup();
  for (let i = 0; i < 3; i++) await s.look(sees(A));
  for (let i = 0; i < 5; i++) await s.look(sees());
  s.does("takeout", { turn: 5, darts: 0 }, "camera");
  for (let i = 0; i < 3; i++) await s.look(sees(B));
  expect(s.sent.map((d) => d.what)).toEqual(["T20", "out", "S6"]);
});

it("says on the page that a dart of the turn before didn't count, when another camera ended that turn", async () => {
  const s = await setup();
  await s.look(sees(A));
  await s.look(sees(A));
  await s.look(sees(A), () => s.does("takeout", { turn: 5, darts: 0 }, "camera"));
  // Sent for the turn of the picture: the server refuses it, or adds what another camera saw as well.
  expect(s.darts()).toEqual([{ what: "T20", game: "g1", turn: 4, darts: 0, seq: 10, visit: 0 }]);
  // The page asks to take it out, as for every dart of another turn (see counting.ts).
  expect(s.counted().darts).toEqual([{ game: "g1", turn: 4 }]);
});

it("counts the dart in its own turn when someone corrects another one during the look", async () => {
  const s = await setup();
  for (let i = 0; i < 3; i++) await s.look(sees(A));
  await s.look(sees(A, B));
  await s.look(sees(A, B));
  await s.look(sees(A, B), () => s.does("correct", {}));
  // With the darts that are there now, and the last state from before the picture: so the server knows that it crossed.
  expect(s.darts().at(-1)).toEqual({ what: "S6", game: "g1", turn: 4, darts: 1, seq: 10, visit: 0 });
});

it("counts the dart in its own turn when a dart is taken back during the look", async () => {
  const s = await setup();
  for (let i = 0; i < 3; i++) await s.look(sees(A));
  await s.look(sees(A, B));
  await s.look(sees(A, B));
  await s.look(sees(A, B), () => s.does("undo", { darts: 0 }));
  expect(s.darts().at(-1)).toEqual({ what: "S6", game: "g1", turn: 4, darts: 0, seq: 10, visit: 0 });
});

it("counts the dart in the turn that is back when a Next is undone during a look", async () => {
  const s = await setup();
  await s.look(sees(A));
  await s.look(sees(A), () => s.does("takeout", { turn: 5, darts: 0 }));
  await s.look(sees(A), () => s.does("undo", { turn: 4 }));
  for (let i = 0; i < 3; i++) await s.look(sees(A));
  expect(s.darts()).toEqual([{ what: "T20", game: "g1", turn: 4, darts: 0, seq: 12, visit: 0 }]);
});

it("gives two darts of one picture their own numbers", async () => {
  const s = await setup();
  for (let i = 0; i < 3; i++) await s.look(sees(A, B));
  expect(s.darts().map((d) => d.darts)).toEqual([0, 1]);
});
