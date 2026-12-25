import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Twenty } from "../twenty";
import { IsThisThe20, twentyQuestion } from "./IsThisThe20";

const html = (saysWhy: boolean) =>
  renderToStaticMarkup(
    createElement(IsThisThe20, {
      ...{ twenty: new Twenty(), video: createRef<HTMLVideoElement>(), question: createRef<HTMLParagraphElement>() },
      ...{ saysWhy, away: false, onTwenty: () => undefined },
    }),
  );

it("asks which number it is, or says that nobody can read it", () => {
  const says = (readable: boolean, saysWhy: boolean) => twentyQuestion({ readable, saysWhy });
  expect(says(true, true)).toBe("The camera isn't counting yet. Which number is between the blue lines?");
  expect(says(true, false)).toBe("Which number is between the blue lines?");
  expect(says(false, true)).toBe(
    "The camera isn't counting yet. The numbers aren't in the picture: move the phone back a little.",
  );
  expect(says(false, false)).toBe("The numbers aren't in the picture: move the phone back a little.");
});

it("asks first, and gives advice after the answers", () => {
  const text = html(true);
  const places = [
    "Which number is between the blue lines?",
    'role="img"',
    "Look closely: it decides every score.",
    ">20</button>",
    ">Another number</button>",
    "Another number, or none to read? Put the phone straight",
  ].map((part) => text.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
});

it("makes neither answer stand out, so that people read the number", () => {
  const classes = [...html(false).matchAll(/<button[^>]*class="([^"]*)"/g)].map(([, c]) => c);
  expect(classes).toEqual(["k-btn", "k-btn"]);
});
