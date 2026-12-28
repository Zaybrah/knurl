import type { GameConfig } from "@knurl/rules";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { onlyScreens } from "../homes";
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

it("offers it in Cricket too, and says what the level means there", () => {
  const cricket = { kind: "cricket", players: ["Ann", "Computer 60"], mode: "standard", legs: 1 } as const;
  expect(html({ ...cricket, players: ["Ann", "Bob"] })).toContain("Add the computer");
  const again = html({ ...cricket, players: [...cricket.players], computer: { player: 1, average: 60 } });
  expect(again).not.toContain("Add the computer");
  expect(again).toContain("Level: average 60");
  const about =
    "About as good as somebody who averages 60 in 501. That&#x27;s an estimate, and one leg can be better or worse.";
  expect(again).toContain(about);
  expect(again).not.toContain("Its average with three darts");
  expect(html(x01)).toContain("Its average with three darts");
  expect(html(x01)).not.toContain("About as good as");
});

it("doesn't offer it in practice", () => {
  const practice = html({ kind: "clock", players: ["Ann"], mode: "any", legs: 1 });
  expect(practice).toContain("Add player");
  expect(practice).not.toContain("Add the computer");
});

describe("in the room of a match between two homes", () => {
  const boards = [
    { board: 1, name: "Ann's board" },
    { board: 2, name: "Bob's board" },
  ];
  const at = (role: "remote" | "scoreboard", board: number) => ({ clientId: `${role}${board}`, role, board });
  const setup = (
    members: ReturnType<typeof at>[],
    {
      here = 1,
      previous,
      joined = true,
      isOffline,
      cantEnter,
    }: { here?: number; previous?: GameConfig; joined?: boolean; isOffline?: boolean; cantEnter?: number[] } = {},
  ) =>
    renderToStaticMarkup(
      <GameSetup
        previous={previous}
        onStart={() => {}}
        homes={{
          ...{ boards: joined ? boards : [boards[0]!, { board: 2, name: "" }], here },
          isOffline: isOffline ?? !members.some((m) => m.board !== here),
          cantEnter: cantEnter ?? [1, 2].filter((b) => onlyScreens(members, b)),
        }}
      />,
    ).replaceAll("&#x27;", "'");
  const all = [at("remote", 1), at("remote", 2)];
  const chosen = (html: string) => [...html.matchAll(/<option value="(\d)" selected="">/g)].map(([, b]) => Number(b));

  it("gives each player a board, and none in practice or in a room for one home", () => {
    expect(chosen(setup(all))).toEqual([1, 2]);
    expect(chosen(setup(all, { here: 2 }))).toEqual([2, 1]);
    expect(setup(all)).toContain('aria-label="Board of Player 1"');
    expect(html()).not.toContain("<select");
    const clock = { kind: "clock", players: ["Ann", "Bob"], mode: "any", legs: 1 } as const;
    expect(setup(all, { previous: { ...clock, players: [...clock.players] } })).not.toContain("<select");
  });

  it("is as at home as long as nobody has joined", () => {
    const alone = setup([at("remote", 1)], { joined: false });
    expect(alone).not.toContain("<select");
    expect(alone).not.toContain("setup-note");
    // It can only play when everybody is at one board.
    expect(alone).toContain("Add the computer");
  });

  it("fills in the boards of the last match, before the list of games is there", () => {
    const previous: GameConfig = {
      ...{ kind: "x01", players: ["Cas", "Eve"], startScore: 501, inMode: "straight", outMode: "double" },
      ...{ legs: 1, boards: [2, 1] },
    };
    expect(chosen(setup(all, { previous }))).toEqual([2, 1]);
  });

  it("says when the other home isn't there, or can't enter anything, and still starts", () => {
    expect(setup(all)).not.toContain("setup-note");
    const alone = setup([at("remote", 1)]);
    expect(alone).toContain("Bob's board isn't connected. To play without them, choose Play at home again first.");
    expect(alone).not.toContain("Nobody can enter scores");
    // Not when it only just dropped out.
    expect(setup([at("remote", 1)], { isOffline: false })).not.toContain("setup-note");
    expect(setup([at("remote", 2)], { here: 2 })).toMatch(/Ann's board isn't connected\.<\/p>/);
    expect(setup([at("remote", 1), at("scoreboard", 2)])).toContain("Nobody can enter scores at Bob's board yet.");
    expect(setup([at("remote", 1), at("scoreboard", 2)], { cantEnter: [] })).not.toContain("setup-note");
    expect(alone).not.toMatch(/<button type="submit"[^>]*disabled/);
    // Nobody has to wait for them when everybody plays here.
    const here: GameConfig = {
      ...{ kind: "x01", players: ["Ann", "Cas"], startScore: 501, inMode: "straight", outMode: "double" },
      ...{ legs: 1, boards: [1, 1] },
    };
    expect(setup([at("remote", 1)], { previous: here })).not.toContain("isn't connected");
  });

  it("has the computer only when everybody is at one board", () => {
    const withIt = (at: number[]): GameConfig => ({
      ...x01,
      ...{ players: ["Ann", "Computer 100", "Bob"], boards: at },
    });
    expect(setup(all, { previous: withIt([1, 1, 2]) })).toContain("The computer can't play from two homes yet.");
    expect(setup(all, { previous: withIt([1, 1, 1]) })).toContain("Level: average 100");
    expect(setup(all)).not.toContain("Add the computer");
  });
});

it("says after a leg that there is a button on the phone, when that is the only one within reach", () => {
  const log = throwDart(takeout(newGame({ ...x01, startScore: 40, legs: 2 })), { segment: "D20" });
  const won = (onPhone: boolean) =>
    renderToStaticMarkup(<LegWon game={gameState(log)} check={false} onPhone={onPhone} onNext={() => {}} />);
  expect(won(true)).toContain("Or press Next leg on the phone.");
  expect(won(false)).not.toContain("Or press Next leg on the phone.");
});
