import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Spot } from "../spotHints";
import { HowItStands } from "./HowItStands";

const pointsOf = (spot: Spot) =>
  [...renderToStaticMarkup(<HowItStands spot={spot} />).matchAll(/<li class="(.*?)">(.*?)<\/li>/g)].map(
    ([, name, inside]) => [name, /lucide-([\w-]+)/.exec(inside!)![1], inside!.replace(/<svg.*?<\/svg>|<[^>]+>/g, "")],
  );

it("says of each point how it is, also to people who can't see the signs", () => {
  expect(pointsOf({ "cut-off": "good", far: "unknown", steep: "better", glare: "unknown" })).toEqual([
    ["is-good", "check", "In view: good"],
    ["is-unknown", "minus", "Distance: not known yet"],
    ["is-better", "circle-exclamation-point", "Angle: can be better"],
  ]);
});

it("only says something about the light when it can be better, because nothing looks whether it is too dark", () => {
  const spot = { "cut-off": "good", far: "good", steep: "good" } as const;
  expect(pointsOf({ ...spot, glare: "better" }).at(-1)).toEqual([
    "is-better",
    "circle-exclamation-point",
    "Light: can be better",
  ]);
  for (const glare of ["good", "unknown"] as const) expect(pointsOf({ ...spot, glare })).toHaveLength(3);
});
