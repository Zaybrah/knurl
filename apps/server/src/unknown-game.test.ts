/** A game that a newer version saved, when this one runs again on the same database. */
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { newBull, newGame, type GameLog } from "@knurl/rules";
import { expect, it } from "vitest";
import { Hub } from "./hub";
import { summarisePlayer } from "./stats";
import { Store } from "./store";

type State = Extract<ServerMessage, { type: "state" }>;

const x01 = (...players: string[]) =>
  newGame({ kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double" });
/** With a field that this version doesn't know either. */
const newer = {
  config: { kind: "from-later", players: ["Ann", "Bob"], legs: 1, targets: [["D16"], ["D20"]] },
  turns: [[{ segment: "D16" }, { segment: "S8" }], [{ segment: "T20" }]],
} as unknown as GameLog;
/** One of a kind that this version does know. */
const another = {
  config: { kind: "practice", game: "from-later", players: ["Ann", "Bob"] },
  turns: [[{ segment: "S1" }]],
} as unknown as GameLog;

/** Ann and Bob finished a 501, and then a newer version started something else. */
function setup(started = newer) {
  let t = 1000;
  const store = new Store(":memory:", () => t++);
  const hub = new Hub(store);
  const room = hub.createRoom();
  store.startGame(room, "g1", x01("Ann", "Bob"), null);
  store.updateGame("g1", [[]], [[{ segment: "T20" }]], "finished", 0);
  store.startGame(room, "g2", started, null);
  const join = () => {
    const inbox: ServerMessage[] = [];
    const session = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
    const send = (m: object) => session.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote" });
    return { send, inbox, state: () => inbox.filter((m): m is State => m.type === "state").at(-1)! };
  };
  return { store, room, join };
}

it.each([
  ["of another kind", newer],
  ["of a kind that has other games here", another],
])("isn't in the room, the past games or the statistics when it is %s", (_, started) => {
  const { store, room, join } = setup(started);
  expect(join().state().game).toBeNull();
  expect(store.currentGame(room)).toBeUndefined();
  expect(store.roomGame(room, "g2")).toBeUndefined();
  expect(store.roomGames(room).map((g) => g.id)).toEqual(["g1"]);
  // It takes no place in a list that is full.
  expect(store.roomGames(room, 1).map((g) => g.id)).toEqual(["g1"]);
  expect(store.playerGames(room, "Ann", 1).map((g) => g.id)).toEqual(["g1"]);
  expect(summarisePlayer("Ann", store.playerGames(room, "Ann"))).toMatchObject({ games: 1, x01: { darts: 1 } });
});

it("stays as it is for when the newer version is back, whatever somebody does in the room without a new game", () => {
  const { store, join } = setup();
  const before = store.getGame("g2");
  expect(before).toMatchObject({ log: newer, status: "active" });
  const phone = join();
  for (const m of [
    { type: "throw", dart: { segment: "T20" } },
    { type: "takeout" },
    { type: "undo" },
    { type: "game.abandon" },
  ])
    phone.send(m);
  expect(phone.inbox.filter((m) => m.type === "error").map((m) => m.code)).toEqual(Array(4).fill("no-game"));
  // By its id it is still there: a phone can have a picture of it that hasn't been sent yet.
  expect(store.getGame("g2")).toEqual(before);
});

it.each(["a game", "a throw for the bull"])("is over when people start %s", (what) => {
  const { store, join } = setup();
  const phone = join();
  const config = { ...x01("Ann", "Bob").config, ...(what !== "a game" && { bull: true }) };
  phone.send({ type: "game.start", config });
  expect(phone.state().game ?? phone.state().bull).toBeTruthy();
  expect(store.getGame("g2")).toMatchObject({ log: newer, status: "abandoned" });
});

it("keeps its result when it was finished", () => {
  const { store, room } = setup();
  store.updateGame("g2", newer.turns, newer.turns, "finished", 1);
  store.startBull(room, "b1", newBull({ ...x01("Ann", "Bob").config, bull: true } as GameLog["config"]), null);
  expect(store.getGame("g2")).toMatchObject({ status: "finished", winner: 1 });
});
