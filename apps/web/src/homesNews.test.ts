/** Ann throws at board 1 and Bob at board 2. The news is for Bob's home, unless a test says otherwise. */
import { toSnapshot, type ServerMessage } from "@knurl/protocol";
import { correctDart, newGame, takeout, throwDart, undo, type GameLog, type Segment } from "@knurl/rules";
import { expect, it } from "vitest";
import { HomesNews, newsFrom } from "./homesNews";

type State = Extract<ServerMessage, { type: "state" }>;
function play(script: string, more: object = {}): GameLog {
  let log = newGame({
    ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double", legs: 2 },
    ...{ boards: [1, 2], ...more },
  });
  for (const s of script.split(" ").filter(Boolean))
    log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
  return log;
}
const says = (
  before: GameLog,
  after: GameLog,
  command: object,
  { by = 1, board = 2, id = "g", held }: { by?: number; board?: number | null; id?: string; held?: State["held"] } = {},
) => {
  const cause = { command, by: { clientId: "a", role: "remote", board: by } };
  return newsFrom(
    toSnapshot("g", before),
    { type: "state", seq: 2, game: toSnapshot(id, after), cause, ...(held && { held }) } as unknown as State,
    board ?? undefined,
  );
};
const fix = (log: GameLog, turn: number, index: number, segment: Segment) => {
  const command = { type: "correct", turn, index, dart: { segment } } as const;
  return [log, correctDart(log, turn, index, { segment }), command] as const;
};

it("says which dart of a turn that is over is another one now", () => {
  expect(says(...fix(play("S20 S5 |"), 0, 0, "T20"))).toBe("Ann's dart 1 is T20 now. It was S20.");
  // Also when they threw since.
  expect(says(...fix(play("S20 S5 | S1"), 0, 1, "S1"))).toBe("Ann's dart 2 is S1 now. It was S5.");
});

it("says that a win takes the darts after it away", () => {
  expect(says(...fix(play("S20 S1 | S5", { startScore: 41 }), 0, 1, "S1"))).toBeNull();
  const won = says(...fix(play("S1 S20 | S5", { startScore: 41 }), 0, 1, "D20"));
  expect(won).toBe("Ann's dart 2 is D20 now. That's a win, and your darts after it are gone.");
});

it("names who wins when that is somebody else, as in Cricket", () => {
  const cricket = { kind: "cricket", mode: "standard" };
  const log = play("T20 T20 S1 | T20 T19 T18 | S1 S1 S1 | T17 T16 T15 | S1 S1 S1 | DB SB S1 | S1", cricket);
  expect(says(...fix(log, 0, 1, "S5"))).toBe(
    "Ann's dart 2 is S5 now. Bob wins with that, and the darts after it are gone.",
  );
});

it("says that their turn goes on, and that a dart waits here", () => {
  const full = play("S20 S5 S1 |");
  const command = { type: "undo" };
  expect(says(full, undo(full), command)).toBe("Ann's turn goes on.");
  expect(says(full, undo(full), command, { held: { turn: 1, darts: 1 } })).toBe(
    "Ann's turn goes on. Your dart counts when you're up.",
  );
});

it("says nothing about the turn that is on, what happens here, another game, or a room for one home", () => {
  const log = play("S20");
  expect(says(...fix(log, 0, 0, "T20"))).toBeNull();
  expect(says(log, throwDart(log, { segment: "S1" }), { type: "throw" })).toBeNull();
  expect(says(log, takeout(log), { type: "takeout" })).toBeNull();
  const over = fix(play("S20 S5 |"), 0, 0, "T20");
  expect(says(...over, { by: 2 })).toBeNull();
  expect(says(...over, { board: null })).toBeNull();
  expect(says(...over, { id: "other" })).toBeNull();
  expect(says(...fix(play("S20 S5 |", { boards: undefined }), 0, 0, "T20"))).toBeNull();
  expect(newsFrom(null, { type: "state", seq: 1, game: toSnapshot("g", log) }, 2)).toBeNull();
});

it("says what the whole visit is now when they change more darts of it, and only of that visit", () => {
  const all = new HomesNews();
  const by = { clientId: "a", role: "remote", board: 1 };
  let log = play("S20 S5 S1 | S1");
  const hears = (at: number, next: GameLog, command?: object) => {
    log = next;
    const m = { type: "state", seq: at, game: toSnapshot("g", log), ...(command && { cause: { command, by } }) };
    return all.heard(m as unknown as State, 2, at);
  };
  const changes = (at: number, index: number, segment: Segment, turn = 0) => {
    const [, next, command] = fix(log, turn, index, segment);
    return hears(at, next, command);
  };
  expect(hears(0, log)).toBeNull();
  expect(changes(1000, 0, "T20")).toBe("Ann's dart 1 is T20 now. It was S20.");
  expect(changes(5000, 1, "T20")).toBe("Ann's last visit is 121 now. It was 26.");
  // Changed back, so only the other one is different.
  expect(changes(6000, 0, "S20")).toBe("Ann's dart 2 is T20 now. It was S5.");
  expect(changes(20_000, 2, "S5")).toBe("Ann's dart 3 is S5 now. It was S1.");

  const other = play("S20 S5 S1 | S1 S1 S1 | S5 |");
  expect(hears(31_000, other)).toBeNull();
  expect(changes(32_000, 0, "S5")).toBe("Ann's dart 1 is S5 now. It was S20.");
  expect(changes(33_000, 0, "S1", 2)).toBe("Ann's dart 1 is S1 now. It was S5.");

  // A win is said of the dart that made it.
  log = play("S5 S1 S2 | S5", { startScore: 61 });
  expect(hears(50_000, log)).toBeNull();
  expect(changes(51_000, 0, "S20")).toBe("Ann's dart 1 is S20 now. It was S5.");
  expect(changes(52_000, 2, "D20")).toBe("Ann's dart 3 is D20 now. That's a win, and your darts after it are gone.");
});
