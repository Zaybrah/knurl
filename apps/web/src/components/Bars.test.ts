import type { Member } from "@knurl/protocol";
import { expect, it } from "vitest";
import { camerasText, remoteTestText } from "./Bars";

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
