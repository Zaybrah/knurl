import { BOARD, BOARD_NUMBERS, polar, segmentAt, type Segment } from "@knurl/rules";
import type { MouseEvent, ReactNode } from "react";

export interface BoardTap {
  segment: Segment;
  /** Board millimetres, bull at the origin, y down. */
  x: number;
  y: number;
}

/** Annular sector between radii r1 < r2 and clockwise angles a1 < a2 (degrees from straight up). */
function sector(r1: number, r2: number, a1: number, a2: number): string {
  const o1 = polar(a1, r2);
  const o2 = polar(a2, r2);
  const i2 = polar(a2, r1);
  const i1 = polar(a1, r1);
  return `M${o1.x} ${o1.y}A${r2} ${r2} 0 0 1 ${o2.x} ${o2.y}L${i2.x} ${i2.y}A${r1} ${r1} 0 0 0 ${i1.x} ${i1.y}Z`;
}

const { doubleOuter, trebleOuter, ringWidth, outerBull, innerBull } = BOARD;
const RINGS = [
  { prefix: "D", r1: doubleOuter - ringWidth, r2: doubleOuter },
  { prefix: "S", r1: trebleOuter, r2: doubleOuter - ringWidth },
  { prefix: "T", r1: trebleOuter - ringWidth, r2: trebleOuter },
  { prefix: "S", r1: outerBull, r2: trebleOuter - ringWidth },
] as const;

/**
 * A plain tap-the-board dartboard drawn in board millimetres (the SVG user space is the board).
 * Placeholder until the designed board from @knurl/ui replaces it.
 */
export function BoardSvg({
  onTap,
  children,
  size = "100%",
}: {
  onTap?: (t: BoardTap) => void;
  children?: ReactNode;
  size?: string;
}) {
  const click = (e: MouseEvent<SVGSVGElement>) => {
    if (!onTap) return;
    const svg = e.currentTarget;
    const m = svg.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const x = Math.round(p.x * 10) / 10;
    const y = Math.round(p.y * 10) / 10;
    onTap({ segment: segmentAt(x, y), x, y });
  };
  return (
    <svg
      data-board
      viewBox="-200 -200 400 400"
      width={size}
      style={{ maxWidth: "100%", touchAction: "manipulation", cursor: onTap ? "pointer" : undefined }}
      onClick={click}
      role={onTap ? undefined : "img"}
      aria-label={onTap ? "Dartboard: tap where the dart landed" : "Dartboard"}
    >
      <circle r={200} fill="#111" />
      {BOARD_NUMBERS.map((n, i) => {
        const a = i * 18;
        const dark = i % 2 === 0;
        return RINGS.map(({ prefix, r1, r2 }, k) => (
          <path
            key={`${n}-${k}`}
            data-segment={`${prefix}${n}`}
            d={sector(r1, r2, a - 9, a + 9)}
            fill={prefix === "S" ? (dark ? "#222" : "#eee") : dark ? "#c33" : "#2a7"}
            stroke="#888"
            strokeWidth={0.6}
          />
        ));
      })}
      <circle data-segment="SB" r={outerBull} fill="#2a7" stroke="#888" strokeWidth={0.6} />
      <circle data-segment="DB" r={innerBull} fill="#c33" stroke="#888" strokeWidth={0.6} />
      {BOARD_NUMBERS.map((n, i) => {
        const p = polar(i * 18, 185);
        return (
          <text
            key={n}
            x={p.x}
            y={p.y}
            fill="#fff"
            fontSize={16}
            textAnchor="middle"
            dominantBaseline="central"
            pointerEvents="none"
          >
            {n}
          </text>
        );
      })}
      {children}
    </svg>
  );
}
