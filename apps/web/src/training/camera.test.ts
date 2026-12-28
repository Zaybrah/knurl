import { CALIBRATION_MM } from "@knurl/detector-onnx";
import type { ServerMessage } from "@knurl/protocol";
import { TrainingPictureSchema } from "@knurl/protocol/training";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedByPerson, TrainingCamera } from "./camera";
import type { Look } from "./chooser";
import type { WaitingPicture } from "./outbox";

type Made = (blob: Blob | null) => void;
/** Pictures that the browser is still making. */
let making: Made[];
let drawn: number[][];
/** Hears of each frame that is drawn, and of the last one in a canvas that becomes a picture. */
let watch: (frame: unknown) => void;
beforeEach(() => {
  [making, drawn, watch] = [[], [], () => undefined];
  vi.stubGlobal("document", {
    createElement: () => {
      let last: unknown;
      return {
        ...{ width: 0, height: 0 },
        getContext: () => ({
          drawImage: (frame: unknown, ...where: number[]) => {
            watch((last = frame));
            drawn.push(where);
          },
          getImageData: () => ({ data: new Uint8ClampedArray(32 * 32 * 4) }),
          canvas: {},
        }),
        toBlob: (made: Made) => {
          watch(last);
          making.push(made);
        },
      };
    },
  });
  vi.useFakeTimers({ toFake: ["performance", "Date"] });
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const frame = {} as CanvasImageSource;
const place = () => ({ game: "g1", turn: 4, darts: 0, segments: [] });
const look = (darts = 0, boardFound = true): Look => ({
  boardFound,
  calibration: CALIBRATION_MM.map((p) => ({ x: 960 + 1.2 * p.x, y: 540 + 1.2 * p.y, confidence: 0.9 })),
  darts: Array.from({ length: darts }, () => ({ x: 960, y: 540, segment: "DB" as const, confidence: 0.8 })),
  frame: { width: 1920, height: 1080 },
});

const pong: ServerMessage = { type: "pong" };
/** Someone presses Undo. */
const change = {
  ...{ type: "state", seq: 1, game: { id: "g1", config: {}, summary: { turnIndex: 4 } } },
  cause: { command: { type: "undo" }, by: { role: "remote", clientId: "c" } },
} as unknown as ServerMessage;

/** `sawEmpty`: it has seen the board without darts, so it knows which dart is the first. */
function start(can = true, sawEmpty = true) {
  const takes = { now: can };
  const added: WaitingPicture[] = [];
  const failures: unknown[] = [];
  const known = { deletes: 0 };
  const outbox = {
    ...{ takes: () => takes.now, deletes: () => known.deletes },
    add: (p: WaitingPicture) => Promise.resolve(void added.push(p)),
  };
  const camera = new TrainingCamera("ROOM22", outbox, (e) => failures.push(e));
  camera.allow(true);
  const looks = (n: number, l: Look, f: CanvasImageSource | null = frame) => {
    for (let i = 0; i < n; i++) {
      vi.advanceTimersByTime(100);
      camera.look(l, f, place);
    }
  };
  if (sawEmpty) looks(3, look());
  /** The pictures are ready, and the server says something. */
  const finish = async (heard = true) => {
    if (heard) camera.received(pong);
    for (const made of making.splice(0)) made(new Blob([Uint8Array.from([1, 2, 3])]));
    await new Promise((r) => setImmediate(r));
  };
  return { camera, added, failures, looks, finish, known, takes };
}

describe("making a picture", () => {
  it("sends what the server takes, with the points in the picture's own pixels", async () => {
    const s = start();
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.failures).toEqual([]);
    const { info, at } = s.added[0]!;
    expect(at).toBe(Date.now());
    expect(TrainingPictureSchema.parse({ ...info, age: 0 })).toMatchObject({ room: "ROOM22", why: "dart", dart: 1 });
    // The bull is in the middle of the square around the board, and so is the dart in it.
    const [x, y, size, , , , side] = drawn[0]!;
    expect([x! + size! / 2, y! + size! / 2]).toEqual([expect.closeTo(960, 3), expect.closeTo(540, 3)]);
    expect(info.tips[0]).toMatchObject({ x: expect.closeTo(side! / 2, 0) as number, segment: "DB" });
  });

  it("sends every picture of the whole view without points, also when someone changed the score", async () => {
    const s = start();
    s.camera.received(change);
    // Points that the model wasn't sure of are no points.
    s.looks(35, look(2, false));
    await s.finish();
    expect(s.added.map((p) => p.info)).toMatchObject([{ why: "person", board: null, tips: [], turn: 4 }]);
    expect(drawn.at(-1)!.slice(0, 3)).toEqual([420, 0, 1080]);
  });

  it("says at which board it is, in a match between two homes", async () => {
    const s = start();
    s.camera.received({ type: "welcome", clientId: "c", board: 2 } as unknown as ServerMessage);
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(TrainingPictureSchema.parse({ ...s.added[0]!.info, age: 0 })).toMatchObject({ room: "ROOM22", atBoard: 2 });
  });

  it("throws away one that was still being made when saving was turned off, also when it is on again", async () => {
    const s = start();
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    expect(making).toHaveLength(1);
    s.camera.received(pong);
    s.camera.discard();
    s.looks(1, look(2));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.added.map((p) => p.info.dart)).toEqual([2]);
  });

  it("says how many deletes the phone knew of when it was made, not when the file was ready", async () => {
    const s = start();
    s.known.deletes = 3;
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.known.deletes = 4;
    await s.finish();
    expect(s.added[0]!.info.deletes).toBe(3);
  });

  it("gives the last picture with all darts the number from when it was drawn, not from when they came out", async () => {
    const s = start();
    s.known.deletes = 3;
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.looks(40, look(1));
    // Someone deletes everything. The darts are still in the board.
    s.known.deletes = 4;
    s.camera.event({ type: "takeout" });
    await s.finish();
    expect(s.added.map(({ info }) => [info.why, info.deletes])).toEqual([
      ["dart", 3],
      ["out", 3],
    ]);
  });

  it("starts afresh after a time in which nothing was taken", async () => {
    const s = start();
    s.looks(4, look());
    s.takes.now = false;
    // The board moves and darts are counted, and none of it is looked at.
    s.looks(5, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.takes.now = true;
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.looks(10, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.added).toEqual([]);
    // Once the board was empty, everything is known again.
    s.looks(5, look());
    s.looks(3, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.added.map(({ info }) => [info.why, info.dart])).toEqual([["dart", 1]]);
  });

  it("makes nothing while it isn't allowed, also not of what is seen before the next look", async () => {
    const s = start();
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.looks(15, look(1));
    await s.finish();
    expect(s.added).toHaveLength(1);
    s.camera.allow(false);
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.camera.event({ type: "takeout" });
    s.looks(200, look(0, false));
    await s.finish();
    expect(s.added).toHaveLength(1);
    s.camera.allow(true);
    s.looks(200, look(0, false));
    await s.finish();
    expect(s.added.slice(1).map(({ info }) => [info.why, info.board])).toEqual([["no-board", null]]);
  });

  it("still takes what someone changed before everyone was told, but only once they are", async () => {
    const s = start();
    s.camera.allow(false);
    s.camera.received(change);
    s.looks(10, look(1));
    await s.finish();
    expect(drawn).toEqual([]);
    s.camera.allow(true);
    s.looks(3, look(1));
    await s.finish();
    expect(s.added.map(({ info }) => [info.why, info.turn])).toEqual([["person", 4]]);
    // Not when that takes too long.
    s.camera.allow(false);
    s.camera.received(change);
    s.looks(101, look(1));
    s.camera.allow(true);
    s.looks(5, look(1));
    await s.finish();
    expect(s.added).toHaveLength(1);
  });

  it("follows the darts until everyone is told, and then takes one of that moment", async () => {
    const s = start();
    s.camera.allow(false, true);
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.looks(20, look(1));
    await s.finish();
    expect(drawn).toEqual([]);
    s.camera.allow(true);
    s.looks(2, look(1));
    await s.finish();
    expect(s.added.map(({ info, at }) => [info.why, info.dart, at])).toEqual([["dart", 1, Date.now()]]);
    // It still knows of that one when the room is told again.
    s.camera.allow(false, true);
    s.looks(3, look(2));
    s.camera.allow(true);
    s.looks(3, look(2));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.added.slice(1).map(({ info }) => [info.why, info.dart])).toEqual([["dart", 2]]);
    // Not when there is nowhere to go with it: then it stops looking, as before.
    s.camera.allow(false, true);
    s.takes.now = false;
    s.looks(4, look(2));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.takes.now = true;
    s.camera.allow(true);
    s.looks(20, look(2));
    await s.finish();
    expect(s.added).toHaveLength(2);
  });

  it("never draws or sends anything from before everyone was told, whatever happens", () => {
    let seed = 1;
    const chance = (p: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647 < p;
    };
    let made = 0;
    for (let evening = 0; evening < 150; evening++) {
      const s = start();
      /** "told", or a number that goes up each time that it begins again. */
      const now = { told: true, times: 0 };
      const allow = () => {
        const told = chance(0.5);
        if (told && !now.told) now.times++;
        now.told = told;
        s.camera.allow(told, !told && chance(0.7));
      };
      watch = (frame) => {
        // Seen while everyone was told, and not before they were told again.
        expect([now.told, frame]).toEqual([true, { told: true, times: now.times }]);
        made++;
      };
      let turn = 0;
      let darts = 0;
      let found = true;
      for (let i = 0; i < 250; i++) {
        const frame = { ...now } as unknown as CanvasImageSource;
        // The model takes a while to look at it, and the news can come at any moment.
        if (chance(0.04)) allow();
        vi.advanceTimersByTime(chance(0.1) ? 1500 : 100);
        if (chance(0.03)) found = !found;
        // It is in the picture before it counts.
        const lands = found && darts < 3 && chance(0.15);
        if (lands) darts++;
        s.camera.look(look(darts, found), frame, () => ({ game: "g1", turn, darts, segments: [] }));
        if (chance(0.04)) allow();
        if (lands) s.camera.event({ type: "dart", dart: { segment: "DB" } });
        else if (chance(0.05)) {
          darts = 0;
          s.camera.event({ type: "takeout" });
          turn++;
        }
        if (chance(0.03)) s.camera.received(change);
      }
      expect(s.failures).toEqual([]);
    }
    expect(made).toBeGreaterThan(1000);
  });

  it("only sends one when the server is heard after it, and everyone is still told", async () => {
    const s = start();
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish(false);
    expect(s.added).toEqual([]);
    await s.finish();
    expect(s.added.map(({ info }) => info.dart)).toEqual([1]);
    // The next one was made while this phone was already gone for the room.
    s.looks(1, look(2));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    expect(making).toHaveLength(1);
    await s.finish(false);
    s.camera.allow(false);
    s.camera.received(pong);
    s.camera.allow(true);
    await s.finish();
    expect(s.added).toHaveLength(1);
  });

  it("trusts the first dart when all it missed was looks at a board without one", async () => {
    const s = start();
    s.camera.allow(false);
    s.looks(3, look());
    s.camera.allow(true);
    s.looks(3, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.added.map(({ info }) => info.dart)).toEqual([1]);
    // Now there is one in the board, and the next can be from anyone.
    s.camera.allow(false);
    s.camera.allow(true);
    s.looks(3, look(2));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    await s.finish();
    expect(s.added).toHaveLength(1);
  });

  it("still sends one that was being made when the camera stopped", async () => {
    const s = start();
    s.looks(4, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    s.camera.release();
    await s.finish();
    expect(s.added).toHaveLength(1);
  });

  it("makes nothing when it has nowhere to go, or when there is no frame", () => {
    const full = start(false);
    full.looks(10, look());
    const without = start();
    without.looks(10, look(), null);
    expect(drawn).toEqual([]);
  });

  it("keeps an error to itself", async () => {
    const s = start(true, false);
    const broken = { ...look(), calibration: null as unknown as Look["calibration"] };
    expect(() => s.looks(3, broken)).not.toThrow();
    // The first look has nothing to be compared with.
    expect(s.failures).toHaveLength(2);
    // One bad look doesn't spoil those after it.
    s.looks(1, look());
    s.looks(5, look(1));
    s.camera.event({ type: "dart", dart: { segment: "DB" } });
    expect(s.failures).toHaveLength(3);
    expect(making).toHaveLength(1);
    making.splice(0)[0]!(null);
    await s.finish();
    expect(s.failures).toHaveLength(4);
    expect(s.added).toEqual([]);
  });
});

describe("who changed the score", () => {
  const state = (
    command: object,
    role = "remote",
    game: object | null = { id: "g1", config: {}, summary: { turnIndex: 4 } },
  ) => ({ type: "state", seq: 1, game, cause: { command, by: { role, clientId: "c" } } }) as unknown as ServerMessage;

  it("knows a person's change of the visit that is being played", () => {
    for (const command of [
      { type: "throw", source: "manual" },
      { type: "visit" },
      { type: "undo" },
      { type: "correct", turn: 4 },
    ])
      expect(changedByPerson(state(command)), command.type).toEqual({ game: "g1", turn: 4 });
    // Tapped on the page of a camera.
    expect(changedByPerson(state({ type: "throw", source: "manual" }, "camera"))).not.toBeNull();
    expect(changedByPerson(state({ type: "correct", turn: 4, source: "manual" }, "camera"))).not.toBeNull();
  });

  it("only hears of a change at its own board, in a turn there", () => {
    const at = (by: number, currentPlayer: number) => {
      const m = state({ type: "undo" }) as Extract<ServerMessage, { type: "state" }>;
      const game = { ...m.game!, config: { boards: [1, 2] }, summary: { turnIndex: 4, currentPlayer } };
      return { ...m, game, cause: { ...m.cause!, by: { ...m.cause!.by, board: by } } } as unknown as ServerMessage;
    };
    expect(changedByPerson(at(1, 0), 1)).toEqual({ game: "g1", turn: 4 });
    // The other home did it, or is up.
    for (const m of [at(2, 0), at(1, 1), at(2, 1)]) expect(changedByPerson(m, 1)).toBeNull();
  });

  it("isn't misled by a camera, an earlier visit, or something else", () => {
    for (const m of [
      state({ type: "throw", source: "knurl-onnx" }, "camera"),
      state({ type: "correct", turn: 4 }, "camera"),
      state({ type: "correct", turn: 3 }),
      state({ type: "takeout" }),
      state({ type: "game.start" }),
      state({ type: "undo" }, "remote", null),
      { type: "state", seq: 1, game: { id: "g1", config: {}, summary: { turnIndex: 4 } } } as unknown as ServerMessage,
      { type: "pong" } as ServerMessage,
    ])
      expect(changedByPerson(m)).toBeNull();
  });
});
