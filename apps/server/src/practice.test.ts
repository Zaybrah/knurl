/** The newer practice games through the hub: old pages, what the server deals, and the statistics. */
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { GAME_NAMES, newGame, type DoubleRecords, type GameConfig, type GameLog } from "@knurl/rules";
import type { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { Hub, type HubOptions } from "./hub";
import { summarisePlayer } from "./stats";
import { Store } from "./store";

type State = Extract<ServerMessage, { type: "state" }>;
const UP = { kind: "practice", game: "121", players: ["Ann"] } as const;
const DOUBLES = { kind: "practice", game: "doubles", players: ["Ann", "Bob"] } as const;
const X01 = { kind: "x01", players: ["Ann"], startScore: 501 } as const;

function setup(options: HubOptions = {}) {
  const store = new Store(":memory:");
  const hub = new Hub(store, { burst: 1e9, roomBurst: 1e9, ...options });
  const room = hub.createRoom();
  const join = (hello: object = { moves: true, games: GAME_NAMES }, role = "remote") => {
    const inbox: ServerMessage[] = [];
    const closed: number[] = [];
    const session = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: (code) => closed.push(code) });
    const send = (m: object) => session.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room, role, ...hello });
    return { send, inbox, closed, state: () => inbox.filter((m): m is State => m.type === "state").at(-1) };
  };
  return { store, room, join };
}

it("an old page is told to reload when a game begins that it doesn't know, and only then", () => {
  const { join } = setup();
  const phone = join();
  const [old, camera] = [join({ moves: true }), join({ moves: true }, "camera")];
  const some = join({ moves: true, games: GAME_NAMES.filter((name) => name !== "practice 121") });
  phone.send({ type: "game.start", config: X01 });
  phone.send({ type: "game.start", config: { kind: "checkout", players: ["Ann"], seed: 1 } });
  for (const device of [old, camera, some]) expect(device.closed).toEqual([]);
  phone.send({ type: "game.start", config: UP });
  for (const device of [old, camera, some]) {
    expect(device.closed).toEqual([4426]);
    // It never heard of that game.
    expect(device.state()?.game?.config.kind).toBe("checkout");
  }
  expect(phone.closed).toEqual([]);
  expect(phone.state()?.game?.config).toMatchObject({ kind: "practice", game: "121" });
  // The same for one that comes in during the game, until it has the new page.
  expect(join({ moves: true }).closed).toEqual([4426]);
  expect(join().state()?.game?.id).toBe(phone.state()!.game!.id);
});

it("a detector of somebody else goes on: in every game it sends the same", () => {
  const { join } = setup();
  const phone = join();
  const detector = join({}, "camera");
  phone.send({ type: "game.start", config: UP });
  expect(detector.closed).toEqual([]);
  detector.send({ type: "throw", dart: { segment: "T20" }, source: "pi" });
  expect(phone.state()?.game?.turns).toEqual([[{ segment: "T20" }]]);
  expect(phone.state()?.game?.summary.scores).toEqual([0]);
});

it("deals the doubles itself from what each of them threw before, and keeps them with the game", () => {
  const weak: DoubleRecords = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`D${n}`, { attempts: 20, hits: n }]));
  const asked: string[] = [];
  const doublesOf = (_: string, name: string) => {
    asked.push(name);
    if (name === "Bob") throw new Error("locked");
    return weak;
  };
  const failed: unknown[] = [];
  const { join, store } = setup({ doublesOf, onTimerError: (e) => failed.push(e) });
  const phone = join();
  // What a client sends doesn't matter.
  const mine = { doubles: Array(10).fill("D20"), weakest: [] };
  phone.send({ type: "game.start", config: { ...DOUBLES, deals: [mine, mine] } });
  expect(asked).toEqual(["Ann", "Bob"]);
  const config = phone.state()!.game!.config as Extract<GameConfig, { game: "doubles" }>;
  expect(config.deals![0]!.weakest.map((w) => w.double)).toEqual(["D1", "D2", "D3"]);
  // Without the figures the game begins anyway.
  expect(config.deals![1]!.weakest).toEqual([]);
  expect(failed).toHaveLength(1);
  expect(store.getGame(phone.state()!.game!.id)!.log.config).toEqual(config);
  phone.send({ type: "throw", dart: { segment: "D1" } });
  expect(phone.state()!.game!.config).toEqual(config);
});

