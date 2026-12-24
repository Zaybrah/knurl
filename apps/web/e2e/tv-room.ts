import { expect, type Page } from "@playwright/test";
import { apiRoom, handled } from "./helpers";

/** A TV in a new room, and a camera that says what the test tells it to. The TV itself starts games and taps darts. */
export async function room(tv: Page) {
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  await tv.evaluate(async (name) => {
    const open = async (role: string) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room: name, role }));
      return ws;
    };
    const sockets = { camera: await open("camera"), hand: await open("scoreboard") };
    const page = { sockets, game: { id: "", turn: 0, darts: 0 } };
    sockets.hand.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as {
        type: string;
        game?: { id: string; summary: { turnIndex: number }; turns: unknown[][] };
      };
      if (m.type !== "state" || !m.game) return;
      page.game = { id: m.game.id, turn: m.game.summary.turnIndex, darts: m.game.turns.at(-1)!.length };
    });
    Object.assign(window, page);
    Object.defineProperty(window, "game", { get: () => page.game });
  }, code);
  const hand = (m: object) => handled(tv, "hand", m);
  const now = () =>
    tv.evaluate(() => (window as unknown as { game: { id: string; turn: number; darts: number } }).game);
  return {
    code,
    hand,
    start: async (config: object, ...darts: string[]) => {
      const { id } = await now();
      await hand({ type: "game.start", config });
      await expect.poll(async () => (await now()).id).not.toBe(id);
      for (const segment of darts) await hand({ type: "throw", dart: { segment } });
      await expect.poll(async () => (await now()).darts).toBe(darts.length);
    },
    ask: async (on = true) => {
      const says = (more: object) => ({ type: "camera.status", status: "watching", ...more });
      // First that it no longer asks about what was there before.
      for (const more of on ? [{}, { asksDartsOut: true }] : [{}]) await handled(tv, "camera", says(more));
      // It repeats that, as the camera page does: in a room as busy as this one the first can be left for later.
      await tv.evaluate(
        (text) => {
          const w = window as unknown as { sockets: { camera: WebSocket }; repeats?: ReturnType<typeof setInterval> };
          clearInterval(w.repeats);
          w.repeats = setInterval(() => w.sockets.camera.send(text), 1000);
        },
        JSON.stringify(says(on ? { asksDartsOut: true } : {})),
      );
    },
  };
}
