import type { DartOutcome } from "@knurl/rules";

export interface SlotRef {
  turn: number;
  index: number;
}

/** Three dart slots for a turn; tapping a thrown dart selects it for correction. */
export function DartSlots({
  turn,
  darts,
  selected,
  onSelect,
  label,
}: {
  turn: number;
  darts: DartOutcome[];
  selected?: SlotRef | null;
  onSelect?: (ref: SlotRef | null) => void;
  label: string;
}) {
  return (
    <div className="slots" aria-label={label}>
      <span className="slots-label">{label}</span>
      {[0, 1, 2].map((index) => {
        const d = darts[index];
        const isSel = selected?.turn === turn && selected.index === index;
        return (
          <button
            key={index}
            type="button"
            className={`slot${isSel ? " selected" : ""}`}
            data-testid={`slot-${turn}-${index}`}
            disabled={!onSelect || (!d && !isSel)}
            aria-pressed={isSel}
            onClick={() => onSelect?.(isSel ? null : { turn, index })}
          >
            {d ? d.segment : "–"}
          </button>
        );
      })}
    </div>
  );
}
