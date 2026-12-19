import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Board } from "./Board";
import { DartSlots } from "./DartSlots";
import { Banner, Button, Legs, Score } from "./primitives";

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("Board", () => {
  it("puts data-segment on every area and highlights hits", () => {
    const html = renderToStaticMarkup(
      <Board label="Dartboard" hit={["T20"]} marks={[{ segment: "T20", label: "1" }]} onSelect={() => {}} />,
    );
    expect(count(html, "data-segment=")).toBe(82);
    expect(html).toContain('data-segment="T20" class="is-red is-hit"');
    expect(count(html, 'data-segment="S20"')).toBe(2);
    expect(count(html, 'class="k-board__num')).toBe(20);
    expect(count(html, 'class="k-board__mark"')).toBe(1);
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Dartboard"');
  });

  it("is a plain image when it takes no input", () => {
    const html = renderToStaticMarkup(<Board label="Heatmap" numbers={false} quiet heat={[{ x: 0, y: -100 }]} />);
    expect(html).toContain('role="img"');
    expect(html).toContain("k-board--quiet");
    expect(count(html, 'class="k-board__num')).toBe(0);
    expect(html).toContain('viewBox="-172 -172 344 344"');
  });
});

describe("DartSlots", () => {
  it("labels thrown, next and empty darts", () => {
    const html = renderToStaticMarkup(
      <DartSlots darts={[{ segment: "T20", points: 60 }]} current={1} onSlotClick={() => {}} />,
    );
    expect(html).toContain('aria-label="T20, 60 points, dart 1, treble 20. Tap to change."');
    expect(html).toContain('aria-label="Dart 2, next to throw"');
    expect(html).toContain('aria-label="Dart 3, not thrown yet"');
    expect(html).toContain("k-slot is-now");
  });

  it("shows the dart being corrected and offline notes", () => {
    const html = renderToStaticMarkup(
      <DartSlots
        darts={[
          { segment: "T20", points: 60 },
          { segment: "T19", points: 57, note: "Not sent" },
        ]}
        current={2}
        selected={0}
        onSlotClick={() => {}}
      />,
    );
    expect(html).toContain("k-slot is-selected");
    expect(html).toContain('aria-label="T20, changing, dart 1, treble 20"');
    expect(html).toContain('aria-label="T19, not sent, dart 2, treble 19. Tap to change."');
    expect(html).toContain("Not sent");
  });
});

describe("primitives", () => {
  it("renders buttons with their variant and a safe default type", () => {
    expect(renderToStaticMarkup(<Button variant="primary">Next player</Button>)).toBe(
      '<button type="button" class="k-btn k-btn--primary">Next player</button>',
    );
  });

  it("gives scores, legs and banners accessible text", () => {
    expect(renderToStaticMarkup(<Score value={81} size="tv-l" />)).toContain('aria-label="81 left"');
    expect(renderToStaticMarkup(<Legs won={1} of={3} />)).toContain('aria-label="1 of 3 legs"');
    expect(renderToStaticMarkup(<Banner tone="bad">Offline</Banner>)).toContain('role="alert"');
    expect(renderToStaticMarkup(<Banner>Reconnecting</Banner>)).toContain('role="status"');
  });
});
