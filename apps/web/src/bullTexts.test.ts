import type { Bull } from "@knurl/protocol";
import { describe, expect, it } from "vitest";
import {
  afterName,
  brassPlayers,
  bullOnCamera,
  bullOnRemote,
  bullOnTv,
  bullStep,
  distanceText,
  isMeasuring,
  showsDistances,
} from "./bullTexts";

const bull = (more: Partial<Bull> = {}, players = ["Ann", "Bob"]): Bull => ({
  id: "b",
  config: { kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double", legs: 1, bull: true },
  ...{ round: 0, throwers: players.map((_, i) => i), distances: players.map(() => null), measures: false },
  ...more,
});
const THREE = ["Ann", "Bob", "Cas"];
const measured = (more: Partial<Bull> = {}) => bull({ measures: true, up: 1, distances: [31.4, null], ...more });

describe("while people throw", () => {
  it("says who is up when a camera measures", () => {
    expect(bullOnTv(measured(), "remote")).toEqual({
      title: "Bob throws",
      line: "One dart each. The closest to the middle starts.",
      warns: "Already thrown? Don't throw again. Tap who was closest on the remote.",
    });
    expect(brassPlayers(measured())).toEqual([1]);
    expect(bullOnRemote(measured()).live).toBe("Bob throws.");
    expect(bullOnCamera(measured())).toMatchObject({ status: "Measuring", isGood: true });
    // The last dart is in, and another camera can still say something about it.
    const { up: _, ...all } = measured({ distances: [31, 12] });
    expect(bullOnTv(all, "remote").title).toBe("Measuring");
  });

  it("nobody knows who is up without a camera, so it says where people can press", () => {
    expect(brassPlayers(bull())).toEqual([]);
    expect(showsDistances(bull({ distances: [31, null] }))).toBe(false);
    const line = (where: "remote" | "phone" | "here") => bullOnTv(bull(), where).line;
    expect(line("remote")).toBe("The closest to the middle starts. Tap who was closest on the remote.");
    expect(line("phone")).toBe("The closest to the middle starts. Tap who was closest on the phone.");
    expect(line("here")).toBe("The closest to the middle starts. Press who was closest below.");
    expect(bullOnTv(bull(), "remote").warns).toBeUndefined();
    // What stands above the names says enough.
    expect(bullOnCamera(bull())).toMatchObject({ status: "Board found", line: null });
    expect(bullOnRemote(bull()).label).toEqual(["Tap who was closest."]);
  });

  it("a camera that started with darts in the board says that those have to come out, if it can measure", () => {
    expect(bullOnCamera(bull(), true)).toMatchObject({ status: "Take old darts out", isGood: false });
    expect(bullOnCamera(bull({}, ["Ann", "Bob", "Cas", "Dee"]), true).status).toBe("Board found");
    expect(bullOnCamera(bull({ starts: 1 }), true).status).toBe("The game begins");
  });

  it("tells whoever has thrown not to do it again, as long as a camera measures", () => {
    const already = ["Already thrown? Don't throw again.", "Tap who was closest."];
    expect(bullOnRemote(measured()).label).toEqual(already);
    expect(bullOnRemote(measured({ round: 1 })).label).toEqual(already);
    expect(bullOnTv(measured(), "here").warns).toMatch(/Press who was closest below\.$/);
    for (const more of [{ measures: false }, { clears: "bull" as const }])
      expect(bullOnRemote(measured(more)).label).toEqual(["Tap who was closest."]);
    expect(bullOnTv(measured({ asks: [0, 1] }), "remote").warns).toBeUndefined();
  });

  it("not on the TV once everybody has thrown, unless the measuring takes long", () => {
    const { up: _, ...all } = measured({ distances: [31, 12] });
    expect(isMeasuring(all)).toBe(true);
    expect(isMeasuring(measured())).toBe(false);
    expect(isMeasuring(bull())).toBe(false);
    // Its room stays, so that no name moves.
    expect(bullOnTv(all, "remote")).toMatchObject({ warns: bullOnTv(measured(), "remote").warns, isQuiet: true });
    expect(bullOnTv(all, "remote", true).isQuiet).toBeUndefined();
    expect(bullOnTv(measured(), "remote").isQuiet).toBeUndefined();
  });

  it("the remote says in which order", () => {
    expect(bullOnRemote(bull()).line).toMatch(/^Ann throws first, then Bob\. One dart each\. /);
    expect(bullOnRemote(bull({}, THREE)).line).toMatch(/^One dart each, in this order\. /);
    // Of three players only these two throw again.
    expect(bullOnRemote(bull({ round: 1, throwers: [0, 2] }, THREE)).line).toMatch(/^Ann throws first, then Cas\./);
  });
});

describe("the distances", () => {
  it("are whole millimetres, and beside the board is missed", () => {
    expect([31.4, 0.4, 170, 170.1, null].map(distanceText)).toEqual(["31 mm", "0 mm", "170 mm", "Missed", "–"]);
  });

  it("go once somebody tapped a name: they can be the ones that were wrong", () => {
    expect(showsDistances(bull({ measures: true, starts: 1, measured: true, distances: [31, 12] }))).toBe(true);
    expect(showsDistances(bull({ measures: true, starts: 1 }))).toBe(false);
  });

  it("are read out with the name", () => {
    expect(afterName(measured(), 0)).toBe(", 31 millimetres. Was closest");
    expect(afterName(measured(), 1)).toBe(", throws now. Was closest");
    expect(afterName(measured({ distances: [200, null] }), 0)).toBe(", missed. Was closest");
    expect(afterName(bull(), 0)).toBe(". Was closest");
  });
});

describe("when it isn't clear", () => {
  const asks = (distances: number[], players = THREE.slice(0, distances.length)) =>
    bull({ measures: true, distances, asks: distances.map((_, i) => i) }, players);

  it("asks, and says why", () => {
    expect(bullOnTv(asks([20, 24]), "remote")).toEqual({
      title: "Who was closest?",
      line: "Ann and Bob are almost equally close. Tap it on the remote, or throw again.",
    });
    expect(bullOnTv(asks([20, 24, 25]), "here").line).toBe(
      "Ann, Bob and Cas are almost equally close. Press it below, or throw again.",
    );
    expect(brassPlayers(asks([20, 24]))).toEqual([0, 1]);
    expect(bullOnCamera(asks([20, 24]))).toMatchObject({ status: "Who was closest?", isGood: false });
  });

  it("doesn't say that they are close when they aren't: it saw a dart too many, or the cameras don't agree", () => {
    expect(bullOnRemote(asks([20, 24]))).toMatchObject({
      line: "Ann and Bob are almost equally close.",
      label: ["Tap who was closest, or throw again."],
    });
    expect(showsDistances(asks([20, 24]))).toBe(true);
    expect(bullOnRemote(asks([31, 90])).line).toBe("The camera isn't sure.");
    // They can stand beside the wrong names.
    expect(showsDistances(asks([31, 90]))).toBe(false);
    expect(showsDistances(asks([20, 28]))).toBe(false);
  });

  it("says who throw again, and that the darts have to come out first", () => {
    const again = (more: Partial<Bull>, players = THREE) => bullOnRemote(bull({ round: 1, ...more }, players)).line;
    expect(again({ clears: "bull", throwers: [0, 1] })).toBe(
      "Ann and Bob are both in the bull. Take the darts out first.",
    );
    expect(again({ clears: "bull" })).toBe("Ann, Bob and Cas are all in the bull. Take the darts out first.");
    expect(again({ clears: "close", throwers: [0, 1] })).toBe("Only Ann and Bob. Take the darts out first.");
    expect(again({ clears: "close" }, ["Ann", "Bob"])).toBe("Take the darts out first.");
    expect(again({ clears: "missed" })).toBe("Nobody hit the board. Take the darts out first.");
    expect(bullStep(bull({ clears: "missed", measures: true }))).toBe("clears");
  });
});

it("says who starts, and what the game waits for", () => {
  const byCamera = bull({ starts: 1, measured: true, distances: [31, 12] });
  expect(bullOnTv(byCamera, "remote")).toEqual({
    title: "Bob starts",
    line: "Take the darts out, then the game begins.",
  });
  expect(bullOnCamera(byCamera)).toMatchObject({ status: "Take the darts out", line: "Then the game begins." });
  expect(bullOnTv(bull({ starts: 1 }), "remote").line).toBe("The game begins in a few seconds.");
  expect(bullOnRemote(byCamera)).toMatchObject({ title: "Bob starts", label: ["Not right?", "Tap who was closest."] });
  expect(brassPlayers(byCamera)).toEqual([1]);
});
