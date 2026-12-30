import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const JSPI = { Suspending: class {}, promising: () => undefined, validate: () => true };
let kept: string | null;
beforeEach(() => {
  kept = null;
  vi.resetModules();
  vi.stubGlobal("WebAssembly", JSPI);
  vi.stubGlobal("localStorage", { getItem: () => kept });
});
afterEach(() => void vi.unstubAllGlobals());

const goTo = (path: string) =>
  vi.stubGlobal("location", { href: `https://knurl.test${path}`, search: new URL(path, "https://knurl.test").search });
/** A page that was opened there. */
async function open(path: string) {
  goTo(path);
  const runtime = await import("../onnxRuntime");
  const { RuntimeLine } = await import("./RuntimeLine");
  const html = (playing: boolean) => renderToStaticMarkup(<RuntimeLine playing={playing} />);
  return { ...runtime, html, line: () => html(false).replace(/<[^>]*>/g, "") };
}

it("says nothing about the build, unless the address asks for one", async () => {
  const page = await open("/r/ABC/camera");
  expect(page.line()).toBe("");
  // The log has it. People can do nothing with it.
  page.fallBack();
  expect(page.line()).toBe("");
  vi.resetModules();
  expect((await open("/r/ABC/camera?runtime=asyncify")).line()).toBe("Test: this page uses the asyncify build.");
});

it("follows the build that really runs, also in another room that was opened without loading the page again", async () => {
  const page = await open("/r/ABC/camera?runtime=jspi");
  expect(page.line()).toBe("Test: this page uses the jspi build.");
  goTo("/r/XYZ/camera");
  expect(page.line()).toBe("Test: this page uses the jspi build.");
  page.fallBack();
  expect(page.line()).toBe("Test of the jspi build. It didn't start, so this page uses the asyncify build.");
});

it("says until when the camera works without the graphics chip, with a way back that isn't there during a game", async () => {
  const until = Date.now() + 3_600_000;
  kept = JSON.stringify({ times: [Date.now()], row: 2, until });
  const page = await open("/r/ABC/camera");
  const time = new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  expect(page.line()).toBe(
    `The browser closed this page twice, soon after it opened. So until ${time} the camera works without this phone's ` +
      "graphics chip. That can be slower.Use the graphics chip againThis loads the page again.",
  );
  expect([page.html(false), page.html(true)].map((html) => /<button[^>]* disabled/.test(html))).toEqual([false, true]);
});
