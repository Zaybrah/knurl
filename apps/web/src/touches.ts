/** After a touch, a key or scrolling, nothing should jump on the page for this long: the next tap can be on its way. */
const QUIET_MS = 1000;

/** Whether somebody is busy on the page. */
export class Touches {
  private last = -Infinity;
  private fingers = 0;
  private presses = false;

  /** Not while a finger is on the screen, and not within a second after it. */
  readonly busy = (at: number): boolean => this.fingers > 0 || this.presses || at - this.last < QUIET_MS;

  listen(page: Pick<Window, "addEventListener" | "removeEventListener">): () => void {
    const seen = () => void (this.last = performance.now());
    const touch = (e: Event) => {
      this.fingers = (e as TouchEvent).touches.length;
      seen();
    };
    // For a mouse. A finger that scrolls ends as a pointer while it is still there, so touches are counted as well.
    const press = (e: Event) => {
      this.presses = e.type === "pointerdown";
      seen();
    };
    // Not when only a button on the page loses the focus.
    const left = (e?: Event) => {
      if (e && e.target !== page) return;
      this.fingers = 0;
      this.presses = false;
    };
    const heard = [
      ...(["touchstart", "touchend", "touchcancel"] as const).map((type) => [type, touch] as const),
      ...(["pointerdown", "pointerup", "pointercancel"] as const).map((type) => [type, press] as const),
      ...(["keydown", "scroll", "wheel"] as const).map((type) => [type, seen] as const),
      ["blur", left] as const,
    ];
    const how = { capture: true, passive: true };
    for (const [type, listener] of heard) page.addEventListener(type, listener, how);
    return () => {
      for (const [type, listener] of heard) page.removeEventListener(type, listener, how);
      left();
    };
  }
}
