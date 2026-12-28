import { expect, it } from "vitest";
import { isInsideApp } from "./insideApp";

it("knows the browser inside some other apps, and not the browsers that people play in", () => {
  const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const android = "Mozilla/5.0 (Linux; Android 16; Pixel 9";
  for (const app of [
    `${iPhone} Mobile/15E148 WhatsApp/2.25.1`,
    `${iPhone} Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]`,
    `${iPhone} Mobile/15E148 Instagram 350.0`,
    `${android}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36`,
  ])
    expect(isInsideApp(app), app).toBe(true);
  for (const own of [
    `${iPhone} Version/19.2 Mobile/15E148 Safari/604.1`,
    `${iPhone} CriOS/140.0 Mobile/15E148 Safari/604.1`,
    `${iPhone} FxiOS/140.0 Mobile/15E148 Safari/605.1.15`,
    `${android}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36`,
    `${android}) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0 Mobile Safari/537.36`,
  ])
    expect(isInsideApp(own), own).toBe(false);
});
