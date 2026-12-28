import { useId } from "react";
import type { Mark } from "../src/places";

export type Who = Mark["who"];

/** Who says it: a cross for what was thrown, a ring for the first model and a square for the second. */
function Shape({ who, half = false }: { who: Who; half?: boolean }) {
  const k = half ? 0.5 : 1;
  if (who === 0) return <circle r={13 * k} />;
  if (who === 1) return <rect x={-18 * k} y={-18 * k} width={36 * k} height={36 * k} />;
  const [from, to] = [4 * k, 9 * k];
  return <path d={`M${from} 0H${to}M${-from} 0H${-to}M0 ${from}V${to}M0 ${-from}V${-to}`} />;
}

/** In pixels of the screen around its place, which stays open. The dark edge keeps it in sight on the light segments. */
export function MarkSign({ who, quiet, dashed, label }: Pick<Mark, "who" | "quiet" | "dashed"> & { label?: number }) {
  return (
    <g className={`mark is-${who}${quiet ? " is-quiet" : ""}${dashed ? " is-dashed" : ""}`}>
      <g className="mark__edge">
        <Shape who={who} half={quiet} />
      </g>
      <Shape who={who} half={quiet} />
      {label !== undefined && !quiet && (
        <text x={24} y={-16}>
          {label}
        </text>
      )}
    </g>
  );
}

/** Beside a name or in a figure. */
export const Sign = ({ who }: { who: Who }) => (
  <svg
    className={`sign is-${who}`}
    viewBox={who === "thrown" ? "-12 -12 24 24" : "-22 -22 44 44"}
    strokeWidth={who === "thrown" ? 3 : 6}
    aria-hidden="true"
  >
    <Shape who={who} />
  </svg>
);

/** A field with rings or squares, for a part of a bar: not by its colour alone. */
export function Pattern({ who }: { who: 0 | 1 }) {
  const id = useId();
  return (
    <svg className={`pattern is-${who}`} aria-hidden="true">
      <pattern id={id} width="14" height="14" patternUnits="userSpaceOnUse">
        {who === 0 ? <circle cx="7" cy="7" r="4" /> : <rect x="3" y="3" width="8" height="8" />}
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}
