import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Twenty } from "../twenty";
import { IsThisThe20, twentyAdvice, twentyQuestion } from "./IsThisThe20";

const html = (saysWhy: boolean, whose = false) =>
  renderToStaticMarkup(
    createElement(IsThisThe20, {
      ...{ twenty: new Twenty(), video: createRef<HTMLVideoElement>(), question: createRef<HTMLParagraphElement>() },
      ...{ saysWhy, whose, away: false, onRight: () => undefined },
    }),
  );

it("asks which number it is, or says that nobody can read it", () => {
  const says = (readable: boolean, saysWhy: boolean) => twentyQuestion({ readable, saysWhy, whose: false });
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

it("says that people can still press 20 once the phone is straight, but not without the picture and the answers", () => {
  const says = (readable: boolean) => renderToStaticMarkup(twentyAdvice(readable));
  expect(says(true)).toBe(
    "Another number, or none to read? Put the phone straight, with the real 20 at the top of the picture. <b>Then read the number between the blue lines again. Is it 20 now? Press 20.</b> Does the phone have to stay on its side? Then turn off the rotation lock.",
  );
  expect(says(false)).toBe(
    "Another number, or none to read? Put the phone straight, with the real 20 at the top of the picture. Does the phone have to stay on its side? Then turn off the rotation lock.",
  );
  expect(html(true)).toContain(says(true));
});

it("asks whose board it is in the same way, and nothing about the 20", () => {
  const text = html(false, true);
  const places = [
    "The camera lost your board and found one in another place. Whose is this?",
    'role="img"',
    "Look closely: it decides every score.",
    ">Ours</button>",
    ">Another board</button>",
    "Another board? Someone may be in front of yours.",
  ].map((part) => text.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(text).not.toMatch(/>20<|Another number|Which number|the 20/);
  expect(text).toContain('aria-label="The camera&#x27;s picture, with the board that it found in the middle"');
  expect(twentyQuestion({ readable: false, saysWhy: false, whose: true })).toBe(
    "The camera lost your board and found one in another place. Aim the phone at your own board.",
  );
});

it.each([false, true])("makes neither answer stand out, so that people look first: whose board %s", (whose) => {
  const classes = [...html(false, whose).matchAll(/<button[^>]*class="([^"]*)"/g)].map(([, c]) => c);
  expect(classes).toEqual(["k-btn", "k-btn"]);
});
