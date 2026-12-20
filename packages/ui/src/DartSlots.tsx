import type { Segment } from "@knurl/rules";
import { cx } from "./cx";
import { spokenSegment } from "./spoken";

export interface DartSlot {
  segment: Segment;
  points: number;
  /** Replaces the points under the segment, such as "Not sent" while offline. */
  note?: string;
  bust?: boolean;
}

/** A visit entered as one number instead of dart by dart. */
export interface VisitTotal {
  points: number;
  darts: number;
  bust?: boolean;
  /** Replaces the darts line, such as "Waiting" while offline. */
  note?: string;
}

export interface DartSlotsProps {
  /** Up to three darts of the current visit, in order. */
  darts: readonly (DartSlot | undefined)[];
  /** Index of the dart to be thrown next; marked in brass. */
  current?: number;
  /** Index of the dart being corrected (first tap of a two-tap correction). */
  selected?: number;
  /** Makes thrown darts tappable, to start a correction. */
  onSlotClick?: (index: number) => void;
  label?: string;
  /** A visit entered as its total: one wide slot instead of the three darts. */
  total?: VisitTotal;
}

/** The three darts of a visit. Tap a thrown dart, then the board, to correct it. */
export function DartSlots({ darts, current, selected, onSlotClick, label = "This visit", total }: DartSlotsProps) {
  if (total) {
    const line = total.note ?? `Total · ${total.darts === 1 ? "1 dart" : `${total.darts} darts`}`;
    return (
      <div className="k-slots" role="group" aria-label={label}>
        <span
          className={cx("k-slot", "k-slot--total", total.bust && "is-bust")}
          role="img"
          aria-label={`${total.bust ? "Bust" : `${total.points} points`}, ${line.toLowerCase()}`}
        >
          <b>{total.points}</b>
          {total.bust ? `Bust · ${line}` : line}
        </span>
      </div>
    );
  }
  return (
    <div className="k-slots" role="group" aria-label={label}>
      {[0, 1, 2].map((i) => {
        const dart = darts[i];
        const n = i + 1;
        if (!dart) {
          const isNow = i === current;
          return (
            <button
              key={i}
              type="button"
              className={cx("k-slot", isNow ? "is-now" : "is-empty")}
              aria-label={isNow ? `Dart ${n}, next to throw` : `Dart ${n}, not thrown yet`}
              disabled
            >
              <b aria-hidden="true">&ndash;</b>Dart {n}
            </button>
          );
        }
        const isSelected = i === selected;
        const spoken = spokenSegment(dart.segment);
        // The accessible name starts with the visible text ("T20 60") so speech input can target it (WCAG 2.5.3).
        const shown = isSelected
          ? "changing"
          : dart.bust
            ? "bust"
            : dart.note
              ? dart.note.toLowerCase()
              : `${dart.points} points`;
        return (
          <button
            key={i}
            type="button"
            className={cx("k-slot", isSelected && "is-selected", dart.bust && "is-bust")}
            aria-label={`${dart.segment}, ${shown}, dart ${n}, ${spoken}${onSlotClick && !isSelected ? ". Tap to change." : ""}`}
            aria-pressed={onSlotClick ? isSelected : undefined}
            disabled={!onSlotClick}
            onClick={onSlotClick ? () => onSlotClick(i) : undefined}
          >
            <b>{dart.segment}</b>
            {isSelected ? "Changing" : dart.bust ? "Bust" : (dart.note ?? dart.points)}
          </button>
        );
      })}
    </div>
  );
}
