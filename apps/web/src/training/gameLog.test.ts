import type { DetectionResult } from "@knurl/detector-onnx";
import type { ServerMessage } from "@knurl/protocol";
import type { BoardPhone } from "@knurl/protocol/board-session";
import { cleanLog } from "@knurl/protocol/training-log";
import { expect, it } from "vitest";
import { GameLog } from "./gameLog";
import type { Waiting, WaitingLog } from "./outbox";

const seen = (segment?: string) =>
  ({
    ...{ boardFound: true, totalMs: 41.7, backend: "wasm", others: [] },
    calibration: [0, 1, 2, 3].map((i) => ({ x: 100 * i, y: 200, confidence: 0.9 })),
    darts: segment ? [{ boardX: 0, boardY: -102, segment, confidence: 0.9 }] : [],
  }) as unknown as DetectionResult;
const game = (id: string, seq: number, more: { finished?: boolean; darts?: string[] } = {}) =>
  ({
    ...{ type: "state", seq },
    game: {
      id,
      config: { kind: "x01", players: ["Ann", "Bob"] },
      summary: { turnIndex: 3, currentPlayer: 1, finished: more.finished ?? false },
      turns: [(more.darts ?? []).map((segment) => ({ segment }))],
    },
  }) as unknown as ServerMessage;

function phone() {
  const sent: WaitingLog[] = [];
  const says: boolean[] = [];
  const at = { now: 1000, takes: true, deletes: 7, device: null as BoardPhone | null };
  const outbox = {
    add: (w: Waiting) => (sent.push(w as WaitingLog), Promise.resolve()),
    takes: () => at.takes,
    deletes: () => at.deletes,
  };
  const log = new GameLog(
    "ROOM22",
    outbox,
    () => ({ version: "1a2b3c4" }),
    (on) => says.push(on),
    () => ++at.now,
    () => at.device,
  );
  log.allow(true);
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** The lines of each part: what they are, or the number of the state. */
  const parts = async () => {
    await settle();
    return sent.map(({ text }) => {
      // The server keeps all of it.
      expect(cleanLog(text)).toMatchObject({ leftOut: 0, text });
      return text
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { type: string; seq?: number })
        .map((l) => (l.type === "state" ? `state ${l.seq}` : l.type));
    });
  };
  const frame = (segment?: string) => log.frame(seen(segment), 1920, 1080);
  return { log, at, sent, says, parts, frame };
}

it("makes one log for each game: from how it stood to the state that says that it is over", async () => {
  const p = phone();
  p.frame();
  expect(p.says).toEqual([]);
  p.log.received(game("g1", 1));
  p.log.received(game("g1", 2, { darts: ["T20"] }));
  p.frame("T20");
  p.log.light({ light: 171.52, dark: 32.13, noise: 2.44 });
  p.log.received(game("g1", 3, { finished: true, darts: ["T20"] }));
  // Between two games there is nothing.
  p.frame();
  p.log.received(game("g2", 4));
  p.frame();
  p.log.received({ type: "state", seq: 5, game: null });
  p.frame();
  expect(await p.parts()).toEqual([
    ["start", "state 2", "camera", "board", "frame", "light", "state 3", "stop"],
    ["start", "state 4", "camera", "board", "frame", "stop"],
  ]);
  expect(p.sent.map((s) => s.log)).toEqual([
    { room: "ROOM22", game: "g1", deletes: 7 },
    { room: "ROOM22", game: "g2", deletes: 7 },
  ]);
  expect(p.sent[0]!.text).toContain('"version":"1a2b3c4"');
  expect(p.sent[0]!.text).toContain('"light":171.5,"dark":32.1,"noise":2.4');
  expect(p.sent.map((s) => s.text).join("")).not.toMatch(/Ann|Bob|ROOM22|g1|g2/);
  expect(p.says).toEqual([true, false, true, false]);
});

it("says once in each log what kind of phone it is, as soon as that is known", async () => {
  const p = phone();
  p.log.received(game("g1", 1));
  p.frame();
  p.at.device = { browser: "Chrome", system: "Windows", camera: { gave: { width: 1280, height: 960 } } };
  p.frame();
  p.frame();
  p.log.received(game("g2", 2));
  p.frame();
  p.frame();
  p.log.end();
  expect(await p.parts()).toEqual([
    ["start", "state 1", "camera", "board", "frame", "device", "frame", "frame", "stop"],
    ["start", "state 2", "device", "camera", "board", "frame", "frame", "stop"],
  ]);
  expect(p.sent[1]!.text).toContain('"system":"Windows","camera":{"gave":{"width":1280,"height":960}}');
});

it("sends a part every 5 seconds in the first 2 minutes of the page, and after that every 30", async () => {
  const p = phone();
  const opened = p.at.now;
  p.log.received(game("g1", 1));
  /** At which second each part was made. */
  const parts: number[] = [];
  for (let s = 0; s < 240; s++) {
    const before = p.sent.length;
    p.at.now = opened + 1000 * s;
    p.frame();
    await Promise.resolve();
    if (p.sent.length > before) parts.push(s);
  }
  const gaps = parts.map((s, i) => s - (parts[i - 1] ?? 0));
  const soon = parts.filter((s) => s < 120).length;
  expect(soon).toBeGreaterThanOrEqual(20);
  expect(Math.max(...gaps.slice(0, soon))).toBeLessThanOrEqual(6);
  expect(Math.min(...gaps.slice(soon + 1))).toBeGreaterThanOrEqual(29);
});

