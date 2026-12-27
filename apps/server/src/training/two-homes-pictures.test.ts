/** Pictures and logs of a match between two homes: each board has evenings of its own, without the darts of the other. */
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { gameState } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";
import { darts, start } from "./test-server";

/** Annemarie throws at board 1 and Bob at board 2: her turn, his turn, and hers again. */
async function setup() {
  const s = await start();
  const log = {
    config: {
      ...{ kind: "x01", players: ["Annemarie", "Bob"], startScore: 501, inMode: "straight", outMode: "double" },
      ...{ legs: 1, boards: [1, 2] },
    },
    turns: [
      [{ segment: "T20" }, { segment: "S1" }, { segment: "S1" }],
      [{ segment: "T19" }, { segment: "S7" }, { segment: "S7" }],
      [],
    ],
  } as unknown as Parameters<Store["startGame"]>[2];
  s.store.startGame("ROOM22", "g_match", log, null);
  const { key } = await s.addPhone();
  const picture = async (atBoard: number | undefined, turn: number) =>
    (await s.send(key, { game: "g_match", turn, ...(atBoard && { atBoard }) })).statusCode;
  /** The visits of each evening, as the files say it. */
  const evenings = async () =>
    Promise.all(
      (await s.overview()).evenings.map(async ({ id }) => {
        const files = [...(await s.unzipped(id))];
        const visits = files.find(([name]) => name.endsWith("visits.jsonl"))![1].toString();
        const all = JSON.stringify(files.map(([, data]) => data.toString("latin1")));
        const lines = visits.trim().split("\n").filter(Boolean);
        return { all, visits: lines.map((l) => JSON.parse(l) as { turn: number; darts: { segment: string }[] }) };
      }),
    );
  return { ...s, key, picture, evenings };
}

describe("pictures of a match between two homes", () => {
  it("only of a turn at the board where the phone is", async () => {
    const s = await setup();
    expect([await s.picture(1, 0), await s.picture(1, 1), await s.picture(1, 2)]).toEqual([201, 410, 201]);
    expect([await s.picture(2, 0), await s.picture(2, 1)]).toEqual([410, 201]);
    // Without a board nobody knows whose it is.
    expect([await s.picture(undefined, 0), await s.picture(undefined, 1)]).toEqual([410, 410]);
    expect(s.files()).toHaveLength(3);
  });

  it("each board has an evening of its own, without the darts of the other one", async () => {
    const s = await setup();
    await s.picture(1, 0);
    await s.picture(2, 1);
    await s.picture(1, 2);
    const evenings = await s.evenings();
    expect(evenings).toHaveLength(2);
    const his = evenings.find((e) => e.visits.some((v) => v.darts.some((d) => d.segment === "T19")))!;
    const hers = evenings.find((e) => e !== his)!;
    expect(hers.visits.map((v) => [v.turn, darts(v.darts)])).toEqual([[0, "T20 S1 S1"]]);
    expect(his.visits.map((v) => [v.turn, darts(v.darts)])).toEqual([[1, "T19 S7 S7"]]);
    expect(hers.all).not.toContain("T19");
    expect(his.all).not.toContain("T20");
  });

  it("nor when the other home throws or changes something later", async () => {
    const s = await setup();
    await s.picture(1, 0);
    const ws = await s.app.injectWS("/ws");
    const says = async (m: object) => {
      ws.send(JSON.stringify(m));
      await new Promise((r) => setTimeout(r, 30));
    };
    await says({ type: "hello", protocol: PROTOCOL_VERSION, room: "ROOM22", role: "remote" });
    await says({ type: "correct", turn: 1, index: 0, dart: { segment: "D16" } });
    for (const segment of ["S20", "S20", "S5"]) await says({ type: "throw", dart: { segment } });
    await says({ type: "takeout" });
    await says({ type: "throw", dart: { segment: "D17" } });
    ws.terminate();
    expect(gameState(s.store.getGame("g_match")!.log).turnIndex).toBe(3);
    const [hers] = await s.evenings();
    expect(hers!.visits.map((v) => [v.turn, darts(v.darts)])).toEqual([
      [0, "T20 S1 S1"],
      [2, "S20 S20 S5"],
    ]);
    for (const other of ["D16", "D17", "T19", "S7"]) expect(hers!.all).not.toContain(other);
  });

  it("a log goes with its own board too, and is refused without one", async () => {
    const s = await setup();
    const line = { t: s.clock.now, type: "frame", ms: 90, board: true, tips: [] };
    const send = async (atBoard?: number) =>
      (await s.sendLog(s.key, [{ ...line, ms: 90 + (atBoard ?? 0) }], { game: "g_match", ...(atBoard && { atBoard }) }))
        .statusCode;
    expect([await send(1), await send(2), await send()]).toEqual([201, 201, 410]);
    expect((await s.overview()).evenings).toHaveLength(2);
  });

  it("a board says nothing in a game for one home", async () => {
    const s = await setup();
    expect((await s.send(s.key, { atBoard: 1 })).statusCode).toBe(410);
    expect((await s.send(s.key)).statusCode).toBe(201);
  });

  it("there are no test evenings, because the other home couldn't score then", () => {
    const store = new Store(":memory:");
    store.createRoom("HOME");
    const { key } = store.matches.create("HOME", "MATCH", "Ann's board") as { key: string };
    const turned: string[] = [];
    const testEvenings = {
      state: () => null,
      turn: (room: string) => turned.push(room) > 0,
      gameStarted: () => undefined,
      isTest: () => false,
    };
    const hub = new Hub(store, { matches: store.matches, testEvenings });
    const turnOnIn = (room: string) => {
      let id = "";
      const s = hub.open({
        send: (m) => void ((m as ServerMessage).type === "welcome" && (id = (m as { clientId: string }).clientId)),
        close: () => undefined,
      });
      s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "camera", key }));
      s.message(JSON.stringify({ type: "camera.status", status: "watching", pictures: true }));
      return hub.turnTestEvening(room, id, true);
    };
    expect([turnOnIn("MATCH"), turnOnIn("HOME"), turned]).toEqual(["not-there", "done", ["HOME"]]);
  });

  it("deleting an evening at one board leaves the one at the other", async () => {
    const s = await setup();
    await s.picture(1, 0);
    await s.picture(2, 1);
    const [first] = (await s.overview()).evenings;
    await s.owner("DELETE", `/evenings/${first!.id}`);
    expect((await s.overview()).evenings).toHaveLength(1);
    // What was on its way for that evening is refused, and for the other one it isn't.
    expect([await s.picture(1, 0), await s.picture(2, 1)].sort()).toEqual([201, 410]);
  });
});
