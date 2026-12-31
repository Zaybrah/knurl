import { expect, it } from "vitest";
import { staysSaid } from "./PicturesQuestion";

it("shows what it says after an answer once: longer while the settings are open, and never again", () => {
  /** What it does from the answer on. */
  const after = (...steps: Parameters<typeof staysSaid>[1][]) => {
    let is = true;
    return steps.map((now) => (is = staysSaid(is, now)));
  };
  const now = { calm: true, isRead: false, settingsOpen: false };
  const read = { ...now, isRead: true };
  const open = { settingsOpen: true };
  // Gone after its time. Opening the settings later doesn't bring it back.
  expect(after(now, read, { ...read, ...open }, read, { ...read, ...open })).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  // They were open when its time was over: then it stays until they close.
  expect(after({ ...now, ...open }, { ...read, ...open }, read, { ...read, ...open })).toEqual([
    true,
    true,
    false,
    false,
  ]);
  // Something else asked for attention meanwhile.
  expect(after({ ...now, calm: false }, now, { ...read, ...open })).toEqual([false, false, false]);
});
