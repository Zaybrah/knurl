import { describe, expect, it } from "vitest";
import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import { Hub } from "./hub";
import { Store } from "./store";

/** Drives the hub without sockets. */
function connect(hub: Hub) {
  const inbox: ServerMessage[] = [];
  const session = hub.open({ send: (m) => inbox.push(m), close: () => {} });
  return {
    inbox,
    session,
    send: (m: ClientMessageInput) => session.message(JSON.stringify(m)),
    errors: () => inbox.filter((m) => m.type === "error"),
    lastState: () => inbox.filter((m) => m.type === "state").at(-1) as Extract<ServerMessage, { type: "state" }>,
  };
}

function setup(options: ConstructorParameters<typeof Hub>[1] = {}) {
  const store = new Store(":memory:");
  const hub = new Hub(store, options);
  const room = hub.createRoom();
  const join = (role: "remote" | "scoreboard" | "camera" = "remote") => {
    const c = connect(hub);
    c.send({ type: "hello", protocol: 0, room, role });
    return c;
  };
  return { store, hub, room, join };
}

const cricket: ClientMessageInput = { type: "game.start", config: { kind: "cricket", players: ["Ann", "Bob"] } };

describe("Hub limits", () => {
  it("caps the number of turns in a game", () => {
    const { join } = setup({ maxTurns: 5, maxGameTurns: 1000 });
    const c = join();
    c.send(cricket);
    for (let i = 0; i < 10; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(5);
    expect(c.errors().map((e) => e.type === "error" && e.code)).toContain("game-too-long");
    c.send({ type: "throw", dart: { segment: "T20" } });
    expect(c.lastState().game?.turns[4]).toEqual([{ segment: "T20" }]);
  });

  it("caps turns per leg, so a long match can keep going leg after leg", () => {
    const { join } = setup({ maxTurns: 4, maxGameTurns: 100 });
    const c = join();
    c.send({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 40, legs: 3 } });
    for (let i = 0; i < 6; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(4);
    expect(c.errors().map((e) => e.type === "error" && e.message)).toContain("A leg can have at most 4 turns");
    // Turns alternate Ann, Bob, Ann, Bob: Bob is up and checks out, winning leg 1.
    c.send({ type: "throw", dart: { segment: "D20" } });
    expect(c.lastState().game?.summary.legsWon).toEqual([0, 1]);
    // A new leg starts with its own allowance of turns.
    for (let i = 0; i < 4; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(8);
    expect(c.lastState().game?.summary.leg).toBe(1);
  });
  it("still bounds the whole match", () => {
    const { join } = setup({ maxTurns: 50, maxGameTurns: 6 });
    const c = join();
    c.send(cricket);
    for (let i = 0; i < 10; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(6);
    expect(c.errors().map((e) => e.type === "error" && e.message)).toContain("A game can have at most 6 turns");
  });

  it("keeps the default leg cap cheap: 300 turns of commands stay fast", () => {
    const { join } = setup({ burst: 1e9 });
    const c = join();
    c.send(cricket);
    const start = performance.now();
    for (let i = 0; i < 400; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(300);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("rate-limits messages per connection and refills over time", () => {
    let t = 0;
    const { join } = setup({ burst: 5, messagesPerSecond: 2, now: () => t });
    const c = join(); // hello uses one token
    c.send(cricket);
    for (let i = 0; i < 6; i++) c.send({ type: "throw", dart: { segment: "S1" } });
    const limited = c.errors().filter((e) => e.type === "error" && e.code === "rate-limited");
    expect(limited).toHaveLength(1);
    expect(c.lastState().game?.turns[0]).toHaveLength(3);
    t += 1000; // two more tokens
    c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(2);
  });
});

describe("Hub persistence", () => {
  it("keeps an abandoned finished game dismissed after the room reloads", () => {
    const { join } = setup();
    const a = join();
    a.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 2, outMode: "straight" } });
    a.send({ type: "throw", dart: { segment: "S2" } });
    expect(a.lastState().game?.summary.finished).toBe(true);
    a.send({ type: "game.abandon" });
    expect(a.lastState().game).toBeNull();
    a.session.close(); // last member leaves: the room is dropped from memory
    const b = join();
    expect(b.lastState().game).toBeNull();
  });

  it("does not bring back an older finished game when an active one is abandoned", () => {
    const { join } = setup();
    const a = join();
    a.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 2, outMode: "straight" } });
    a.send({ type: "throw", dart: { segment: "S2" } });
    a.send(cricket);
    a.send({ type: "game.abandon" });
    a.session.close();
    expect(join().lastState().game).toBeNull();
  });

  it("keeps seq increasing across a room reload", () => {
    let t = 1_000;
    const { join } = setup({ now: () => t });
    const a = join();
    a.send(cricket);
    a.send({ type: "throw", dart: { segment: "T20" } });
    const before = a.lastState().seq;
    a.session.close();
    t += 5;
    const b = join();
    expect(b.lastState().seq).toBeGreaterThan(before);
  });

  it("leaves the room unchanged when saving fails", () => {
    const { store, join } = setup();
    const a = join();
    a.send(cricket);
    a.send({ type: "throw", dart: { segment: "T20" } });
    const saved = store.updateGame.bind(store);
    store.updateGame = () => {
      throw new Error("disk full");
    };
    expect(() => a.send({ type: "throw", dart: { segment: "T19" } })).toThrow("disk full");
    store.updateGame = saved;
    a.send({ type: "throw", dart: { segment: "S1" } });
    expect(a.lastState().game?.turns[0]).toEqual([{ segment: "T20" }, { segment: "S1" }]);
  });
});
