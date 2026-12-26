import type { GameConfig } from "@knurl/rules";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GameSetup } from "./GameSetup";
import { LegWon } from "./LegWon";
import { newGame, gameState, takeout, throwDart } from "@knurl/rules";

const html = (previous?: GameConfig) => renderToStaticMarkup(<GameSetup previous={previous} onStart={() => {}} />);
const x01: GameConfig = {
  ...{ kind: "x01", players: ["Ann", "Computer 100"], startScore: 501, inMode: "straight", outMode: "double" },
  ...{ legs: 1, computer: { player: 1, average: 100 } },
};

it("offers the computer in X01, once", () => {
  expect(html()).toContain("Add the computer");
  expect(html()).not.toContain("Level: average");
  const again = html(x01);
  expect(again).not.toContain("Add the computer");
  expect(again).toContain("Level: average 100");
  // The end of the scale, and the last person stays.
  expect(again).toMatch(/<button[^>]*aria-label="Higher level"[^>]*disabled=""/);
  expect(again).not.toMatch(/<button[^>]*aria-label="Lower level"[^>]*disabled=""/);
  expect(again).not.toContain("Remove player");
  expect(again).toContain("Remove the computer");
});

it("doesn't offer it in Cricket and practice", () => {
  const cricket = html({ kind: "cricket", players: ["Ann"], mode: "standard", legs: 1 });
  const practice = html({ kind: "clock", players: ["Ann"], mode: "any", legs: 1 });
  for (const page of [cricket, practice]) {
    expect(page).toContain("Add player");
    expect(page).not.toContain("Add the computer");
  }
});

it("says after a leg that there is a button on the phone, when that is the only one within reach", () => {
  const log = throwDart(takeout(newGame({ ...x01, startScore: 40, legs: 2 })), { segment: "D20" });
  const won = (onPhone: boolean) =>
    renderToStaticMarkup(<LegWon game={gameState(log)} check={false} onPhone={onPhone} onNext={() => {}} />);
  expect(won(true)).toContain("Or press Next leg on the phone.");
  expect(won(false)).not.toContain("Or press Next leg on the phone.");
});
