/** Somebody throws in the computer's turn. With the real parts of the camera page, as in Camera.tsx. */
import { toSnapshot, type ServerMessage } from "@knurl/protocol";
import { fromFrameDetector, type DetectorEvent, type FrameResult } from "@knurl/protocol/detector";
import {
  computerStep,
  gameState,
  newGame,
  segmentAt,
  takeout,
  throwDart,
  undo,
  type GameLog,
  type Segment,
} from "@knurl/rules";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AsideDart } from "./asideDart";
import { pictureGame } from "./cameraView";
import { isComputersTurn } from "./computersTurn";
import { EmptyFirst } from "./emptyFirst";
import { expectFrom } from "./pending";
import { visitEnds } from "./visitEnds";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const tip = (x: number, y: number) => ({ boardX: x, boardY: y, segment: segmentAt(x, y), confidence: 0.9 });
const [T20, S6, S3, S11] = [tip(0, -103), tip(120, 0), tip(0, 60), tip(-100, 10)];
type Tip = typeof T20;
const sees = (...darts: Tip[]): FrameResult => ({ boardFound: true, darts });

/** A game that has begun, and what the camera of this page does in it. `inBoard`: what is there as the page opens. */
async function setup({ players = ["Ann", "Computer"], startScore = 501, legs = 1, inBoard = [] as Tip[] } = {}) {
  const computer = { player: players.indexOf("Computer"), average: 40 };
  let log: GameLog = newGame({
    ...{ kind: "x01", players, startScore, inMode: "straight", outMode: "straight", legs, computer },
  });
  let seq = 1;
  const ahead = () => ({ game: gameState(log), expect: expectFrom("g", gameState(log)), seq });
  const turn = () => !gameState(log).finished && `g ${gameState(log).turnIndex}`;
  const picture = pictureGame(ahead);
  const aside = new AsideDart();
  const ends = visitEnds();
  const first = new EmptyFirst(
    turn,
    () => undefined,
    () => undefined,
    () => (isComputersTurn(ahead().game) ? 0 : ahead().expect.darts),
  );
  const answers: ((f: FrameResult) => void)[] = [];
  const model = fromFrameDetector({
    ...{ id: "model", label: "Model", maxFps: 5 },
    detector: {
      detect: async () => {
        picture.taken();
        const result = await new Promise<FrameResult>((r) => answers.push(r));
        first.look(result);
        return result;
      },
    },
  });
  ends.follow({ visitOver: (...how) => model.visitOver!(...how), visitBack: () => model.visitBack!() }, first);
  const says = (cause?: object) => {
    const m = { type: "state", seq: ++seq, game: toSnapshot("g", log), ...(cause && { cause }) } as ServerMessage;
    ends.received(m);
    aside.received(m);
  };
  const by = (role: string, type: string, source = "manual") => ({
    ...{ command: { type, source }, by: { clientId: "x", role } },
  });
  const change = (next: GameLog, cause?: object) => {
    log = next;
    says(cause);
  };
  /** The darts that counted. */
  const counted: string[] = [];
  const emit = (e: DetectorEvent) => {
    const counts = first.passes(e);
    const now = e.type === "dart" ? picture.place()! : ahead();
    aside.event(e, counts && !isComputersTurn(now.game) ? now.expect : null);
    if (counts && !isComputersTurn(now.game) && now.expect.turn === ahead().expect.turn) {
      if (e.type === "dart") {
        counted.push(e.dart.segment);
        change(throwDart(log, { segment: e.dart.segment as Segment }), by("camera", "throw", "model"));
      } else if (e.type === "takeout" && now.expect.darts > 0) change(takeout(log), by("camera", "takeout"));
    }
    ends.event(e);
  };
  says();
  const signal = { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined };
  await model.start({ video: {}, emit, signal });
  const look = async (f: FrameResult, meanwhile = () => {}) => {
    await vi.advanceTimersByTimeAsync(200);
    meanwhile();
    answers.shift()!(f);
    await vi.advanceTimersByTimeAsync(0);
  };
  const looks = async (times: number, ...darts: Tip[]) => {
    for (let i = 0; i < times; i++) await look(sees(...darts));
  };
  await looks(12, ...inBoard);
  /** All of the computer's darts, or some, or until its turn is over. */
  const computerThrows = (darts = 3, isOver = true) => {
    for (let i = 0; i < darts; i++) {
      const step = computerStep(gameState(log), "g");
      if (step && step !== "next") change(throwDart(log, step));
    }
    if (isOver) change(takeout(log));
  };
  return {
    looks,
    look,
    counted,
    computerThrows,
    next: () => change(takeout(log), by("remote", "takeout")),
    out: () => change(takeout(log), by("camera", "takeout")),
    undo: () => change(undo(log), by("remote", "undo")),
    tap: (segment: Segment) => change(throwDart(log, { segment }), by("remote", "throw")),
    state: () => gameState(log),
    /** The turn in which the page asks "Dart missing?". */
    asks: () => aside.current()?.turn ?? null,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Ann's darts are counted and out, and the computer is up. */
async function computerIsUp(more: Parameters<typeof setup>[0] = {}): Promise<Setup> {
  const s = await setup(more);
  for (const n of [1, 2, 3]) await s.looks(4, ...[T20, S6, S3].slice(0, n));
  await s.looks(20);
  expect(s.counted.splice(0)).toEqual(["T20", "S6", "S3"]);
  expect(isComputersTurn(s.state())).toBe(true);
  return s;
}

it("asks for a dart that was thrown too early, once the person's turn begins", async () => {
  const s = await computerIsUp();
  s.computerThrows(1, false);
  await s.looks(8, T20);
  expect(s.asks()).toBeNull();
  s.computerThrows(2);
  await s.looks(2, T20);
  expect(s.asks()).toBe(2);
  expect(s.counted).toEqual([]);
  // The others count as always, and the first is still missing.
  await s.looks(4, T20, S6);
  expect(s.counted).toEqual(["S6"]);
  expect(s.asks()).toBe(2);
  s.tap("T20");
  expect(s.asks()).toBeNull();
  await s.looks(4, T20, S6, S3);
  await s.looks(20);
  expect(s.counted).toEqual(["S6", "S3"]);
  expect(s.state().turnIndex).toBe(3);
});

it("asks for it also when the camera had seen it once or twice as the computer's turn ended", async () => {
  for (const before of [1, 2]) {
    const s = await computerIsUp();
    s.computerThrows(3, false);
    await s.looks(before, T20);
    s.computerThrows(0);
    await s.looks(4, T20);
    expect(s.asks(), String(before)).toBe(2);
    expect(s.counted).toEqual([]);
  }
});

it("asks for it also when it is only in the picture that the camera was looking at then", async () => {
  const s = await computerIsUp();
  s.computerThrows(3, false);
  await s.look(sees(T20), () => s.computerThrows(0));
  await s.looks(4, T20);
  expect(s.asks()).toBe(2);
  expect(s.counted).toEqual([]);
  // Both ways at once.
  const two = await computerIsUp();
  two.computerThrows(3, false);
  await two.looks(4, S6);
  await two.look(sees(S6, T20), () => two.computerThrows(0));
  await two.looks(4, S6, T20);
  expect(two.asks()).toBe(2);
  expect(two.counted).toEqual([]);
});

it("counts a dart that lands when the person's turn has begun", async () => {
  const s = await computerIsUp();
  s.computerThrows();
  await s.looks(1);
  await s.looks(3, T20);
  expect(s.counted).toEqual(["T20"]);
  expect(s.asks()).toBeNull();
});

it("doesn't ask when that dart is out again, before the turn or in it", async () => {
  const s = await computerIsUp();
  await s.looks(4, T20);
  await s.looks(20);
  s.computerThrows();
  await s.looks(5);
  expect(s.asks()).toBeNull();
  expect(s.state().turnIndex).toBe(2);

  const later = await computerIsUp();
  await later.looks(4, T20);
  later.computerThrows();
  await later.looks(3, T20);
  expect(later.asks()).toBe(2);
  await later.looks(20);
  expect(later.asks()).toBeNull();
  // And that didn't end the turn.
  expect(later.state().turnIndex).toBe(2);
  await later.looks(4, T20);
  expect(later.counted).toEqual(["T20"]);
});

it("doesn't ask for darts that are still there from the person's own last turn", async () => {
  const s = await setup();
  await s.looks(4, T20);
  s.next();
  await s.looks(8, T20);
  s.computerThrows();
  await s.looks(8, T20);
  expect(s.asks()).toBeNull();
  // But it does for a new one beside them.
  s.next();
  await s.looks(1, T20);
  await s.looks(4, T20, S6);
  s.computerThrows();
  await s.looks(4, T20, S6);
  expect(s.asks()).toBe(4);
  expect(s.counted).toEqual(["T20"]);
});

it("doesn't ask for darts of the last turn that it sees late, when somebody was in front of the board", async () => {
  const s = await setup();
  s.next();
  for (let i = 0; i < 20; i++) await s.look({ boardFound: false, darts: [] });
  s.computerThrows();
  await s.looks(8, T20);
  expect(s.asks()).toBeNull();
  expect(s.counted).toEqual([]);
  await s.looks(4, T20, S6);
  expect(s.counted).toEqual(["S6"]);
});

it("doesn't ask when the darts can be of the turn before: another camera ended that one", async () => {
  const s = await setup();
  await s.looks(4, T20);
  s.out();
  s.computerThrows();
  await s.looks(8, T20);
  expect(s.asks()).toBeNull();
});

it("doesn't ask for what was in the board before the camera started", async () => {
  const s = await setup({ players: ["Computer", "Ann"], inBoard: [T20] });
  s.computerThrows();
  await s.looks(8, T20);
  expect(s.asks()).toBeNull();
  // The computer's darts don't make it leave a turn to people: hers count from now on.
  await s.looks(4, T20, S6);
  expect(s.counted).toEqual(["S6"]);
});

it("asks once a person is up, when the computer starts the leg after one that it won", async () => {
  // The other player starts the second leg.
  const s = await setup({ startScore: 101, legs: 2 });
  s.next();
  while (s.state().legWinner === null) {
    s.computerThrows(1, false);
    if (s.state().turnClosed && s.state().legWinner === null) {
      s.computerThrows(0);
      s.next();
    }
  }
  expect(isComputersTurn(s.state())).toBe(true);
  const { turnIndex } = s.state();
  // Somebody throws, and only then presses Next leg.
  await s.looks(1);
  await s.looks(4, S11);
  s.next();
  expect(s.state().turnIndex).toBe(turnIndex + 1);
  expect(isComputersTurn(s.state())).toBe(true);
  await s.looks(4, S11);
  expect(s.asks()).toBeNull();
  s.computerThrows(3, false);
  s.computerThrows(0);
  await s.looks(4, S11);
  expect(s.asks()).toBe(turnIndex + 2);
  expect(s.counted).toEqual([]);
});

it("doesn't ask after an undo of the computer's turn: the dart can be of the turn that is back", async () => {
  const s = await computerIsUp();
  await s.looks(4, T20);
  s.computerThrows();
  await s.looks(2, T20);
  expect(s.asks()).toBe(2);
  s.undo();
  expect(s.state().turnIndex).toBe(0);
  expect(s.asks()).toBeNull();
});
