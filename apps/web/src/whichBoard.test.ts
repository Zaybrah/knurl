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

it("isn't sure any more when the camera starts again", () => {
  const board = whichBoard(
    () => "g 0",
    () => false,
  );
  board.event(dart, true);
  // After a doubt it begins again with the same board.
  board.event({ ...starting, again: true }, true);
  expect(board.now()).toBe("ours");
  board.event(starting, true);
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
});

it("is sure of it in the next game too, but nothing has counted there yet", () => {
  let turn: string | false = "g 0";
  let sure = true;
  const board = whichBoard(
    () => turn,
    () => sure,
  );
  board.now();
  board.event(dart, true);
  expect(board.now()).toBe("ours");
  // Between the games people may move the phone, and the page can follow another board that it isn't sure of yet.
  sure = turn = false;
  expect(board.now()).toBe("any");
  turn = "h 0";
  expect(board.now()).toBe("sure");
  turn = false;
  board.now();
  board.event(starting, true);
  turn = "i 0";
  expect(board.now()).toBe("known");
});
