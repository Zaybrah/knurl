import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HowItStands } from "./HowItStands";

it("says of each point how it is, also to people who can't see the signs", () => {
  const html = renderToStaticMarkup(<HowItStands spot={{ "cut-off": "good", far: "unknown", steep: "better" }} />);
  const points = [...html.matchAll(/<li class="(.*?)">(.*?)<\/li>/g)].map(([, name, inside]) => [
    name,
    /lucide-([\w-]+)/.exec(inside!)![1],
    inside!.replace(/<svg.*?<\/svg>|<[^>]+>/g, ""),
  ]);
  expect(points).toEqual([
    ["is-good", "check", "In view: good"],
    ["is-unknown", "minus", "Distance: not known yet"],
    ["is-better", "circle-exclamation-point", "Angle: can be better"],
  ]);
});
