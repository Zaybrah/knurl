import { Board, toDisplay } from "@knurl/ui";
import { useRef } from "react";
import type { Mark } from "../src/places";
import { useSize } from "./hooks";
import { MarkSign } from "./signs";

/** Half the side of the drawing, in the units of Board. A dart further away stands at its edge. */
const HALF = 200;
const EDGE = 188;

/** The same darts on a clean board, with the 20 at the top. A model's stand where it thinks that they are. */
export function DrawnBoard({ marks, onChoose }: { marks: Mark[]; onChoose: (row: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { width } = useSize(ref);
  const at = (mark: Mark) => {
    const p = toDisplay(mark.board);
    const away = Math.hypot(p.x, p.y);
    return away <= EDGE ? p : { x: (p.x / away) * EDGE, y: (p.y / away) * EDGE };
  };
  return (
    <div className="drawn-board" ref={ref}>
      <Board quiet label="The same darts on a drawn board. The table has them in words." />
      {width > 0 && (
        <svg viewBox={`${-HALF} ${-HALF} ${2 * HALF} ${2 * HALF}`} aria-hidden="true">
          {marks.map((mark, i) => {
            const p = at(mark);
            return (
              <g
                key={i}
                transform={`translate(${p.x} ${p.y}) scale(${(2 * HALF) / width})`}
                onClick={() => onChoose(mark.row)}
              >
                <circle className="mark__press" r={20} />
                <MarkSign {...mark} {...(mark.who === "thrown" && { label: mark.row + 1 })} />
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
