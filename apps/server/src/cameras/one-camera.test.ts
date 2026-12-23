/**
 * With one camera, scoring must stay as it was before cameras were merged: every report is a dart. The same
 * random games go through both ways of scoring. Only two differences are allowed: a dart someone tapped before
 * the camera reported it, and darts a camera sends again after its page was reloaded.
 */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { segmentAt, type Segment } from "@knurl/rules";
import { expect, it } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";

type State = Extract<ServerMessage, { type: "state" }>;
interface Spot {
  x: number;
  y: number;
}
/** The camera page sends `view`; an outside detector doesn't, and may not know positions. */
type Kind = "page" | "detector" | "segments only";

/**
 * A room with a phone and one camera. `merging: false` sends what the camera saw as if it was entered by hand,
 * which the server handles as it handled every camera before.
 */
function table(kind: Kind, merging: boolean, clock: { now: number }) {
  const store = new Store(":memory:");
  const newHub = () => new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9 });
  let hub = newHub();
  const room = hub.createRoom();
  const inbox: ServerMessage[] = [];
  const join = (role: "remote" | "camera") => {
    const session = hub.open({ send: (m) => role === "remote" && inbox.push(m as ServerMessage), close: () => {} });
    session.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role }));
    return session;
  };
  let phone = join("remote");
  let camera = join("camera");
  const send = (m: ClientMessageInput) => phone.message(JSON.stringify(m));
  send({ type: "game.start", config: { kind: "cricket", players: ["Ann", "Bob"] } });
  const game = () => inbox.filter((m): m is State => m.type === "state").at(-1)!.game!;
  const darts = () => game().turns.at(-1) as { segment: Segment }[];
  let ops = 0;
  const report = (m: object) => {
    const op = `op${ops++}`;
    const at = { game: game().id, turn: game().summary.turnIndex, darts: darts().length };
    camera.message(JSON.stringify({ ...m, id: op, op, expect: at }));
  };
  return {
    game,
    darts,
    send,
    sees: ({ x, y }: Spot, view: object) =>
      report({
        type: "throw",
        source: merging ? "rig" : "manual",
        dart: { segment: segmentAt(x, y), ...(kind !== "segments only" && { x, y, confidence: 0.8 }) },
        ...(merging && kind === "page" && { view }),
      }),
    takeout: (view: object) => {
      // The camera page never sent one for a visit without darts.
      if (kind === "page" && !merging && darts().length === 0) return;
      report({ type: "takeout", ...(merging && kind === "page" && { view }) });
    },
    reconnect: () => {
      camera.close();
      camera = join("camera");
    },
    restart: () => {
      hub = newHub();
      phone = join("remote");
      camera = join("camera");
    },
  };
}

