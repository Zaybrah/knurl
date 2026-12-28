/** Ann's own room is HOME, and her match with Bob is in MATCH. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetMatch, homeOf, keepHome, keepBoard, keepMatchKey, matchKey, offeredKey } from "./matchKey";
import { ARRIVED_MS, arrivedIn, arrives, moveFor, staysBehind, wayBack } from "./moving";

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
});
afterEach(() => {
  for (const room of ["MATCH", "NEXT"]) {
    forgetMatch(room);
    keepBoard(room, null);
  }
  vi.unstubAllGlobals();
});
const goes = (role: "scoreboard" | "remote" | "camera", key = "key-1", justCame = false) =>
  moveFor({ room: "MATCH", key }, "HOME", role, justCame);

describe("to the match room", () => {
  it("a screen goes with its key, and a phone only gets one offered until somebody says where it is", () => {
    expect(goes("scoreboard")).toEqual({ room: "MATCH", text: "Going to the match room…" });
    expect([matchKey("MATCH"), offeredKey("MATCH")]).toEqual(["key-1", undefined]);
    forgetMatch("MATCH");
    for (const role of ["remote", "camera"] as const) {
      expect(goes(role)).not.toBeNull();
      expect([matchKey("MATCH"), offeredKey("MATCH")]).toEqual([undefined, "key-1"]);
    }
    // Somebody said that it is at that board.
    keepMatchKey("MATCH", "key-1");
    expect([matchKey("MATCH"), offeredKey("MATCH")]).toEqual(["key-1", undefined]);
  });

  it("a phone that was asked before isn't asked again, also when it is at the other board", () => {
    keepMatchKey("MATCH", "old");
    keepBoard("MATCH", 1);
    goes("remote", "new");
    expect([matchKey("MATCH"), offeredKey("MATCH")]).toEqual(["new", undefined]);
    keepMatchKey("MATCH", "of Bob's board");
    keepBoard("MATCH", 2);
    goes("remote", "newer");
    expect([matchKey("MATCH"), offeredKey("MATCH")]).toEqual(["of Bob's board", undefined]);
  });

  it("says something else to a device that only comes in later", () => {
    expect(goes("remote", "key-1", true)?.text).toBe("This room is playing from two homes. Going there…");
  });

  it("doesn't move for a key of the room where it is, or without one", () => {
    expect(moveFor({ room: "MATCH", key: "key-1" }, "MATCH", "remote", false)).toBeNull();
    expect(moveFor({ room: "MATCH" }, "HOME", "remote", false)).toBeNull();
    expect(kept.size).toBe(0);
  });
});

describe("back", () => {
  it("goes to the room where it came from, and one that came from nowhere stays", () => {
    goes("scoreboard");
    expect(moveFor({}, "MATCH", "scoreboard", false)).toMatchObject({
      room: "HOME",
      arrived: "You're back in your own room.",
    });
    expect([moveFor({}, "NEXT", "remote", false), wayBack("NEXT")]).toEqual([null, null]);
  });

  it("isn't known to a device of the first home that came in with the QR code, until that home comes back", () => {
    expect(staysBehind({}, "SCAN", 1)).toBe(true);
    // The other home has no other room, and a device without a board can be from there.
    expect([staysBehind({}, "SCAN", 2), staysBehind({}, "SCAN", undefined)]).toEqual([false, false]);
    expect(staysBehind({ room: "SCAN" }, "SCAN", 1)).toBe(false);
    keepHome("SCAN", "HOME");
    expect(staysBehind({}, "SCAN", 1)).toBe(false);
  });

  it("also when the match is over, and then nothing is left of its key", () => {
    goes("scoreboard");
    forgetMatch("MATCH");
    expect([matchKey("MATCH"), homeOf("MATCH")]).toEqual([undefined, "HOME"]);
    expect(wayBack("MATCH")).toMatchObject({
      room: "HOME",
      arrived: "The match room is closed. You're back in your own room.",
    });
  });
});

it("says for 10 seconds that it is back, in that room only", () => {
  arrives({ room: "HOME", text: "", arrived: "You're back in your own room." }, 5000);
  expect(arrivedIn("HOME", 5000 + ARRIVED_MS - 1)).toBe("You're back in your own room.");
  expect([arrivedIn("HOME", 5000 + ARRIVED_MS), arrivedIn("MATCH", 5000)]).toEqual([null, null]);
  arrives({ room: "MATCH", text: "" }, 6000);
  expect([arrivedIn("HOME", 6000), arrivedIn("MATCH", 6000)]).toEqual([null, null]);
});

it("works without storage as long as the page is open", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  });
  goes("scoreboard", "key-2");
  expect([matchKey("MATCH"), wayBack("MATCH")?.room]).toEqual(["key-2", "HOME"]);
  forgetMatch("MATCH");
  expect(matchKey("MATCH")).toBeUndefined();
});
