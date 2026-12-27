/** A match from two homes, for tests: Ann's home at board 1 and Bob's at board 2. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { dartsIn, gameState, segmentAt } from "@knurl/rules";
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
  const clock = { now: 1_000_000 };
  const store = new Store(":memory:");
  const matches = {
    boards: () => BOARDS,
    boardOf: (_room: string, key: string) => (key === KEYS[1] ? 1 : key === KEYS[2] ? 2 : undefined),
  };
  const hub = new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9, matches, ...options });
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
      const answer = inbox.slice(from).find((a) => a.type === "ack" || a.type === "error");
      return answer?.type === "ack" ? (answer.result ?? "waits") : answer?.type === "error" ? answer.code : "changed";
    };
    const errors = () => inbox.filter((m) => m.type === "error");
    return { inbox, send, state, expected, queue, errors, next: () => queue({ type: "takeout" }) };
  };
  const [ann, bob] = [join("remote", 1), join("remote", 2)];
  ann.send({ type: "game.start", config, follows: null });
  const camera = (board: 1 | 2 | undefined, id: string) => {
    const c = join("camera", board);
    c.send({ type: "camera.status", status: "watching", view: id });
    let [visit, dart] = [1, 0];
    const view = () => ({ id, visit, seq: c.state().seq });
    return {
      ...c,
      watches: (more: object = {}) => c.send({ type: "camera.status", status: "watching", view: id, ...more }),
      /** `at`: the game when it saw that, when that isn't now. */
      sees: (x: number, y: number, at = c.expected()) =>
        c.queue(
          {
            ...{ type: "throw", source: "m", dart: { segment: segmentAt(x, y), x, y } },
            view: { ...view(), dart: ++dart },
          },
          at,
        ),
      seesOut: (at = c.expected()) => {
        const answer = c.queue({ type: "takeout", view: view() }, at);
        [visit, dart] = [visit + 1, 0];
        return answer;
      },
      /** Its next dart is of a new visit: what is in the board is old. */
      newVisit: () => void ([visit, dart] = [visit + 1, 0]),
      /** Only the old darts come out, of the visit before. */
      seesOldOut: () => c.queue({ type: "takeout", view: { ...view(), visit: visit - 1 } }),
    };
  };
  const log = () => store.currentGame(room)!.log;
  return {
    ...{ clock, hub, room, ann, bob, join, camera, log },
    turns: () =>
      log().turns.map((t) => (Array.isArray(t) ? t.flatMap((d) => (d.auto ? [] : [d.segment])).join(" ") : "total")),
    up: () => log().config.players[gameState(log()).currentPlayer],
  };
}
