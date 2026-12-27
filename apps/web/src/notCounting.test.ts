import type { Member } from "@knurl/protocol";
import { expect, it } from "vitest";
import { asksAboutBoard, noneCounts, tapOnRemote, tapOnTv } from "./notCounting";

const camera = (status: NonNullable<Member["camera"]>["status"], more: object = {}): Member => ({
  ...{ clientId: `${status}${JSON.stringify(more)}`, role: "camera", camera: { status, ...more } },
});
const tapping: Member = { clientId: "t", role: "camera" };
const remote: Member = { clientId: "r", role: "remote" };
const none = (...members: Member[]) => noneCounts([...members, tapping, remote], (m) => m.camera?.status, 3);

it("knows when a camera should count and none does", () => {
  expect(none(camera("starting"))).toBe(true);
  expect(none(camera("starting", { doubtsTwenty: true }))).toBe(true);
  expect(none(camera("starting"), camera("no-board"))).toBe(true);
  // Another one counts, or it can: an outside camera never says what it sees.
  expect(none(camera("starting"), camera("watching"))).toBe(false);
  expect(none(camera("starting"), { ...tapping, clientId: "g", name: "Garage rig" })).toBe(false);
  expect(none(camera("starting"), camera("watching", { leavesTurn: 3 }))).toBe(true);
  // It counts, but not every dart.
  expect(none(camera("watching", { asksEmpty: true }))).toBe(false);
  // These have a text of their own, and in a room where people only tap there is nothing to say.
  expect(none(camera("no-board"))).toBe(false);
  expect(none(camera("error"))).toBe(false);
  expect(none()).toBe(false);
});

it("sends people to a phone that asks about the board only when no other camera counts this turn", () => {
  const asks = (...members: Member[]) => asksAboutBoard([...members, tapping, remote], (m) => m.camera?.status, 3);
  for (const status of ["starting", "watching"] as const) {
    const old = camera(status, { asksEmpty: true });
    expect(asks(old)).toBe(true);
    expect(asks(old, camera("watching"))).toBe(false);
    expect(asks(old, camera("no-board"))).toBe(true);
    expect(asks(old, camera("watching", { leavesTurn: 3 }))).toBe(true);
    // The other one may miss a dart as well.
    expect(asks(old, camera("watching", { asksEmpty: true, pictures: true }))).toBe(true);
  }
  expect(asks(camera("starting"))).toBe(false);
});

it("says how to get through the turn, on the TV and on a remote", () => {
  expect([0, 1, 2].map((darts) => tapOnTv(darts, true))).toEqual([
    "Tap this turn, then press Next",
    ...["Tap the rest, then press Next", "Tap the rest, then press Next"],
  ]);
  expect([0, 1].map((darts) => tapOnTv(darts, false))).toEqual([
    ...["Tap this turn on the phone", "Finish this turn on the phone"],
  ]);
  expect(tapOnRemote(0, false)).toBe("The camera isn't counting yet. Tap this turn, then press Next player.");
  expect(tapOnRemote(0, true)).toBe("The camera isn't counting yet. Enter the visit's score.");
  for (const total of [false, true])
    expect(tapOnRemote(1, total)).toBe("The camera isn't counting this turn. Tap the rest, then press Next player.");
});
