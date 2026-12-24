import type { ServerMessage } from "@knurl/protocol";
import { beforeEach, expect, it, vi } from "vitest";
import { OnTv } from "./onTv";

let saved: Record<string, string> = {};
beforeEach(() => {
  saved = {};
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => saved[k] ?? null,
    setItem: (k: string, v: string) => void (saved[k] = v),
    removeItem: (k: string) => void delete saved[k],
  });
});

function page() {
  const onTv = new OnTv();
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

it("says nothing on a server that doesn't do this", () => {
  const p = page();
  p.onTv.turn(true);
  p.join("a", false);
  p.members(null);
  expect([p.now(), p.onTv.current().available, p.onTv.current().tv]).toEqual(["on", false, { is: "off" }]);
});
