import { afterEach, expect, it, vi } from "vitest";
import { savedLightTip, saveLightTip } from "./lightTip";

afterEach(() => void vi.unstubAllGlobals());

it("stays away on this phone until somebody turns it on again", () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  expect(savedLightTip()).toBe(true);
  saveLightTip(false);
  expect(savedLightTip()).toBe(false);
  saveLightTip(true);
  expect([savedLightTip(), kept.size]).toEqual([true, 0]);
});

it("is there in a browser that keeps nothing", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
  for (const on of [false, true]) expect(() => saveLightTip(on)).not.toThrow();
  expect(savedLightTip()).toBe(true);
});
