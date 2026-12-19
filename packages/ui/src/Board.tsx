import { BOARD_NUMBERS, polar, type Point, type Segment } from "@knurl/rules";
import { useRef, type MouseEvent } from "react";
import { cx } from "./cx";
import {
  DISPLAY_RADII,
  NUMBER_RADIUS,
  VIEW_RADIUS,
  boardShapes,
  displayCenter,
  round2 as f,
  selectionAt,
  toDisplay,
  type BoardSelection,
} from "./geometry";

export { selectionAt, type BoardSelection };

/** A numbered marker drawn in the middle of a segment, such as where dart 1 and dart 2 of this visit landed. */
export interface BoardMark {
  segment: Segment;
  label: string;
}

export interface BoardProps {
  /** Called for every tap, including taps outside the double ring, which select "MISS". */
  onSelect?: (selection: BoardSelection) => void;
  /** Segments to highlight in brass, such as the dart just entered. */
  hit?: readonly Segment[];
  marks?: readonly BoardMark[];
  /** Dots at real board positions (mm), for heatmaps. */
  heat?: readonly Point[];
  /** Draw the numbers around the board. Default true. */
  numbers?: boolean;
  /** Greys instead of board colours, for heatmaps and empty states. */
  quiet?: boolean;
  /** Accessible name, such as "Dartboard. Tap where dart 2 landed." */
  label: string;
  className?: string;
}

const SHAPES = boardShapes();

/** Tap-the-board input. Every area carries data-segment="T20" (etc.) for tests. */
export function Board({
  onSelect,
  hit = [],
  marks = [],
  heat = [],
  numbers = true,
  quiet = false,
  label,
  className,
}: BoardProps) {
  const ref = useRef<SVGSVGElement>(null);
  const hits = new Set<Segment>(hit);
  const litNumbers = new Set(
    hit.filter((s) => s !== "SB" && s !== "DB" && s !== "MISS").map((s) => Number(s.slice(1))),
  );
  const view = numbers ? VIEW_RADIUS : DISPLAY_RADII[6] + 2;

  function handleClick(event: MouseEvent<SVGSVGElement>) {
    const matrix = ref.current?.getScreenCTM();
    if (!onSelect || !matrix) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    onSelect(selectionAt({ x: p.x, y: p.y }));
  }

  return (
    <svg
      ref={ref}
      className={cx("k-board", quiet && "k-board--quiet", className)}
      viewBox={`${-view} ${-view} ${view * 2} ${view * 2}`}
      role={onSelect ? "group" : "img"}
      aria-label={label}
      onClick={onSelect ? handleClick : undefined}
    >
      {SHAPES.map((shape, i) => {
        const className = cx(`is-${shape.tone}`, hits.has(shape.segment) && "is-hit");
        return shape.d ? (
          <path key={i} data-segment={shape.segment} className={className} d={shape.d} />
        ) : (
          <circle key={i} data-segment={shape.segment} className={className} r={shape.r} />
        );
      })}
      {numbers &&
        BOARD_NUMBERS.map((n, i) => {
          const p = polar(i * 18, NUMBER_RADIUS);
          return (
            <text
              key={n}
              className={cx("k-board__num", litNumbers.has(n) && "is-on")}
              x={f(p.x)}
              y={f(p.y)}
              aria-hidden="true"
            >
              {n}
            </text>
          );
        })}
      {heat.length > 0 && (
        <g className="k-board__heat" aria-hidden="true">
          {heat.map((point, i) => {
            const p = toDisplay(point);
            return <circle key={i} cx={f(p.x)} cy={f(p.y)} r={5} />;
          })}
        </g>
      )}
      {marks
        .filter((mark) => mark.segment !== "MISS")
        .map((mark, i) => {
          const p = displayCenter(mark.segment);
          return (
            <g key={i} className="k-board__mark" aria-hidden="true">
              <circle cx={f(p.x)} cy={f(p.y)} r={10} />
              <text x={f(p.x)} y={f(p.y)}>
                {mark.label}
              </text>
            </g>
          );
        })}
    </svg>
  );
}
