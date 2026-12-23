import type { Member } from "@knurl/protocol";
import { expect, it } from "vitest";
import { camerasText } from "./Bars";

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