it("says in the first log that the last page ended without a goodbye", async () => {
  const lost = { after: 22_800, doing: "looking", looks: 190, ago: 600, soon: 1 } as const;
  const p = phone();
  p.log.lostPage(lost);
  p.log.received(game("g1", 1));
  p.frame();
  p.log.received(game("g2", 2));
  p.frame();
  p.log.end();
  // It heard of it during a game.
  const q = phone();
  q.log.received(game("g1", 1));
  q.frame();
  q.log.lostPage(lost);
  q.log.end();
  const types = async (x: typeof p) => (await x.parts()).map((part) => part.filter((t) => t === "lost").length);
  expect([await types(p), await types(q)]).toEqual([[1, 0], [1]]);
});

it("begins each log with the last check of the 20, which mostly was before the first game, but not after a delete", async () => {
  const p = phone();
  const check = (agrees: boolean) => p.log.twenty({ slant: 1, turned: [1], sure: [], agrees, counts: agrees });
  check(true);
  p.log.received(game("g1", 1));
  p.frame();
  p.log.received(game("g2", 2));
  p.frame();
  check(false);
  p.log.received(game("g3", 3));
  p.frame();
  p.log.end();
  await p.parts();
  const checks = p.sent.map(({ text }) =>
    [...text.matchAll(/"what":"check".*?"agrees":(\w+).*?(?:"ago":(\d+))?}/g)].map(([, agrees, ago]) => [
      agrees,
      !!ago,
    ]),
  );
  expect(checks).toEqual([
    [["true", true]],
    [
      ["true", true],
      ["false", false],
    ],
    [["false", true]],
  ]);
  p.log.discard();
  p.log.received(game("g4", 4));
  p.frame();
  p.log.end();
  expect((await p.parts()).at(-1)).not.toContain("twenty");
});

it("ends the log of a game when another one takes its place", async () => {
  const p = phone();
  p.log.received(game("g1", 1));
  p.frame();
  p.log.received(game("g2", 2));
  p.frame();
  p.log.end();
  // What was said about the other game isn't in the log of the first.
  expect(await p.parts()).toEqual([
    ["start", "state 1", "camera", "board", "frame", "stop"],
    ["start", "state 2", "camera", "board", "frame", "stop"],
  ]);
});

it("makes nothing without a yes, or when there is nowhere for it to go, and ends when that is taken back", async () => {
  const p = phone();
  p.log.allow(false);
  p.log.received(game("g1", 1));
  p.frame();
  p.log.allow(true);
  p.at.takes = false;
  p.frame();
  expect([p.says, await p.parts()]).toEqual([[], []]);
  p.at.takes = true;
  p.frame();
  p.log.allow(false);
  p.frame();
  expect(await p.parts()).toEqual([["start", "state 1", "camera", "board", "frame", "stop"]]);
});

it("sends a part every half a minute, or when it is large, and the rest when the page may close", async () => {
  const p = phone();
  p.at.now += 120_000;
  p.log.received(game("g1", 1));
  p.frame();
  p.at.now += 29_000;
  p.frame();
  expect(await p.parts()).toEqual([]);
  p.at.now += 1000;
  p.frame();
  expect(await p.parts()).toHaveLength(1);
  p.frame();
  p.log.store();
  expect((await p.parts())[1]).toEqual(["frame"]);
  for (let i = 0; i < 2000; i++) p.frame("T20");
  await p.parts();
  expect(p.sent.length).toBeGreaterThan(3);
  expect(Math.max(...p.sent.map((s) => s.text.length))).toBeLessThan(61_000);
});

it("sends nothing after a delete of what was collected before it, not even that it stopped", async () => {
  const p = phone();
  p.log.received(game("g1", 1));
  p.frame("T20");
  p.log.discard();
  expect(await p.parts()).toEqual([]);
  expect(p.says).toEqual([true, false]);
  // It goes on with what comes after that, and with the new number.
  p.at.deletes = 8;
  p.frame();
  p.log.end();
  expect(await p.parts()).toEqual([["start", "state 1", "camera", "board", "frame", "stop"]]);
  expect(p.sent[0]!.log.deletes).toBe(8);
});

it("also throws away a part that was being stored at that moment", async () => {
  const p = phone();
  p.log.received(game("g1", 1));
  p.frame();
  p.log.store();
  p.log.discard();
  expect(await p.parts()).toEqual([]);
  p.frame();
  p.log.end();
  p.log.discard();
  expect(await p.parts()).toEqual([]);
});

it("says at which board it is in a match between two homes, and leaves out what the other home throws", async () => {
  const p = phone();
  const m = game("g1", 1, { darts: ["T19"] }) as Extract<ServerMessage, { type: "state" }>;
  const match = { ...m, game: { ...m.game!, config: { ...m.game!.config, boards: [1, 2] } } } as ServerMessage;
  p.log.received({ type: "welcome", clientId: "c", board: 1 } as unknown as ServerMessage);
  p.log.received(match);
  p.frame();
  p.log.received(game("g2", 2));
  await p.parts();
  expect(p.sent[0]!.log).toEqual({ room: "ROOM22", atBoard: 1, game: "g1", deletes: 7 });
  expect(p.sent[0]!.text).toContain('"elsewhere":true');
  expect(p.sent[0]!.text).not.toContain("T19");

  // In a turn at its own board they are there.
  const own = phone();
  const ours = { ...m, game: { ...m.game!, config: { ...m.game!.config, boards: [2, 1] } } } as ServerMessage;
  own.log.received({ type: "welcome", clientId: "c", board: 1 } as unknown as ServerMessage);
  own.log.received(ours);
  own.frame();
  own.log.received(game("g2", 2));
  await own.parts();
  expect(own.sent[0]!.text).toContain("T19");
  expect(own.sent[0]!.text).not.toContain("elsewhere");
});
