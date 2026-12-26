import { expect, it } from "vitest";
import { whichBoard } from "./whichBoard";

const dart = { type: "dart", dart: { segment: "T20" } } as const;
const starting = { type: "status", status: "starting" } as const;

it("keeps to the board it knows during a game, and once a dart has counted it surely is that one", () => {
  let turn: string | false | null = null;
  const board = whichBoard(
    () => turn,
    () => false,
  );
  expect(board.now()).toBe("any");
  turn = false;
  expect(board.now()).toBe("any");
  turn = "g 0";
  expect(board.now()).toBe("known");
  // A dart that was there before the camera started can be in the other board.
  board.event(dart, false);
  board.event({ type: "takeout" }, true);
  expect(board.now()).toBe("known");
  board.event(dart, true);
  expect(board.now()).toBe("ours");
  turn = "g 1";
  expect(board.now()).toBe("ours");
});

it("isn't sure any more when the camera starts again, or in the next game", () => {
  let turn: string | false = "g 0";
  const board = whichBoard(
    () => turn,
    () => false,
  );
  board.event(dart, true);
  // After a doubt it begins again with the same board.
  board.event({ ...starting, again: true }, true);
  expect(board.now()).toBe("ours");
  board.event(starting, true);
  expect(board.now()).toBe("known");
  board.event(dart, true);
  // Between the games somebody may have moved the phone.
  turn = false;
  board.now();
  turn = "h 0";
  expect(board.now()).toBe("known");
});

it("takes the board that it was sure of when the game began, or became sure of since, for ours", () => {
  let turn: string | false = false;
  let sure = true;
  const board = whichBoard(
    () => turn,
    () => sure,
  );
  // People may still be aiming.
  expect(board.now()).toBe("any");
  turn = "g 0";
  expect(board.now()).toBe("sure");
  // Also while somebody is in front of it, or when it doubts later on.
  sure = false;
  expect(board.now()).toBe("sure");
  board.event({ ...starting, again: true }, true);
  expect(board.now()).toBe("sure");
  board.event(dart, true);
  expect(board.now()).toBe("ours");
  // The camera starts again, in the middle of the game.
  board.event(starting, true);
  expect(board.now()).toBe("known");
  sure = true;
  expect(board.now()).toBe("sure");
  sure = turn = false;
  board.now();
  turn = "h 0";
  expect(board.now()).toBe("known");
});
