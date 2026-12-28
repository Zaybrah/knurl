import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Touches } from "./touches";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

function start() {
  const page = new EventTarget() as Window;
  const listeners: ((e: Event) => void)[] = [];
  const add = page.addEventListener.bind(page) as (type: string, listener: (e: Event) => void, how: object) => void;
  Object.assign(page, {
    addEventListener: (type: string, listener: (e: Event) => void, how: object) => {
      if (type === "blur") listeners.push(listener);
      add(type, listener, how);
    },
  });
  const touches = new Touches();
  const stop = touches.listen(page);
  const happens = (type: string, more: object = {}) => page.dispatchEvent(Object.assign(new Event(type), more));
  /** One that comes from something on the page. */
  const heard = (e: Event) => listeners.forEach((listener) => listener(e));
  return { stop, happens, heard, busy: () => touches.busy(performance.now()) };
}

it.each(["keydown", "scroll", "wheel", "pointerup"])("is busy for a second after %s", (type) => {
  const s = start();
  vi.advanceTimersByTime(5000);
  expect(s.busy()).toBe(false);
  s.happens(type);
  vi.advanceTimersByTime(999);
  expect(s.busy()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(s.busy()).toBe(false);
});

it("is busy for as long as a finger is on the screen, also when that scrolls, and a second after the last one", () => {
  const s = start();
  s.happens("pointerdown", { pointerType: "touch" });
  s.happens("touchstart", { touches: [1, 2] });
  // The browser takes the finger over to scroll.
  s.happens("pointercancel", { pointerType: "touch" });
  vi.advanceTimersByTime(10_000);
  expect(s.busy()).toBe(true);
  s.happens("touchend", { touches: [1] });
  vi.advanceTimersByTime(10_000);
  expect(s.busy()).toBe(true);
  s.happens("touchend", { touches: [] });
  expect(s.busy()).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(s.busy()).toBe(false);
});

it("counts a mouse button that is held, and not one that was let go of outside the page", () => {
  const s = start();
  s.happens("pointerdown", { pointerType: "mouse" });
  vi.advanceTimersByTime(5000);
  expect(s.busy()).toBe(true);
  // A press takes the focus from the button that had it.
  const button = Object.assign(new Event("blur"), {});
  Object.defineProperty(button, "target", { value: {} });
  s.heard(button);
  expect(s.busy()).toBe(true);
  s.happens("blur");
  expect(s.busy()).toBe(false);
});

it("hears nothing after the page is gone", () => {
  const s = start();
  vi.advanceTimersByTime(5000);
  s.stop();
  s.happens("keydown");
  expect(s.busy()).toBe(false);
});
