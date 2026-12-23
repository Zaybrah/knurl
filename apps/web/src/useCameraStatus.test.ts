import { expect, it } from "vitest";
import { cameraStatus } from "./useCameraStatus";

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
