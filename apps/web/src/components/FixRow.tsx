import type { Dart } from "@knurl/rules";
import { Button, spokenSegment } from "@knurl/ui";
import type { Answer } from "../fixDart";

/** What a dart probably was, in the place of the row of buttons below the board. */
export function FixRow({
  answers,
  disabled,
  onAnswer,
}: {
  answers: readonly Answer[];
  disabled: boolean;
  /** Null: it was never a dart. */
  onAnswer: (dart: Dart | null) => void;
}) {
  return (
    <div className="remote-actions fix-row" role="group" aria-label="What it was">
      {answers.map(({ to, result }) => {
        const name = to === null ? "No dart" : to === "MISS" ? "Miss" : to;
        // Begins with all that stands on the button, so that people can also say it.
        const shown = result ? `${name} ${result}` : name;
        return (
          <Button
            key={name}
            disabled={disabled}
            aria-label={to === null || to === "MISS" ? shown : `${shown}, ${spokenSegment(to)}`}
            className={to === null ? "fix-row__none" : undefined}
            onClick={() => onAnswer(to && { segment: to })}
          >
            {name} {result && <small>{result}</small>}
          </Button>
        );
      })}
    </div>
  );
}
