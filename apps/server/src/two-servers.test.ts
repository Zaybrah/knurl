/** During an update the old server and the new one both run, with the same database, and devices move over one by one. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { dartsIn, type Dart, type Segment, type Turn } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { Hub } from "./hub";
import { Store } from "./store";

type State = Extract<ServerMessage, { type: "state" }>;

const text = (turns: readonly Turn[] | undefined) =>
  turns
    ?.map((t) => (Array.isArray(t) ? t.flatMap((d) => (d.auto ? [] : [d.segment])).join(" ") : `=${t.total}`))
    .join(" / ");

function setup() {
  const store = new Store(":memory:");
  const options = { burst: 1e9, roomBurst: 1e9 };
  const [old, next] = [new Hub(store, options), new Hub(store, options)] as const;
  const room = old.createRoom();
  let ops = 0;
  const join = (hub: Hub, role: "remote" | "scoreboard" | "camera" = "remote") => {
    const inbox: ServerMessage[] = [];
    const open = (to: Hub) => {
      const s = to.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
      s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role }));
      return s;
    };
    let session = open(hub);
    const state = () => inbox.filter((m): m is State => m.type === "state").at(-1)!;
    const at = () => {
      const { id, summary, turns } = state().game!;
      return { game: id, turn: summary.turnIndex, darts: dartsIn(turns.at(-1)!) };
    };
    const send = (m: ClientMessageInput) => session.message(JSON.stringify(m));
    const post = (m: object) => {
      const op = `op${ops++}`;
      const from = inbox.length;
      send({ ...m, id: op, op, expect: at() } as ClientMessageInput);
      const answers = inbox.slice(from);
      const error = answers.find((a) => a.type === "error");
      if (error?.type === "error") return error.code;
      return answers.some((a) => a.type === "state" && (a.cause?.command as { op?: string } | undefined)?.op === op)
        ? "applied"
        : "not applied";
    };
    return {
      send,
      state,
      shows: () => text(state().game?.turns),
      player: () => state().game!.summary.currentPlayer,
      tap: (dart: Dart | Segment) => post({ type: "throw", dart: typeof dart === "string" ? { segment: dart } : dart }),
      sees: (dart: Dart, visit: number) =>
        post({ type: "throw", source: "knurl-onnx", dart, view: { id: "cam", visit, seq: state().seq } }),
      seesOut: (visit: number) => post({ type: "takeout", view: { id: "cam", visit, seq: state().seq } }),
      next: () => post({ type: "takeout" }),
      move: (to: Hub) => {
        session.close();
        session = open(to);
      },
    };
  };
  const phone = join(old);
  phone.send({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 5001 } });
  return { store, old, next, join, phone, saved: () => text(store.currentGame(room)?.log.turns), room };
}

describe("while two servers run", () => {
  it("no dart is lost that came in on the old one after another screen had moved", () => {
    const { old, next, join, phone, saved } = setup();
    const tv = join(old, "scoreboard");
    phone.tap("T20");
    tv.move(next);
    for (const s of ["S5", "S1"] as const) expect(phone.tap(s)).toBe("applied");
    expect(phone.next()).toBe("applied");
    expect(saved()).toBe("T20 S5 S1 / ");
    phone.move(next);
    expect(phone.shows()).toBe("T20 S5 S1 / ");
    // The screen that was there already hears of it as well.
    expect(tv.shows()).toBe("T20 S5 S1 / ");
    expect(phone.tap("S20")).toBe("applied");
    expect(saved()).toBe("T20 S5 S1 / S20");
  });

  it("a dart for a game that went on elsewhere isn't saved, and its device gets the game as it is", () => {
    const { next, join, phone, saved } = setup();
    phone.tap("T20");
    const other = join(next);
    phone.tap("S5");
    expect(other.shows()).toBe("T20");
    expect(other.tap("S1")).toBe("game-moved");
    expect(saved()).toBe("T20 S5");
    expect(other.shows()).toBe("T20 S5");
    // Tapped again, by somebody who sees the right score now.
    expect(other.tap("S1")).toBe("applied");
    expect(saved()).toBe("T20 S5 S1");
  });

  it.each([
    ["an undo", { type: "undo" }],
    ["a correction", { type: "correct", turn: 0, index: 0, dart: { segment: "S1" } }],
    ["something that wasn't a dart", { type: "remove", turn: 0, index: 0 }],
    ["a Next without a place", { type: "takeout" }],
    ["the end of the game", { type: "game.abandon" }],
  ] as const)("nor is %s", (_what, command) => {
    const { next, join, phone, saved } = setup();
    phone.tap("T20");
    const other = join(next);
    phone.tap("S5");
    other.send(command);
    expect(saved()).toBe("T20 S5");
    expect(other.shows()).toBe("T20 S5");
  });

  it("a camera's dart is left out as well, never counted for a turn that it wasn't thrown in, and the next one counts", () => {
    const { old, next, join, phone, saved } = setup();
    const camera = join(old, "camera");
    camera.sees({ segment: "T20", x: 1, y: -102 }, 1);
    camera.move(next);
    phone.next();
    expect(camera.sees({ segment: "S5", x: -45, y: -125 }, 1)).toBe("game-moved");
    expect(saved()).toBe("T20 / ");
    expect(camera.sees({ segment: "S1", x: 45, y: -125 }, 2)).toBe("applied");
    expect(saved()).toBe("T20 / S1");
  });

  it("a new game on one of them is the game on both", () => {
    const { store, next, join, phone, saved, room } = setup();
    phone.tap("T20");
    const other = join(next);
    phone.send({ type: "game.start", config: { kind: "x01", players: ["Cas"], startScore: 501 } });
    phone.tap("S5");
    const { id } = phone.state().game!;
    expect(other.tap("S1")).toBe("game-moved");
    expect(other.state().game!.id).toBe(id);
    expect(saved()).toBe("S5");
    phone.send({ type: "game.abandon" });
    expect(other.tap("S1")).toBe("game-moved");
    expect(other.state().game).toBeNull();
    // Nobody's game is left behind as if it is still going on.
    other.send({ type: "game.start", config: { kind: "x01", players: ["Dirk"], startScore: 501 } });
    phone.send({ type: "game.start", config: { kind: "x01", players: ["Eva"], startScore: 501 } });
    expect(store.roomGames(room).filter((g) => g.status === "active")).toHaveLength(1);
  });

  it("a won match stays won", () => {
    const { old, next, join, phone, store, room } = setup();
    phone.send({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 100 } });
    const other = join(old);
    phone.tap("S20");
    other.move(next);
    for (const s of ["D20", "D20"] as const) expect(phone.tap(s)).toBe("applied");
    expect(other.tap("S5")).toBe("game-moved");
    expect(other.state().game!.summary).toMatchObject({ finished: true, winner: 0 });
    expect(store.currentGame(room)).toMatchObject({ status: "finished", winner: 0 });
  });

  it("a finished game stays as it is once the room has another one", () => {
    const { old, next, join, phone, store, saved, room } = setup();
    const config = { kind: "x01", players: ["Ann"], startScore: 40 } as const;
    phone.send({ type: "game.start", config: { ...config, players: [...config.players] } });
    phone.tap("D20");
    const first = phone.state().game!.id;
    const other = join(old);
    other.move(next);
    phone.send({ type: "game.start", config: { ...config, players: ["Bob"] } });
    phone.tap("S1");
    const { id } = phone.state().game!;
    other.send({ type: "undo" });
    expect(store.getGame(first)).toMatchObject({ status: "finished", log: { turns: [[{ segment: "D20" }]] } });
    expect(other.state().game!.id).toBe(id);
    // Who started it sees it after moving over, and a rematch of the first game doesn't push it away unseen.
    const behind = join(old);
    phone.move(next);
    expect(phone.state().game!.id).toBe(id);
    phone.tap("S2");
    behind.send({ type: "game.start", config: { ...config, players: ["Ann"] } });
    expect(store.currentGame(room)!.id).toBe(id);
    expect(behind.state().game!.id).toBe(id);
    expect(saved()).toBe("S1 S2");
  });

  it("an undo right after moving over takes back one dart", () => {
    const { old, next, join, phone, saved } = setup();
    phone.tap("T20");
    join(old).move(next);
    phone.tap("S5");
    phone.move(next);
    phone.send({ type: "undo" });
    expect(saved()).toBe("T20");
  });

  it("a camera that moves between the last dart and the takeout ends the right turn", () => {
    const { old, next, join, saved } = setup();
    const camera = join(old, "camera");
    camera.sees({ segment: "T20", x: 1, y: -102 }, 1);
    join(old, "scoreboard").move(next);
    camera.sees({ segment: "S5", x: -45, y: -125 }, 1);
    camera.sees({ segment: "S1", x: 45, y: -125 }, 1);
    camera.move(next);
    expect(camera.seesOut(1)).toBe("applied");
    expect(saved()).toBe("T20 S5 S1 / ");
    expect(camera.sees({ segment: "S20", x: 0, y: -130 }, 2)).toBe("applied");
    expect(saved()).toBe("T20 S5 S1 / S20");
  });

  it("nothing is sent twice when nothing changed", () => {
    const { old, join, phone } = setup();
    const tv = join(old, "scoreboard");
    const { seq } = tv.state();
    phone.move(old);
    expect(tv.state().seq).toBe(seq);
  });

  it(
    "no dart is lost, counted twice or given to another player, whenever the devices move",
    { timeout: 20_000 },
    () => {
      let [applied, refused, whileBoth] = [0, 0, 0];
      for (let update = 0; update < 100; update++) {
        let seed = update + 1;
        const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
        const { old, next, join, phone, store, room } = setup();
        const devices = [phone, join(old), join(old, "scoreboard")];
        const camera = join(old, "camera");
        const all = [...devices, camera];
        const moved = new Set<number>();
        let visit = 1;
        /** Where each accepted dart belongs, by its place on the board. */
        const right = new Map<string, number>();
        for (let step = 0; step < 60; step++) {
          const what = r();
          const who = Math.floor(r() * all.length);
          const device = all[who]!;
          // Each moves once, at its own moment. By step 50 the old server is gone.
          if ((step > 10 && what < 0.1) || step === 50) {
            for (const i of step === 50 ? [0, 1, 2, 3] : [who]) {
              if (!moved.has(i)) all[i]!.move(next);
              moved.add(i);
            }
          } else {
            const turn = device.state().game!.summary.turnIndex;
            if (device.state().game!.summary.turnClosed || what < 0.2) {
              const answer = device === camera ? camera.seesOut(visit) : device.next();
              if (device === camera || answer === "applied") visit++;
            } else {
              const n = right.size + refused + 1;
              const dart: Dart = {
                segment: "S1",
                x: (n % 20) * 18 - 171,
                y: Math.floor(n / 20) * 18 - 90 + (update % 10) / 10,
              };
              const answer = device === camera ? camera.sees(dart, visit) : device.tap(dart);
              if (answer === "applied") {
                right.set(`${dart.x} ${dart.y}`, turn);
                applied++;
                if (moved.size > 0 && moved.size < 4) whileBoth++;
              } else refused++;
            }
          }
          const now = new Map<string, number>();
          store.currentGame(room)!.log.turns.forEach((t, i) => {
            for (const d of t as Dart[]) {
              if (d.auto) continue;
              const place = `${d.x} ${d.y}`;
              expect(now.has(place), `update ${update}, step ${step}: ${place} twice`).toBe(false);
              now.set(place, i);
            }
          });
          expect(now, `update ${update}, step ${step}`).toEqual(right);
        }
        for (const d of all) expect(d.shows()).toBe(text(store.currentGame(room)!.log.turns));
      }
      // Otherwise this says nothing.
      expect({ applied: applied > 1500, whileBoth: whileBoth > 150, refused: refused > 40 }).toEqual({
        ...{ applied: true, whileBoth: true, refused: true },
      });
    },
  );
});
