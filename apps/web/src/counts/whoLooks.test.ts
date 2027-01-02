import { describe, expect, it } from "vitest";
import { MOST_DROPS, OWN_LOOK_MS, WhoLooks, type Who, type WhyWho } from "./whoLooks";

/** One that looks every 100 ms. `answers`: whether the computer does, in time. */
function start() {
  const said: [Who, WhyWho][] = [];
  const who = new WhoLooks((by, why) => said.push([by, why]));
  let at = 1000;
  const now = { game: "g" as string | null, isReady: true, isInTime: true, isEmpty: true };
  const look = (answers = true, every = 100): Who => {
    at += every;
    const by = who.next(now, at);
    if (by === "computer") {
      if (answers) who.answered(at);
      else who.late();
    }
    return by;
  };
  return {
    who,
    said,
    now,
    look,
    looks: (n: number, answers = true, every = 100) => Array.from({ length: n }, () => look(answers, every)),
  };
}

describe("who looks at the next picture", () => {
  it("can be another computer in the same game, after the one before dropped out too often", () => {
    const { who, look } = start();
    for (let i = 0; i < 3 * 3; i++) look(false);
    expect([who.why, look()]).toEqual(["often", "phone"]);
    who.off();
    expect(look()).toBe("computer");
  });

  it("is the computer once the board is empty in a game, and then until the end of it", () => {
    const { said, now, look } = start();
    now.game = null;
    expect(look()).toBe("phone");
    Object.assign(now, { game: "g", isEmpty: false });
    expect(look()).toBe("phone");
    now.isEmpty = true;
    expect(look()).toBe("computer");
    now.isEmpty = false;
    expect(look()).toBe("computer");
    now.game = null;
    expect(look()).toBe("phone");
    expect(said).toEqual([
      ["computer", "empty"],
      ["phone", "over"],
    ]);
  });

  it("stays the computer after one late answer, and is the phone after two in a row", () => {
    const { who, said, now, look } = start();
    look();
    now.isEmpty = false;
    look(false);
    expect(look()).toBe("computer");
    look(false);
    expect(who.by).toBe("computer");
    look(false);
    expect([who.by, who.why]).toEqual(["phone", "gone"]);
    // In the middle of a turn it never goes back.
    expect(look()).toBe("phone");
    now.isEmpty = true;
    expect(look()).toBe("computer");
    expect(said.map(([by]) => by)).toEqual(["computer", "phone", "computer"]);
  });

  it("is the phone at once when the computer is gone, and not before it is back", () => {
    const { now, look, who } = start();
    look();
    now.isReady = false;
    expect(look()).toBe("phone");
    expect(who.why).toBe("gone");
    expect(look()).toBe("phone");
    now.isReady = true;
    expect(look()).toBe("computer");
  });

  it("goes back to the computer only after that has answered something in time", () => {
    const { now, look, looks, who } = start();
    look();
    looks(2, false);
    now.isInTime = false;
    expect(new Set(looks(20))).toEqual(new Set(["phone"]));
    now.isInTime = true;
    expect(look()).toBe("computer");
    // That is only for going back.
    now.isInTime = false;
    expect(look()).toBe("computer");
    expect(who.by).toBe("computer");
  });

  it("is the phone when the computer is too slow for 5 seconds, and not when the camera stood still", () => {
    const fast = start();
    fast.looks(100, true, 180);
    expect(fast.who.by).toBe("computer");
    const slow = start();
    slow.looks(15, true, 300);
    expect(slow.who.by).toBe("computer");
    slow.looks(3, true, 300);
    expect(slow.who.why).toBe("slow");
    const paused = start();
    for (let i = 0; i < 5; i++) {
      paused.looks(10);
      paused.look(true, 4000);
    }
    expect(paused.who.by).toBe("computer");
  });

  it("stays the phone after three times in one game, and begins anew in the next", () => {
    const { now, look, looks, who } = start();
    for (let i = 0; i < MOST_DROPS; i++) {
      expect(look()).toBe("computer");
      looks(2, false);
    }
    expect(who.why).toBe("often");
    expect(new Set(looks(20))).toEqual(new Set(["phone"]));
    now.game = "h";
    expect(look()).toBe("computer");
  });

  it("is the phone for one look every 30 seconds, only with an empty board", () => {
    const { now, looks, said } = start();
    const n = OWN_LOOK_MS / 100;
    expect(looks(3 * n + 5).filter((by) => by === "phone")).toHaveLength(3);
    now.isEmpty = false;
    expect(looks(3 * n).filter((by) => by === "phone")).toEqual([]);
    // That isn't a change that anybody has to hear of.
    expect(said).toEqual([["computer", "empty"]]);
  });

  it("is the phone when somebody turns it off", () => {
    const { who, look, said } = start();
    look();
    who.off();
    expect(said.at(-1)).toEqual(["phone", "off"]);
  });
});
