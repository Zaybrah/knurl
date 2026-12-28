import { Check, CircleAlert, Minus } from "lucide-react";
import type { Spot } from "../spotHints";

const POINTS = [
  ["cut-off", "In view"],
  ["far", "Distance"],
  ["steep", "Angle"],
] as const;
const SAYS = { good: "good", better: "can be better", unknown: "not known yet" };
const ICON = { good: Check, better: CircleAlert, unknown: Minus };

/**
 * What was checked of how the phone stands. Advice: nobody has to wait for it. Light is only there when it can be better:
 * nothing looks yet whether it is too dark, so "good" would promise too much.
 */
export function HowItStands({ spot }: { spot: Spot }) {
  const points = spot.glare === "better" ? ([...POINTS, ["glare", "Light"]] as const) : POINTS;
  return (
    <ul className="how-it-stands" aria-label="How the phone stands" data-testid="how-it-stands">
      {points.map(([point, word]) => {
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
