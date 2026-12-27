import { newGame } from "@knurl/rules";
import { expect, it } from "vitest";
import { parseClientMessage, parseServerMessage, PROTOCOL_VERSION, toSnapshot } from "./index";

const KEY = "0123456789abcdef";
const hello = { type: "hello", protocol: PROTOCOL_VERSION, room: "ABCD12", role: "remote" };
const client = (m: object) => parseClientMessage(JSON.stringify(m));
const server = (m: object) => parseServerMessage(JSON.stringify(m));
const same = (r: ReturnType<typeof client> | ReturnType<typeof server>) => (r.ok ? r.value : r.error);

it("takes what a match between two homes needs from a device", () => {
  const config = {
    ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
    boards: [1, 2],
  };
  for (const m of [
    { ...hello, key: KEY },
    { type: "game.start", config, follows: "g_1" },
    { type: "game.start", config, follows: null },
    { type: "correct", turn: 0, index: 0, dart: { segment: "S5" }, takes: 2 },
    { type: "remove", turn: 0, index: 0, takes: 1 },
  ])
    expect(same(client(m))).toEqual(m);
});

it("refuses a key that nobody made, a third board, and a question about no darts", () => {
  for (const key of ["", "short", "with a space 0123", "x".repeat(65)])
    expect(client({ ...hello, key }).ok).toBe(false);
  const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501 };
  for (const boards of [[1, 3], [], [1, 2, 1, 2, 1, 2, 1], ["1", "2"]])
    expect(client({ type: "game.start", config: { ...config, boards } }).ok).toBe(false);
  expect(client({ type: "remove", turn: 0, index: 0, takes: 0 }).ok).toBe(false);
});

it("tells the pages where everyone is, and where the match goes on", () => {
  const game = toSnapshot(
    "g",
    newGame({
      ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
      boards: [1, 2],
    }),
  );
  for (const m of [
    { type: "welcome", protocol: PROTOCOL_VERSION, room: "ABCD12", clientId: "c", role: "remote", board: 2 },
    {
      type: "members",
      members: [{ clientId: "c", role: "remote", board: 2 }],
      boards: [
        { board: 1, name: "Ann's board" },
        { board: 2, name: "Bob's board" },
      ],
    },
    { type: "state", seq: 1, game, dartsLeft: [1] },
    { type: "match", room: "Q4XN8T", key: KEY },
  ])
    expect(same(server(m))).toEqual(m);
});
