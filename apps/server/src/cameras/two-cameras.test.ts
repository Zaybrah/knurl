/**
 * Two phones and a person in random games, checked against what was really thrown. Both phones see every dart, but
 * they make mistakes and drop out: takeouts that didn't happen, page reloads, server restarts, and stretches
 * offline. The person puts right what a false takeout did, takes out a dart that fell, and sometimes corrects one.
 *
 * Not played, because then a person has to put it right:
 * - a dart that someone takes out and taps in again: the next one close to it is taken for it;
 * - a visit that someone changed while no phone is online: what the phones saw is turned away;
 * - more than three things in one visit that aren't darts: a camera's list is full at six;
 * - a server restart after someone changed the visit: the server no longer knows about that change.
 */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { segmentAt, type Dart } from "@knurl/rules";
import { expect, it, vi } from "vitest";
import { Hub } from "../hub";
import { Store } from "../store";

type State = Extract<ServerMessage, { type: "state" }>;
interface Spot {
  x: number;
  y: number;
}
/** How far a reading is from the dart at most. Two readings of one dart can be twice that apart. */
const READ_MM = 2;
/** Closer than this, the readings of two darts can't be told apart. */
const APART_MM = 4 * READ_MM;
/** The game stores positions to 0.1 mm. */
const ROUNDED_MM = 0.1;

/**
 * What happens to the phones. "mistakes": one phone drops out, and often sees a takeout that didn't happen while it
 * is offline; the other one stays connected. "false dart": the second phone often keeps seeing a dart that isn't
 * there, so it doesn't see the darts come out. "no dart": both stay connected, and some of what they see was
 * never a dart. The person takes that out, and it stays in the board.
 */
type Mix = "connected" | "drops out" | "mistakes" | "false dart" | "no dart";
interface Wrong {
  /** A dart is in another player's visit, or a visit ended before its darts were taken out. */
  player: boolean;
  text: string;
}

