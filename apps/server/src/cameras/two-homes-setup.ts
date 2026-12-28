/** A match from two homes, for tests: Ann's home at board 1 and Bob's at board 2. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { dartsIn, gameState, segmentAt } from "@knurl/rules";
import { vi } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";

type State = Extract<ServerMessage, { type: "state" }>;
type Config = Extract<ClientMessageInput, { type: "game.start" }>["config"];
const KEYS = ["", "key-of-board-one-1", "key-of-board-two-2"] as const;
const BOARDS = [
  { board: 1, name: "Ann's board" },
  { board: 2, name: "Bob's board" },
];
export const x01 = (boards: number[], startScore = 9999): Config => ({
  ...{ kind: "x01", players: ["Ann", "Bob", "Cas", "Dan"].slice(0, boards.length), startScore, boards },
});

export function twoHomes(config: Config, options: ConstructorParameters<typeof Hub>[1] = {}) {
  let real = 1_000_000;
  const clock = {
    get now() {
      return vi.isFakeTimers() ? Date.now() : real;
    },
    /** Timers go off on the way there, when they aren't real. */
    set now(to: number) {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(to - Date.now());
      else real = to;
    },
  };
  const store = new Store(":memory:");
  const matches = {
    boards: () => BOARDS,
    boardOf: (_room: string, key: string) => (key === KEYS[1] ? 1 : key === KEYS[2] ? 2 : undefined),
    ...{
      addKey: () => null,
      letIn: () => null,
      guest: () => undefined,
      isWhose: () => "theirs" as const,
      guestIs: () => undefined,
      accept: () => false,
      takeOut: () => false,
      awayAt: () => null,
      isAtHome: () => false,
      waitingAt: () => null,
      homeOf: () => null,
      goesHome: () => false,
      seen: () => undefined,
      isClosed: () => false,
    },
  };
  const start = () => new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9, matches, ...options });
  let hub = start();
  const room = hub.createRoom();
  let ops = 0;
  const join = (role: "remote" | "camera" | "scoreboard", board?: 1 | 2) => {
    const inbox: ServerMessage[] = [];
    const s = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
    const send = (m: object) => s.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room, role, ...(board && { key: KEYS[board] }) });
    const state = () => inbox.filter((m): m is State => m.type === "state").at(-1)!;
    const expected = () => {
      const { id, summary, turns } = state().game!;
      return { game: id, turn: summary.turnIndex, darts: dartsIn(turns.at(-1)!) };
    };
    /** As the web app sends it. Returns the answer. */
    const queue = (m: object, expect = expected()) => {
      const op = `op${ops++}`;
      const from = inbox.length;
      send({ ...m, id: op, op, expect });
      const news = inbox.slice(from);
      for (const m of news) {
        if (m.type === "ack" && m.op === op) return m.result ?? "waits";
        if (m.type === "error" && m.id === op) return m.code;
        const cause = m.type === "state" ? m.cause?.command : undefined;
        if (cause && "op" in cause && cause.op === op) return "changed";
      }
      // No answer yet: see HeldCommand.
      return "waits for its turn";
    };
    const errors = () => inbox.filter((m) => m.type === "error");
    return {
      inbox,
      send,
      state,
      expected,
      queue,
      errors,
      leave: () => s.close(),
      next: () => queue({ type: "takeout" }),
    };
  };
  const [ann, bob] = [join("remote", 1), join("remote", 2)];
  ann.send({ type: "game.start", config, follows: null });
  const camera = (board: 1 | 2 | undefined, id: string) => {
    const c = join("camera", board);
    c.send({ type: "camera.status", status: "watching", view: id });
    let [visit, dart] = [1, 0];
    /** The turn of its last dart, until the board is empty. */
    let turn = -1;
    const view = () => ({ id, visit, seq: c.state().seq });
    /** As the page: the turn of these darts is over, because a person ended it or its time was over. */
    const takeout = (of: number, at: ReturnType<typeof c.expected>) => {
      const over = turn >= 0 && turn < at.turn;
      turn = -1;
      return c.queue({ type: "takeout", view: { ...view(), visit: of, ...(over && { over }) } }, at);
    };
    return {
      ...c,
      watches: (more: object = {}) => c.send({ type: "camera.status", status: "watching", view: id, ...more }),
      /** `at`: the game when it saw that, when that isn't now. */
      sees: (x: number, y: number, at = c.expected()) => {
        const answer = c.queue(
          {
            ...{ type: "throw", source: "m", dart: { segment: segmentAt(x, y), x, y } },
            view: { ...view(), dart: ++dart },
          },
          at,
        );
        // The page knows from `held` for which turn it is.
        turn = answer === "waits for its turn" ? c.state().held!.turn : at.turn;
        return answer;
      },
      seesOut: (at = c.expected()) => {
        const answer = takeout(visit, at);
        [visit, dart] = [visit + 1, 0];
        return answer;
      },
      /** Its next dart is of a new visit: what is in the board is old. */
      newVisit: () => void ([visit, dart] = [visit + 1, 0]),
      /** Only the old darts come out, of the visit before. */
      seesOldOut: () => takeout(visit - 1, c.expected()),
    };
  };
  const log = () => store.currentGame(room)!.log;
  return {
    ...{ clock, hub, room, ann, bob, join, camera, log },
    /** Who joins from now on comes to a new server. Who was there stays on the old one. */
    restart: () => void (hub = start()),
    breakStore: () => store.close(),
    turns: () =>
      log().turns.map((t) => (Array.isArray(t) ? t.flatMap((d) => (d.auto ? [] : [d.segment])).join(" ") : "total")),
    up: () => log().config.players[gameState(log()).currentPlayer],
  };
}