function playBoth(kind: Kind, seed: number) {
  let s = seed;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const between = (a: number, b: number) => a + random() * (b - a);
  const clock = { now: 1_000_000 };
  const before = table(kind, false, clock);
  const now = table(kind, true, clock);
  const both = [before, now];
  const log: string[] = [];

  // What is really in the board, and what the camera has reported since it last saw an empty one.
  let board: Spot[] = [];
  let reported = new Set<Spot>();
  let view = { id: "k0", visit: 0 };
  let dart = 0;
  /** Darts of the current turn that were tapped: which one it is, and what the score has for it now. */
  let taps: { dart: Spot; index: number; segment: Segment; at?: Spot }[] = [];
  const centre = { x: between(-60, 60), y: between(-120, 60) };

  const same = () => JSON.stringify(before.game()) === JSON.stringify({ ...now.game(), id: before.game().id });
  const newTurn = (step: () => void) => {
    const turn = now.game().summary.turnIndex;
    step();
    if (now.game().summary.turnIndex !== turn) taps = [];
    taps = taps.filter((t) => t.index < now.darts().length);
  };
  /** The camera reports a dart. Returns why the two may differ now, or "same". */
  const sees = (d: Spot, again: boolean): "same" | "tapped" | "reloaded" | "wrong" => {
    clock.now += between(100, 4000);
    reported.add(d);
    dart++;
    const read = { x: d.x + between(-3, 3), y: d.y + between(-3, 3) };
    log.push(`camera ${segmentAt(read.x, read.y)} ${read.x.toFixed()},${read.y.toFixed()}`);
    for (const t of both) t.sees(read, { ...view, dart });
    if (same()) return "same";
    const segment = segmentAt(read.x, read.y);
    // The very dart that was tapped, or one the camera can't tell from it.
    const isTapped = taps.some(
      (t) =>
        t.dart === d ||
        (t.segment === segment &&
          (!t.at || kind === "segments only" || Math.hypot(t.at.x - read.x, t.at.y - read.y) <= 25)),
    );
    if (isTapped) return "tapped";
    return again ? "reloaded" : "wrong";
  };
  const takeout = () => {
    if (reported.size === 0) return;
    log.push("camera: takeout");
    newTurn(() => both.forEach((t) => t.takeout(view)));
    reported = new Set();
    view = { ...view, visit: view.visit + 1 };
    dart = 0;
  };
  const person = (m: ClientMessageInput, text: string) => {
    log.push(text);
    newTurn(() => both.forEach((t) => t.send(m)));
  };
  const seeAll = (again: boolean) => {
    for (const d of board) {
      const result = sees(d, again);
      if (result !== "same") return result;
    }
    return "same" as const;
  };

  for (let step = 0; step < 30; step++) {
    clock.now += between(200, 4000);
    // The camera page notices an empty board also before its first dart.
    if (board.length === 0 && view.visit === 0 && dart === 0) view = { ...view, visit: 1 };
    const action = random();
    let result: ReturnType<typeof sees> = "same";
    if (action < 0.45 && board.length < 3) {
      const d = { x: centre.x + between(-25, 25), y: centre.y + between(-25, 25) };
      board.push(d);
      if (random() < 0.12) {
        const segment = segmentAt(d.x, d.y);
        const index = now.darts().length;
        person({ type: "throw", dart: { segment, ...d } }, `tap ${segment}`);
        if (now.darts().length > index) taps.push({ dart: d, index, segment, at: d });
      }
      if (random() < 0.92) result = sees(d, false);
    } else if (action < 0.53) {
      person({ type: "undo" }, "undo");
    } else if (action < 0.58 && now.darts().length > 0) {
      const { turnIndex } = now.game().summary;
      const index = Math.floor(random() * now.darts().length);
      const to = segmentAt(centre.x + between(-25, 25), centre.y + between(-25, 25));
      person({ type: "correct", turn: turnIndex, index, dart: { segment: to } }, `correct ${index + 1} to ${to}`);
      taps = taps.map((t) => (t.index === index ? { dart: t.dart, index, segment: to } : t));
    } else if (action < 0.62) {
      person({ type: "takeout" }, "Next");
    } else if (action < 0.74) {
      board = [];
      takeout();
    } else if (action < 0.8) {
      // By mistake: the darts are still there, so the camera sees them again.
      takeout();
      if (random() < 0.5) for (let i = 0; i <= random() * 3; i++) person({ type: "undo" }, "undo");
      result = seeAll(false);
    } else if (action < 0.86 && board.length > 0) {
      log.push("a dart falls out");
      board.pop();
      if (board.length === 0) takeout();
      for (let i = 0; i <= random() * 2; i++) person({ type: "undo" }, "undo");
    } else if (action < 0.92) {
      log.push("reconnect");
      for (const t of both) t.reconnect();
    } else if (action < 0.96) {
      log.push("server restart");
      for (const t of both) t.restart();
    } else if (kind === "page") {
      log.push("page reloaded");
      view = { id: `k${step + 1}`, visit: 0 };
      dart = 0;
      reported = new Set();
      result = seeAll(true);
    }
    if (result === "same" && !same()) result = "wrong";
    if (result !== "same") return { result, log };
  }
  return { result: "same" as const, log };
}

it.each<Kind>(["page", "detector", "segments only"])("scores as before with one camera: %s", (kind) => {
  const count = { same: 0, tapped: 0, reloaded: 0, wrong: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const { result, log } = playBoth(kind, seed * 7919);
    if (result === "wrong") expect.fail(`game ${seed} differs after:\n${log.join("\n")}`);
    count[result]++;
  }
  // Most games are the same to the end, and both exceptions happen.
  expect(count.same).toBeGreaterThan(100);
  expect(count.tapped).toBeGreaterThan(100);
  if (kind === "page") expect(count.reloaded).toBeGreaterThan(50);
});
