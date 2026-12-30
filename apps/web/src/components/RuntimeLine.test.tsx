import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clock } from "../clock";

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
  const { ClosedTwice } = await import("./ClosedTwice");
  const text = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&#x27;", "'");
  const closed = (playing: boolean) => renderToStaticMarkup(<ClosedTwice playing={playing} />);
  return {
    ...runtime,
    closed,
    line: () => text(renderToStaticMarkup(<RuntimeLine />)),
    says: () => text(closed(false)),
  };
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

const TWICE =
  "This page closed by itself twice, probably because the phone ran out of memory. The camera now uses less of it, but it " +
  "can be slower and miss more darts. ";

it("says why the camera is slower and until when, with a way back that isn't there during a game", async () => {
  expect((await open("/r/ABC/camera")).says()).toBe("");
  vi.resetModules();
  const until = Date.now() + 3_600_000;
  kept = JSON.stringify({ times: [Date.now()], row: 2, until });
  const page = await open("/r/ABC/camera");
  expect(page.says()).toBe(
    `${TWICE}When you open this page after ${clock(until)}, it tries full speed again.Try full speed again` +
      "This loads the page again, and it can close again.",
  );
  expect([page.closed(false), page.closed(true)].map((html) => /<button[^>]* disabled/.test(html))).toEqual([
    false,
    true,
  ]);
  expect(page.closed(true)).toContain("You can do this between games.");
  // The page stayed open until after that time. It still runs what it ran.
  kept = null;
  expect(page.says()).toContain(`${TWICE}The next time you open this page, it tries full speed again.`);
  expect(page.line()).toBe("");
});
