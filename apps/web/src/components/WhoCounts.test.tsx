import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TappingPanel, type NoCamera } from "./WhoCounts";

const panel = (why: NoCamera, playing = false) => {
  const html = renderToStaticMarkup(<TappingPanel why={why} playing={playing} onCamera={() => undefined} />);
  return [...html.matchAll(/<(h2|p|button)[^>]*>(.*?)<\/\1>/g)].map((m) => m[2]!.replace(/<[^>]*>/g, ""));
};

it("says how the camera can count, or why it can't", () => {
  expect(panel(null)).toEqual(["The camera isn&#x27;t counting", "Try the camera"]);
  expect(panel("no-model")).toEqual(["The camera can&#x27;t count on this server", "Its model isn&#x27;t installed."]);
  expect(panel("updated")).toEqual(["Knurl was updated", "Reload this page to use the camera.", "Reload"]);
  expect(panel("updated", true)[1]).toBe("Reload this page to use the camera. Tap each dart on the board below.");
});