function play(seed: number, mix: Mix): Wrong | null {
  let s = seed;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const between = (a: number, b: number) => a + random() * (b - a);
  const clock = { now: 1_000_000 };
  const wait = (a: number, b: number) => (clock.now += Math.round(between(a, b)));
  const log: string[] = [];

  const store = new Store(":memory:");
  const newHub = () => new Hub(store, { now: () => clock.now, burst: 1e9, roomBurst: 1e9 });
  let hub = newHub();
  const room = hub.createRoom();
  const join = (role: "remote" | "camera", got: (m: State) => void) => {
    const session = hub.open({ send: (m) => m.type === "state" && got(m as State), close: () => {} });
    session.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role }));
    return session;
  };
  let state!: State;
  const joinRemote = () => join("remote", (m) => (state = m));
  let remote = joinRemote();
  const person = (m: ClientMessageInput) => remote.message(JSON.stringify(m));
  person({ type: "game.start", config: { kind: "cricket", players: ["Ann", "Bob"] } });
  const turnNow = () => state.game!.summary.turnIndex;
  const scored = () => state.game!.turns.at(-1) as Partial<Spot>[];

  /** What was really thrown in the current turn, and in which turn that is. */
  let real: Spot[] = [];
  let turn = 0;
  let previous: Spot[] = [];
  /** What is in the board: also darts of a turn that someone ended by hand. */
  let board: Spot[] = [];
  /** What the server can know: a dart no phone has sent yet isn't in the score. */
  let sent = new Set<Spot>();
  let takeoutSent = true;
  /** Darts that fell out of the board in this visit. */
  let fallen: Spot[] = [];
  /** What is still in the board, and isn't a dart. */
  let logos = 0;
  let touched = false;

  let ops = 0;
  const phone = (name: string) => {
    let last!: State;
    let id = name;
    let visit = 0;
    let nth = 0;
    let queue: { message: object; done: () => void }[] | null = null;
    const connect = () => join("camera", (m) => (last = m));
    let session = connect();
    const post = (m: object, view: object, done: () => void) => {
      const op = `op${ops++}`;
      const { game, seq } = last;
      const at = { game: game!.id, turn: game!.summary.turnIndex, darts: (game!.turns.at(-1) as Spot[]).length };
      // Each one behind the one before it, as the page sends them.
      const before = (queue?.at(-1)?.message as { op: string } | undefined)?.op;
      const turns = (queue ?? []).filter((q) => "takeout" === (q.message as { type: string }).type).length;
      const message = {
        ...m,
        id: op,
        op,
        view: { id, visit, ...view, seq },
        expect: { ...at, turn: at.turn + turns, ...(before && { after: before }) },
      };
      if (queue) return void queue.push({ message, done });
      session.message(JSON.stringify(message));
      done();
    };
    const sees = (d: Spot) => {
      const [x, y] = [d.x + between(-1, 1) * READ_MM * 0.7, d.y + between(-1, 1) * READ_MM * 0.7];
      post({ type: "throw", source: "rig", dart: { segment: segmentAt(x, y), x, y } }, { dart: ++nth }, () =>
        sent.add(d),
      );
    };
    return {
      name,
      sees,
      isOnline: () => queue === null,
      /** Sent every few seconds, as the camera page does. */
      isWatching: () => {
        if (!queue) session.message(JSON.stringify({ type: "camera.status", status: "watching", view: id }));
      },
      takesOut: (isReal: boolean) => {
        post({ type: "takeout" }, {}, () => isReal && (takeoutSent = true));
        visit++;
        nth = 0;
      },
      drop: () => {
        session.close();
        queue = [];
      },
      comeBack: () => {
        session = connect();
        const waiting = queue ?? [];
        queue = null;
        for (const q of waiting) {
          clock.now += 5;
          session.message(JSON.stringify(q.message));
          q.done();
        }
      },
      /** The page starts again: it takes what is in the board for new. */
      reload: () => {
        session.close();
        session = connect();
        id = `${name}${ops++}`;
        visit = board.length ? 0 : 1;
        nth = 0;
        for (const d of board) {
          clock.now += 20;
          sees(d);
        }
      },
      rejoin: () => {
        if (!queue) session = connect();
      },
    };
  };
  const phones = [phone("a"), phone("b")];
  const canTouch = () => online().length > 0 && real.every((d) => sent.has(d)) && takeoutSent;
  const online = () => phones.filter((p) => p.isOnline());
  const shuffled = () => (random() < 0.5 ? phones : [...phones].reverse());

  /** Takes back what a false takeout did: the darts of the next player, and the Next itself. */
  const putRight = () => {
    for (let i = 0; i < 8 && (turnNow() > turn || scored().length > real.length); i++) {
      person({ type: "undo" });
      log.push("undo");
      touched = true;
    }
  };
  const isRight = () => {
    if (turnNow() !== turn || scored().length !== real.length) return false;
    const left = [...scored()];
    return real.every((d) => {
      const i = left.findIndex((r) => r.x === undefined || Math.hypot(r.x - d.x, r.y! - d.y) <= READ_MM + ROUNDED_MM);
      return i >= 0 && left.splice(i, 1);
    });
  };

  const centre = { x: between(-40, 40), y: between(-90, 40) };
  for (let step = 0; step < 40; step++) {
    wait(50, 3000);
    for (const p of phones) p.isWatching();
    const action = random();
    if (action < 0.45 && real.length < 3 && board.length === real.length + logos) {
      const d = { x: centre.x + between(-16, 16), y: centre.y + between(-16, 16) };
      if ([...board, ...fallen].some((o) => Math.hypot(o.x - d.x, o.y - d.y) < APART_MM)) continue;
      // Nobody throws two darts within a second.
      wait(1000, 1000);
      log.push(`dart ${d.x.toFixed()},${d.y.toFixed()}`);
      real.push(d);
      board.push(d);
      for (const p of shuffled()) {
        wait(100, 900);
        p.sees(d);
      }
    } else if (action < 0.6 && board.length > 0 && (real.length > 0 || logos === 0)) {
      // With nothing in the score there is nothing to take out: the turn goes on.
      log.push("takeout");
      previous = real;
      real = [];
      board = [];
      sent = new Set();
      turn++;
      fallen = [];
      logos = 0;
      touched = false;
      takeoutSent = false;
      for (const p of shuffled()) {
        wait(100, 1500);
        if (mix !== "false dart" || p.name === "a" || random() < 0.5) p.takesOut(true);
      }
      // Walking to the board and back takes longer than a takeout waits.
      for (let i = 0; i < 2; i++) {
        wait(2600, 3000);
        for (const p of phones) p.isWatching();
      }
    } else if (action < 0.7 && board.length > 0 && online().length) {
      const p = online()[random() < 0.5 ? 0 : online().length - 1]!;
      log.push(`${p.name}: false takeout`);
      p.takesOut(false);
      const soon = random() < 0.4;
      if (soon) putRight();
      wait(100, 800);
      for (const d of board) {
        p.sees(d);
        wait(20, 1500);
      }
      putRight();
    } else if (action < 0.76 && mix === "no dart" && real.length > 0 && logos < 3 && canTouch()) {
      const index = Math.floor(random() * real.length);
      real.splice(index, 1);
      logos++;
      log.push(`no dart: ${index + 1}`);
      touched = true;
      const was = { game: state.game!.id, darts: (state.game!.turns.at(-1) as Dart[]).map((x) => x.segment) };
      person({ type: "remove", turn, index, was });
    } else if (action < 0.76 && real.length > 1 && canTouch()) {
      log.push("a dart falls out: undo");
      fallen.push(real.pop()!);
      board.pop();
      touched = true;
      person({ type: "undo" });
    } else if (action < 0.8 && real.length > 0 && canTouch()) {
      log.push("correct");
      touched = true;
      const index = Math.floor(random() * real.length);
      person({ type: "correct", turn, index, dart: { segment: segmentAt(centre.x, centre.y) } });
    } else if (action < 0.85 && online().length) {
      const p = online()[0]!;
      log.push(`${p.name}: page reloaded`);
      p.reload();
      putRight();
    } else if (action < 0.88) {
      if (touched) continue;
      log.push("server restart");
      hub = newHub();
      remote = joinRemote();
      for (const p of phones) p.rejoin();
    } else if (mix === "drops out" || mix === "mistakes") {
      const p = phones[mix === "mistakes" || random() < 0.5 ? 0 : 1]!;
      if (touched && p.isOnline() && online().length === 1) continue;
      log.push(`${p.name}: ${p.isOnline() ? "offline" : "back"}`);
      if (p.isOnline()) p.drop();
      else p.comeBack();
    }
    const [first] = phones;
    if (mix === "mistakes" && first && !first.isOnline() && board.length > 0 && random() < 0.3) {
      log.push("a: false takeout, offline");
      first.takesOut(false);
      for (const d of board) first.sees(d);
    }
    // A complete visit that ends before its darts are out costs nobody anything.
    const endedEarly = real.length === 3 && turnNow() === turn + 1 && scored().length === 0;
    if (!endedEarly && takeoutSent && real.every((d) => sent.has(d)) && !isRight()) {
      const show = (ds: readonly Partial<Spot>[]) => ds.map((d) => `${d.x?.toFixed()},${d.y?.toFixed()}`).join(" ");
      const near = (ds: readonly Spot[], r: Partial<Spot>) =>
        ds.some((d) => r.x !== undefined && Math.hypot(r.x - d.x, r.y! - d.y) <= READ_MM + ROUNDED_MM);
      return {
        player: turnNow() !== turn || scored().some((r) => near(previous, r) && !near(real, r)),
        text: `${log.join("\n")}\nthrown: turn ${turn}: ${show(real)}\nscored: turn ${turnNow()}: ${show(scored())}`,
      };
    }
  }
  return null;
}

