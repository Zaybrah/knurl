import type { BrowserContext, Page } from "@playwright/test";

/**
 * For the stand-in model with `dart: "drawn"`, which sees a dart in the bull when the middle of the picture is light. A
 * camera that starts during a game first has to see an empty board, so `window.seesDart()` tells a drawn scene when to
 * have one: by itself once the page says that it sees the board, and not again after a reload; or as putDart says, also
 * after a reload.
 */
export const dartsInScene = (target: BrowserContext | Page, auto = true) =>
  target.addInitScript((byItself) => {
    const KEY = "e2e.dart";
    const kept = sessionStorage.getItem(KEY);
    let left = byItself && kept === null;
    let shown = false;
    const page = window as unknown as { dart?: boolean; seesDart: () => boolean };
    if (kept === "in" || kept === "out") page.dart = kept === "in";
    page.seesDart = () => {
      if (page.dart !== undefined) return page.dart;
      const status = document.querySelector("[data-testid=detector-status]")?.textContent ?? "";
      if (left && /^(Board found|Counting darts)$/.test(status)) {
        [left, shown] = [false, true];
        sessionStorage.setItem(KEY, "shown");
      }
      return shown;
    };
  }, auto);

/** Someone throws a dart in the bull, or takes it out. */
export const putDart = (page: Page, inBoard: boolean) =>
  page.evaluate((d) => {
    Object.assign(window, { dart: d });
    sessionStorage.setItem("e2e.dart", d ? "in" : "out");
  }, inBoard);
