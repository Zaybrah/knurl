import type { CameraStatus, Member } from "@knurl/protocol";
import { expect, it } from "vitest";
import { lobbyEntries, MAX_ENTRIES } from "./lobbyDevices";

let n = 0;
const device = (role: Member["role"], more: Partial<Member> = {}): Member => ({ clientId: `c${n++}`, role, ...more });
const camera = (status: CameraStatus, pictures = false, name?: string) =>
  device("camera", { camera: { status, ...(pictures && { pictures }) }, ...(name && { name }) });
const list = (...others: Member[]) => listOn(false, ...others);
const listOn = (testEvening: boolean, ...others: Member[]) => {
  const { entries, more } = lobbyEntries(others, (m) => m.camera?.status, testEvening);
  return [
    ...entries.map((e) => `${e.title}: ${e.line}${e.ink ? " (ink)" : ""}`),
    ...(more ? [`and ${more} more`] : []),
  ];
};

it("says of each device what it does, cameras first", () => {
  expect(list(device("scoreboard"), device("remote"), device("camera"), camera("watching"))).toEqual([
    "Camera: Counts darts once a game starts",
    "Camera: Doesn't count darts by itself",
    "Remote: Enters the darts",
    "Scoreboard: Shows the score",
  ]);
  expect(list(camera("error"), camera("starting"), camera("no-board"))).toEqual([
    "Camera: Can't see the board (ink)",
    "Camera: Getting ready",
    "Camera: Not working. Check the phone. (ink)",
  ]);
});

it("says which camera isn't sure where the 20 is", () => {
  const unsure = () => device("camera", { camera: { status: "starting", doubtsTwenty: true } });
  expect(list(unsure(), camera("starting"))).toEqual([
    "Camera: Getting ready",
    "Camera: Not counting yet. Check the phone. (ink)",
  ]);
  expect(list(unsure(), unsure())).toEqual(["2 cameras: Not counting yet. Check the phones. (ink)"]);
});

it("makes one entry of the same devices", () => {
  const twice = (make: () => Member) => [make(), make()];
  expect(
    list(
      ...twice(() => camera("watching")),
      ...twice(() => camera("no-board")),
      ...twice(() => camera("error")),
      ...twice(() => camera("watching", true)),
      ...twice(() => device("camera")),
      ...twice(() => device("remote")),
    ),
  ).toEqual([
    "2 cameras: Count darts once a game starts",
    "2 cameras: Can't see the board (ink)",
    "2 cameras: Not working. Check the phones. (ink)",
    "2 cameras: Don't count darts by themselves",
    "2 cameras: Save pictures of the board. You can get in them. (ink)",
    "2 remotes: Enter the darts",
  ]);
  expect(list(device("scoreboard"), device("scoreboard"), device("scoreboard"))).toEqual([
    "3 scoreboards: Show the score",
  ]);
});

it("says that a camera saves pictures, whatever else it does", () => {
  expect(list(camera("no-board", true))).toEqual(["Camera: Saves pictures of the board. You can get in them. (ink)"]);
});

it("says on a test evening that a camera only watches, and what is wrong with it as always", () => {
  expect(listOn(true, camera("watching"), camera("watching"), device("remote"))).toEqual([
    "2 cameras: Only watch",
    "Remote: Enters the darts",
  ]);
  expect(
    listOn(
      true,
      ...[device("camera"), camera("error"), camera("starting"), camera("no-board"), camera("watching")],
      ...[camera("watching", true)],
    ),
  ).toEqual([
    "Camera: Only watches",
    "Camera: Can't see the board (ink)",
    "Camera: Getting ready",
    "Camera: Not working. Check the phone. (ink)",
    "Camera: Doesn't count darts by itself",
    "Camera: Saves pictures of the board. You can get in them. (ink)",
  ]);
});

it("keeps devices with a name of their own apart, at the end", () => {
  expect(
    list(
      device("camera", { name: "Garage rig" }),
      camera("watching", false, "Left"),
      camera("watching"),
      device("remote"),
    ),
  ).toEqual([
    "Camera: Counts darts once a game starts",
    "Remote: Enters the darts",
    "Left: Counts darts once a game starts",
    "Garage rig: Camera",
  ]);
});

it("says how many don't fit, but never leaves out one that saves pictures", () => {
  const rigs = (count: number) => Array.from({ length: count }, (_, i) => device("camera", { name: `Rig ${i}` }));
  // With the TV itself that is as many as fit.
  expect(list(...rigs(MAX_ENTRIES - 1))).toHaveLength(MAX_ENTRIES - 1);
  const watching = rigs(8).map((rig) => ({ ...rig, camera: { status: "watching" as const } }));
  const full = list(device("remote"), ...watching, camera("watching", true, "Last"));
  expect(full).toHaveLength(MAX_ENTRIES - 1);
  expect(full.at(-1)).toBe("and 4 more");
  expect(full).toContain("Last: Saves pictures of the board. You can get in them. (ink)");
  expect(full).toContain("Remote: Enters the darts");
});

it("counts the devices that don't fit, not the entries", () => {
  const kinds = [
    ...(["watching", "no-board", "starting", "error"] as const).map((status) => () => camera(status)),
    ...[() => camera("watching", true), () => device("camera"), () => device("remote"), () => device("scoreboard")],
  ];
  // One entry too many, so two make room for the text: the remotes and the scoreboards.
  const twice = list(...kinds.flatMap((make) => [make(), make()]));
  expect(twice).toHaveLength(MAX_ENTRIES - 1);
  expect(twice.at(-1)).toBe("and 4 more");
});
