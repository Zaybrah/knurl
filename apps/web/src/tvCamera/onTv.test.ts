import type { ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onTvSign, onTvText } from "../components/OnTvSwitch";
import { OnTv, type OnTvState } from "./onTv";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("../errors", () => ({ reportError }));

let saved: Record<string, string> = {};
beforeEach(() => {
  saved = {};
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => saved[k] ?? null,
    setItem: (k: string, v: string) => void (saved[k] = v),
    removeItem: (k: string) => void delete saved[k],
  });
});

afterEach(() => void vi.useRealTimers());

function page(room = "ROOM1") {
  const onTv = new OnTv(room);
  onTv.camera(true, "ready");
  onTv.connected(() => undefined);
  const join = (me: string, video: boolean | undefined = true) =>
    onTv.received({ type: "welcome", clientId: me, ...(video && { video }) } as ServerMessage);
  /** Everyone in the room, and which camera is for the TV. */
  const members = (shows: string | null) =>
    onTv.received({
      type: "members",
      members: ["a", "a2", "b"].map((clientId) => ({
        ...{ clientId, role: "camera" },
        camera: { status: "watching", ...(clientId === shows && { video: true }) },
      })),
    });
  const now = () => {
    const { on, says, taken } = onTv.current();
    return [on && "on", says && "says", taken && "taken"].filter(Boolean).join(" ");
  };
  return { onTv, join, members, now };
}

it("takes the place of another camera when someone turns it on, and loses it in the same way", () => {
  const p = page();
  p.join("a");
  p.members("b");
  expect(p.now()).toBe("");
  p.onTv.turn(true);
  expect(p.now()).toBe("on says");
  // Not told yet: the other one still stands there.
  p.members("b");
  expect(p.now()).toBe("on says");
  p.members("a");
  expect(p.now()).toBe("on says");
  p.members("b");
  expect(p.now()).toBe("taken");
  p.onTv.turn(true);
  p.members("b");
  expect(p.now()).toBe("on says");
});

it("doesn't take its place back after a lost connection, and says nothing before it knows", () => {
  const p = page();
  p.join("a");
  p.members(null);
  p.onTv.turn(true);
  p.members("a");
  // It comes back as another device, while a second phone has turned it on.
  p.join("a2");
  expect(p.now()).toBe("on");
  p.members("b");
  expect(p.now()).toBe("taken");
  // Nobody took it: then it goes on.
  p.onTv.turn(true);
  p.members("a2");
  p.join("a");
  p.members(null);
  expect(p.now()).toBe("on says");
});

it("doesn't take it back after a reload either", () => {
  const before = page();
  before.join("a");
  before.members(null);
  before.onTv.turn(true);
  const p = page();
  expect(p.now()).toBe("on");
  p.join("a2");
  p.members("b");
  expect(p.now()).toBe("taken");
  expect(saved).toEqual({});
});

it("doesn't take its own old name for another camera", () => {
  const p = page();
  p.join("a");
  p.members(null);
  p.onTv.turn(true);
  p.members("a");
  // The Wi-Fi was gone for a moment, and the server still has the old one in its list.
  p.join("a2");
  p.members("a");
  expect(p.now()).toBe("on says");
  p.members("a2");
  p.members("b");
  expect(p.now()).toBe("taken");
});

it("knows its old name after a reload too", () => {
  const before = page();
  before.join("a");
  before.members(null);
  before.onTv.turn(true);
  before.members("a");
  before.join("a2");
  before.members("a2");
  const p = page();
  p.join("a3");
  p.members("a2");
  expect(p.now()).toBe("on says");
  p.members("b");
  expect(p.now()).toBe("taken");
});

it("is only on in the room where someone turned it on, and not in a page that comes back later", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const p = page();
  p.join("a");
  p.members(null);
  p.onTv.turn(true);
  expect(page("ROOM2").now()).toBe("");
  vi.advanceTimersByTime(60_000);
  expect(page().now()).toBe("on");
  vi.advanceTimersByTime(60_000);
  expect(page().now()).toBe("");
});

it("never keeps a message from the page when something goes wrong here", () => {
  const p = page();
  expect(() => p.onTv.received({ type: "members" } as unknown as ServerMessage)).not.toThrow();
  expect(reportError).toHaveBeenCalledOnce();
});

it("says on the picture what leaves the phone, and whether it can still start by itself", () => {
  const at = (tv: OnTvState["tv"], sends = false) => {
    const state = { available: true, on: true, says: true, taken: false, sends, tv };
    return [onTvSign(state), onTvText(state)?.slice(0, 13)];
  };
  expect(at({ is: "off" })).toEqual([null, undefined]);
  expect(at({ is: "waiting" })[0]).toBe("On TV during games");
  expect(at({ is: "connecting" })).toEqual(["On TV soon", "Connecting to"]);
  expect(at({ is: "connecting" }, true)).toEqual(["On TV", "Sending to th"]);
  for (const tv of [
    { is: "no-screen" },
    { is: "dropped" },
    ...(["no-board", "paused"] as const).map((why) => ({ is: "stopped", why })),
  ])
    expect(at(tv as OnTvState["tv"])[0]).toBe("On TV soon");
  const over = (["unreachable", "no-picture", "unsupported", "no-room"] as const).map((why) => ({ is: "failed", why }));
  for (const tv of [...over, { is: "given-up" }, { is: "stopped", why: "slow" }] as OnTvState["tv"][]) {
    expect(at(tv)[0]).toBe("Not on TV");
    // Never too late: the last pictures of a slow phone.
    expect(at(tv, true)[0]).toBe("On TV");
  }
});

it("says nothing on a server that doesn't do this", () => {
  const p = page();
  p.onTv.turn(true);
  p.join("a", false);
  p.members(null);
  expect([p.now(), p.onTv.current().available, p.onTv.current().tv]).toEqual(["on", false, { is: "off" }]);
});
