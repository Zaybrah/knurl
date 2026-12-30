import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const JSPI = { Suspending: class {}, promising: () => undefined, validate: () => true };
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("WebAssembly", JSPI);
});
afterEach(() => void vi.unstubAllGlobals());

const goTo = (path: string) =>
  vi.stubGlobal("location", { href: `https://knurl.test${path}`, search: new URL(path, "https://knurl.test").search });
/** A page that was opened there. */
async function open(path: string) {
  goTo(path);
  const runtime = await import("../onnxRuntime");
  const { RuntimeLine } = await import("./RuntimeLine");
  return { ...runtime, line: () => renderToStaticMarkup(<RuntimeLine />).replace(/<[^>]*>/g, "") };
}

it("says nothing about the usual build, unless the address asks for it", async () => {
  expect((await open("/r/ABC/camera")).line()).toBe("");
  vi.resetModules();
  expect((await open("/r/ABC/camera?runtime=asyncify")).line()).toBe(
    "Test: this page uses the asyncify build, the usual one.",
  );
});

it("follows the build that really runs, also in another room that was opened without loading the page again", async () => {
  const page = await open("/r/ABC/camera?runtime=jspi");
  expect(page.line()).toBe("Test: this page uses the jspi build.");
  goTo("/r/XYZ/camera");
  expect(page.line()).toBe("Test: this page uses the jspi build.");
  page.fallBack("broke");
  const usual = "Test of the jspi build. It stopped working, so this page uses the usual one (asyncify).";
  expect(page.line()).toBe(usual);
});
