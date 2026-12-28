import { expect, it } from "vitest";
import { cameraStatus, isUrgent, type Urgent } from "./useCameraStatus";

it("only says it is watching while frames keep coming in", () => {
  expect(cameraStatus("ready", 400)).toBe("watching");
  // The stream stopped (another app took the camera), and the detector hasn't noticed.
  expect(cameraStatus("ready", 6000)).toBe("no-board");
  expect(cameraStatus("no-board", 400)).toBe("no-board");
  // The page says "Camera paused"; it can't hold up a turn.
  expect(cameraStatus("paused", 400)).toBe("no-board");
  expect(cameraStatus("starting", 60_000)).toBe("starting");
  expect(cameraStatus("error", 400)).toBe("error");
});

it("tells the room at once when a takeout can wait for it, when people have to act, and when pictures start", () => {
  const none: Urgent = { doubtsDartsOut: false, leavesTurn: null, missesDart: null, pictures: false };
  for (const news of [{ doubtsDartsOut: true }, { leavesTurn: 4 }, { missesDart: 4 }, { pictures: true }]) {
    const now = { ...none, ...news };
    const says = [isUrgent(now, none), isUrgent(now, now), isUrgent(none, now)];
    expect(says, JSON.stringify(news)).toEqual([true, false, false]);
  }
  expect(isUrgent({ ...none, leavesTurn: 5 }, { ...none, leavesTurn: 4 })).toBe(true);
  expect(isUrgent({ ...none, missesDart: 5 }, { ...none, missesDart: 4 })).toBe(true);
});
