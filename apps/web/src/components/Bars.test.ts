import type { Member } from "@knurl/protocol";
import { expect, it } from "vitest";
import {
  camerasText,
  checkPhoneText,
  lostText,
  noneCountsText,
  othersCountText,
  remoteTestText,
  someDontCountText,
} from "./Bars";

let n = 0;
const device = (role: Member["role"], more: Partial<Member> = {}): Member => ({ clientId: `c${n++}`, role, ...more });
const tapping = () => device("camera");
const camera = (pictures = false, name?: string) =>
  device("camera", { camera: { status: "watching", ...(pictures && { pictures }) }, ...(name && { name }) });

it("counts only the cameras that count by themselves, in the top bar", () => {
  const says = (...members: Member[]) => camerasText([device("scoreboard"), ...members], false);
  expect(says(camera(), camera(), tapping())).toBe("2 cameras");
  expect(says(camera(), tapping())).toBe("Camera");
  expect(says(camera(false, "Garage rig"), tapping())).toBe("Camera: Garage rig");
  expect(says(camera(true), camera(), camera(), tapping(), tapping())).toBe("1 of 3 cameras saves pictures");
  // One left: the text for one.
  expect(says(camera(true), tapping())).toBe("Camera saves pictures");
});

it.each([false, true])("says that no camera counts when people tap on all of them (test evening: %s)", (test) => {
  expect(camerasText([tapping()], test)).toBe("Camera: not counting");
  expect(camerasText([tapping(), tapping()], test)).toBe("Camera: not counting");
});

it("says how many cameras can't see the board, and in short beside the text about pictures", () => {
  const is = (status: NonNullable<Member["camera"]>["status"]) => device("camera", { camera: { status } });
  const says = (...members: Member[]) =>
    [false, true].map((short) => lostText([device("scoreboard"), ...members], (m) => m.camera?.status, false, short));
  expect(says(is("no-board"))).toEqual(["Camera can't see the board", "Can't see the board"]);
  expect(says(is("error"), tapping())).toEqual(["Camera can't see the board", "Can't see the board"]);
  expect(says(is("no-board"), camera())).toEqual(["1 of 2 cameras can't see the board", "1 of 2 can't see the board"]);
  expect(says(is("no-board"), is("error"))).toEqual(["No camera sees the board", "None sees the board"]);
  // One that starts changes nothing, and one that never says what it sees counts as seeing the board.
  expect(says(is("starting"), device("camera", { name: "Garage rig" }), tapping())).toEqual([null, null]);
  expect(says(is("no-board"), device("camera", { name: "Garage rig" }))[0]).toBe("1 of 2 cameras can't see the board");
  expect(lostText([is("no-board")], (m) => m.camera?.status, true)).toBeNull();
});

it("asks to check the phone when one isn't sure where the 20 is, but not on a test evening", () => {
  const [sure, unsure] = [camera(), camera()];
  const doubts = (m: Member) => m === unsure;
  expect(checkPhoneText([sure, unsure], doubts, false)).toBe("Check the camera phone");
  expect(checkPhoneText([sure, unsure], doubts, true)).toBeNull();
  expect(checkPhoneText([sure], doubts, false)).toBeNull();
  // Or when it keeps seeing something in the board.
  const asks = device("camera", { camera: { status: "starting", asksEmpty: true } });
  expect(checkPhoneText([sure, asks], () => false, false)).toBe("Check the camera phone");
  expect(checkPhoneText([sure, asks], () => false, true)).toBeNull();
});

it("says that no camera counts, for one and for more, and in short beside the text about pictures", () => {
  const says = (none: boolean, ...members: Member[]) =>
    [false, true].map((short) => noneCountsText([device("scoreboard"), ...members, tapping()], none, short));
  expect(says(false, camera())).toEqual([null, null]);
  expect(says(true, camera())).toEqual(["Camera: not counting", "Not counting"]);
  expect(says(true, camera(), camera())).toEqual(["No camera is counting", "None is counting"]);
});

it("says how many cameras don't count beside one that does", () => {
  const starts = () => device("camera", { camera: { status: "starting" } });
  const says = (some: boolean, ...members: Member[]) =>
    [false, true].map((short) =>
      someDontCountText([device("scoreboard"), ...members, tapping()], (m) => m.camera?.status, some, short),
    );
  expect(says(true, camera(), starts())).toEqual(["1 of 2 cameras isn't counting", "1 of 2 isn't counting"]);
  expect(says(true, camera(), starts(), starts())[0]).toBe("2 of 3 cameras aren't counting");
  expect(says(false, camera(), starts())).toEqual([null, null]);
  expect(says(true, camera(), camera())).toEqual([null, null]);
});

it("says on a camera page that others count too", () => {
  expect(othersCountText([tapping(), device("camera", { camera: { status: "error" } })])).toBeNull();
  expect(othersCountText([camera(), tapping()])).toBe("Another camera counts too. Each dart counts once.");
  expect(othersCountText([camera(), camera()])).toBe("2 other cameras count too. Each dart counts once.");
});

it("says on a test evening what the cameras do, without the phones on which people tap", () => {
  expect(camerasText([camera(), tapping()], true)).toBe("Camera only watches");
  expect(camerasText([camera(), camera(), tapping()], true)).toBe("2 cameras only watch");
  expect(camerasText([camera(true), tapping()], true)).toBe("Camera only saves pictures");
});

it("says on a remote what the cameras do on a test evening, without the phones on which people tap", () => {
  const says = (...members: Member[]) => Object.values(remoteTestText([device("remote"), ...members, tapping()]));
  expect(says(camera(true))).toEqual([
    "Test evening: the camera saves pictures, and its darts don't count. Enter every dart here.",
    "The camera saves pictures: tap every dart",
  ]);
  expect(says(camera(true), camera())).toEqual([
    "Test evening: the cameras save pictures, and their darts don't count. Enter every dart here.",
    "The cameras save pictures: tap every dart",
  ]);
  expect(says(camera())).toEqual([
    "Test evening: the camera only watches, and its darts don't count. Enter every dart here.",
    "The camera only watches: tap every dart",
  ]);
  expect(says(camera(), camera())).toEqual([
    "Test evening: the cameras only watch, and their darts don't count. Enter every dart here.",
    "The cameras only watch: tap every dart",
  ]);
  expect(says()).toEqual([
    "Test evening: no camera scores. Enter every dart here.",
    "No camera scores: tap every dart",
  ]);
});
