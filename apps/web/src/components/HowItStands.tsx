import { Check, CircleAlert, Minus } from "lucide-react";
import type { Spot } from "../spotHints";

const POINTS = [
  ["cut-off", "In view"],
  ["far", "Distance"],
  ["steep", "Angle"],
] as const;
const SAYS = { good: "good", better: "can be better", unknown: "not known yet" };
const ICON = { good: Check, better: CircleAlert, unknown: Minus };

/** What was checked of how the phone stands. Advice: nobody has to wait for it. */
export function HowItStands({ spot }: { spot: Spot }) {
  return (
    <ul className="how-it-stands" aria-label="How the phone stands" data-testid="how-it-stands">
      {POINTS.map(([point, word]) => {
        const is = spot[point];
        const Icon = ICON[is];
        return (
          <li key={point} className={`is-${is}`}>
            <Icon aria-hidden="true" />
            {word}
            <span className="k-sr">: {SAYS[is]}</span>
          </li>
        );
      })}
    </ul>
  );
}
