import type { ClientMessageInput, Member, ServerMessage } from "@knurl/protocol";
import { beforeEach, expect, it, vi } from "vitest";
import { ForPhone } from "./forPhone";
import type { Trial } from "./trialType";
import { ComputerForPhone } from "./phone";

beforeEach(
  () => void vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }),
);

const NAME = "n".repeat(43);
const list = (counts?: Member["counts"]): ServerMessage => ({
  ...{ type: "members" },
  members: [{ clientId: "tv", role: "scoreboard", ...(counts && { counts }) }],
});
/** `fails`: so often the file can't be loaded. */
function start({ fails = 0 } = {}) {
  let loads = 0;
  const made: ComputerForPhone[] = [];
  const plays: unknown[] = [];
  const load = () => {
    if (++loads <= fails) return Promise.reject(new Error("offline"));
    const computerFor = (room: string) => {
      const computer = new ComputerForPhone({ room, asked: null, model: () => "m" });
      plays.push(vi.spyOn(computer, "playing"));
      made.push(computer);
      return computer;
    };
    return Promise.resolve({ computerFor } as unknown as Trial);
  };
  const phone = new ForPhone("ROOM22", () => undefined, load);
  return { phone, made, plays, loads: () => loads };
}
const settled = () => new Promise((done) => setTimeout(done));

it("loads nothing in a room without a computer that can look", async () => {
  const { phone, loads } = start();
  phone.received(list());
  phone.playing("g");
  await settled();
  expect(loads()).toBe(0);
  expect(phone.current()).toBeNull();
  expect(phone.look(true)).toBeUndefined();
});

it("loads it once there is one, which then knows all that happened before", async () => {
  const { phone, made, plays, loads } = start();
  const sent: ClientMessageInput[] = [];
  let changes = 0;
  phone.subscribe(() => changes++);
  phone.connected((m) => sent.push(m));
  phone.playing("g");
  phone.received(list({ number: 47, name: NAME }));
  // Meanwhile somebody else came in.
  phone.received(list({ number: 48, name: NAME }));
  await settled();
  expect(loads()).toBe(1);
  expect(phone.current()!.state.asks).toEqual({ name: NAME, number: 48 });
  expect(changes).toBeGreaterThan(0);
  expect(plays[0]).toHaveBeenCalledWith("g");
  made[0]!.answer(NAME, true);
  expect(sent).toEqual([{ type: "count.answer", name: NAME, yes: true }]);
  expect(phone.current()!.state.chosen?.number).toBe(48);
});

it("says that there is one that can, without a question", async () => {
  const { phone } = start();
  phone.received(list({}));
  await settled();
  expect(phone.current()!.state).toMatchObject({ canOffer: true, asks: null, offers: [] });
  phone.received(list());
  expect(phone.current()!.state.canOffer).toBe(false);
  // That one offers itself already.
  phone.received(list({ number: 47, name: NAME }));
  expect(phone.current()!.state.canOffer).toBe(false);
});

it("tries again with the next list when it couldn't be loaded", async () => {
  const { phone, loads } = start({ fails: 1 });
  phone.received(list({ number: 47, name: NAME }));
  await settled();
  expect(phone.current()).toBeNull();
  phone.received(list({ number: 47, name: NAME }));
  await settled();
  expect(loads()).toBe(2);
  expect(phone.current()!.state.asks?.number).toBe(47);
});

it("doesn't ask about the computer of the other home", async () => {
  const { phone, loads } = start();
  const at = (board: 1 | 2): ServerMessage => ({
    ...{ type: "members" },
    members: [
      { clientId: "me", role: "camera", board: 1 },
      { clientId: "tv", role: "scoreboard", board, counts: { number: 47, name: NAME } },
    ],
  });
  phone.received({ type: "welcome", protocol: 4, room: "ROOM22", clientId: "me", role: "camera" });
  phone.received(at(2));
  await settled();
  expect(loads()).toBe(0);
  phone.received(at(1));
  await settled();
  expect(phone.current()!.state.asks?.number).toBe(47);
  phone.received(at(2));
  expect(phone.current()!.state.asks).toBeNull();
});

it("doesn't ask on a guest's phone", async () => {
  const { phone, loads } = start();
  const members: Member[] = [
    { clientId: "me", role: "camera", guest: true },
    { clientId: "tv", role: "scoreboard", counts: { number: 47, name: NAME } },
  ];
  phone.received({ type: "welcome", protocol: 4, room: "ROOM22", clientId: "me", role: "camera" });
  phone.received({ type: "members", members });
  await settled();
  expect(loads()).toBe(0);
});

it("is loaded for a phone with a yes, also when that computer isn't there", async () => {
  vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify({ room: "ROOM22", name: NAME }) });
  const { phone } = start();
  phone.received(list());
  await settled();
  expect(phone.current()!.state.chosen).toEqual({ name: NAME, number: null });
});

it("makes nothing any more after the page is closed", async () => {
  const { phone, made } = start();
  phone.received(list({ number: 47, name: NAME }));
  phone.close();
  await settled();
  expect(made).toHaveLength(0);
});
