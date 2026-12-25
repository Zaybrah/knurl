import type { BrowserContext, Page } from "@playwright/test";

/**
 * For the stand-in model with `dart: "drawn"`, which sees a dart in the bull when the middle of the picture is light. A
 * camera that starts during a game first has to see an empty board, so `window.seesDart()` tells a drawn scene when to
 * have one: by itself `after` ms that the page says it sees the board, and not again after a reload; or as putDart says,
 * also after a reload.
 *
 * With `window.doubtsTwenty` the camera isn't sure where the 20 is.
 */
export const dartsInScene = (target: BrowserContext | Page, auto = true, after = 0) =>
  target.addInitScript(
    ([byItself, wait]) => {
      const KEY = "e2e.dart";
      const kept = sessionStorage.getItem(KEY);
      let left = byItself && kept === null;
      let shown = false;
      let since = Infinity;
      const page = window as unknown as { dart?: boolean; seesDart: () => boolean };
      // The stand-in model finds the same board in every picture, also in a turned one, so its check would never agree.
      Object.assign(window, { knurlSameTwenty: () => !(window as unknown as { doubtsTwenty?: boolean }).doubtsTwenty });
      if (kept === "in" || kept === "out") page.dart = kept === "in";
      page.seesDart = () => {
        if (page.dart !== undefined) return page.dart;
        const status = document.querySelector("[data-testid=detector-status]")?.textContent ?? "";
        if (/^(Board found|Counting darts|Watching, not scoring)$/.test(status)) since = Math.min(since, Date.now());
        if (left && Date.now() - since >= wait) {
          [left, shown] = [false, true];
          sessionStorage.setItem(KEY, "shown");
        }
        return shown;
      };
    },
    [auto, after] as const,
  );

/** Someone throws a dart in the bull, or takes it out. */
export const putDart = (page: Page, inBoard: boolean) =>
  page.evaluate((d) => {
    Object.assign(window, { dart: d });
    sessionStorage.setItem("e2e.dart", d ? "in" : "out");
  }, inBoard);