/** The games that differ from what was thrown, the shortest first. */
function wrongGames(games: number, mix: Mix): Wrong[] {
  const wrong: Wrong[] = [];
  for (let seed = 1; seed <= games; seed++) {
    const result = play(seed * 7919, mix);
    if (result) wrong.push({ ...result, text: `game ${seed}:\n${result.text}` });
  }
  return wrong.sort((a, b) => a.text.length - b.text.length);
}

// Each takes a few seconds, and longer than the usual 5 on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

it("two phones that stay connected score exactly what was thrown", () => {
  const wrong = wrongGames(1000, "connected");
  expect(wrong.length, wrong[0]?.text).toBe(0);
});

it("two phones never bring back what a person said isn't a dart, and lose no other dart by it", () => {
  const wrong = wrongGames(1000, "no dart");
  expect(wrong.length, wrong[0]?.text).toBe(0);
});

it("two phones that drop out now and then score what was thrown, but for a rare case", () => {
  // Known: a phone that is alone for a while counts its darts again when its page is reloaded, or the server
  // restarts, after a takeout that was undone. Someone takes the double back, and the next dart can be lost.
  const wrong = wrongGames(1000, "drops out");
  expect(wrong.length, wrong[0]?.text).toBeLessThan(6);
});

it("a phone that keeps seeing a dart that isn't there puts no dart or turn with the wrong player", () => {
  const wrong = wrongGames(1000, "false dart").filter((w) => w.player);
  expect(wrong.length, wrong[0]?.text).toBe(0);
});

it("a phone that sees false takeouts while it is offline hardly ever puts a dart or a turn with the wrong player", () => {
  // Without the caution for what is queued behind a refused report, it does so in two of three of these games. What
  // is left mostly has a server restart: then the server doesn't know that the other phone still sees the darts.
  const wrong = wrongGames(1000, "mistakes").filter((w) => w.player);
  expect(wrong.length, wrong[0]?.text).toBeLessThan(18);
});