it("is saved under a name that the version before doesn't know, also with a new setting of a game that it does", () => {
  const { store, room } = setup();
  const { db } = store as unknown as { db: DatabaseSync };
  let nr = 0;
  const saved = (config: GameConfig) => {
    const id = `g${++nr}`;
    store.startGame(room, id, newGame(config), null);
    return (db.prepare("SELECT kind FROM games WHERE id = ?").get(id) as { kind: string }).kind;
  };
  const deal = { doubles: Array.from({ length: 10 }, (_, i) => (i % 2 ? "D1" : "D2") as "D1"), weakest: [] };
  const checkouts = { players: ["Ann"], range: "low", rounds: 10, seed: 7 } as const;
  const practice = { ...checkouts, kind: "practice", game: "checkouts" } as const;
  const names = [
    { ...UP, players: ["Ann"] },
    { ...DOUBLES, players: ["Ann"], deals: [deal] },
    { ...practice, players: ["Ann"], turns: 3 },
    { ...practice, players: ["Ann"], turns: 1, range: "all" as const },
    ...(["high-score", "halve-it", "shanghai"] as const).map((game): GameConfig => ({
      kind: "practice",
      game,
      players: ["Ann"],
    })),
  ].map(saved);
  expect(names).toEqual([
    ...["practice 121", "practice doubles", "practice checkouts", "practice checkouts"],
    ...["practice high-score", "practice halve-it", "practice shanghai"],
  ]);
  // The kinds of the version before.
  for (const known of ["x01", "cricket", "clock", "bobs27", "checkout"]) expect(names).not.toContain(known);
  // And that one still has the checkout practice that it can play.
  expect(saved({ ...checkouts, players: ["Ann"], kind: "checkout" })).toBe("checkout");
});

it("has a figure for each finished game, and no win where everybody had their own doubles", () => {
  const { store, room } = setup();
  const finish = (id: string, config: GameConfig, turns: GameLog["turns"]) => {
    store.startGame(room, id, newGame(config), null);
    store.updateGame(id, [[]], turns, "finished", 0);
  };
  const missed = [{ segment: "MISS" as const }, { segment: "MISS" as const }, { segment: "MISS" as const }];
  const made = [{ segment: "T20" as const }, { segment: "T11" as const }, { segment: "D14" as const }];
  finish("up", { ...UP, players: ["Ann"] }, [made, ...Array.from({ length: 27 }, () => missed)]);
  const practice = { kind: "practice", game: "checkouts", players: ["Ann"], range: "low", rounds: 1, seed: 7 } as const;
  for (const turns of [1, 3])
    finish(
      `c${turns}`,
      { ...practice, players: ["Ann"], turns },
      Array.from({ length: turns }, () => missed),
    );
  const deal = { doubles: Array.from({ length: 10 }, (_, i) => (i % 2 ? "D1" : "D2") as "D1"), weakest: [] };
  const turns = Array.from({ length: 20 }, () => [{ segment: "D2" as const }, missed[0]!, missed[0]!]);
  finish("d", { kind: "practice", game: "doubles", players: ["Ann", "Bob"], deals: [deal, deal] }, turns);
  const s = summarisePlayer("Ann", store.playerGames(room, "Ann"));
  const scoring = (id: string, game: "high-score" | "halve-it" | "shanghai", ...thrown: GameLog["turns"]) => {
    finish(id, { kind: "practice", game, players: ["Cas"] }, thrown);
    return summarisePlayer("Cas", store.playerGames(room, "Cas")).history[0];
  };
  const t20 = [{ segment: "T20" as const }, missed[0]!, missed[0]!];
  expect(scoring("h", "high-score", ...Array.from({ length: 10 }, () => t20))).toMatchObject({
    kind: "high-score",
    value: 600,
  });
  // Halved nine times from 40, each time rounded up: 20, 10, 5, 3, 2, 1, 1, 1, 1.
  expect(scoring("i", "halve-it", ...Array.from({ length: 9 }, () => missed))).toMatchObject({
    kind: "halve-it",
    value: 1,
  });
  const wins = [{ segment: "S2" as const }, { segment: "T2" as const }, { segment: "D2" as const }];
  const shanghai = scoring("s", "shanghai", missed, wins);
  expect(shanghai).toMatchObject({ kind: "shanghai", value: 50, darts: 6, shanghai: true });
  // No dart in these games was at a double that anybody knows.
  expect(summarisePlayer("Cas", store.playerGames(room, "Cas"))).toMatchObject({ doubles: {}, games: 3 });
  expect(s.history.map(({ kind, value, highest }) => [kind, value, highest])).toEqual([
    ["doubles", 17, undefined],
    ["checkout-turns", 0, undefined],
    ["checkout", 0, undefined],
    ["121", 10, 121],
  ]);
  // The three that were played alone.
  expect(s).toMatchObject({ games: 4, wins: 3 });
  expect(s.doubles["D2"]).toEqual({ attempts: 15, hits: 5 });
});
