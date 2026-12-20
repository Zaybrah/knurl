import { canCheckOut, visitProblem, type EnteredVisit, type X01Config, type X01State } from "@knurl/rules";
import { Button } from "@knurl/ui";
import { Delete, Undo2 } from "lucide-react";
import { useState } from "react";

/** Common visit scores, one tap each. */
export const QUICK_SCORES = [26, 41, 45, 60, 81, 85, 100, 140, 180] as const;

const BUST: EnteredVisit = { total: 0, darts: 3, bust: true };

/**
 * Scores a whole visit as one number: a number pad, common scores, Bust, Undo and the checkout. Totals that
 * can't be what happened are explained (through onProblem) instead of sent; a checkout asks how many
 * darts it took when that isn't clear from the score.
 */
export function TotalPad({
  game,
  disabled,
  onVisit,
  onProblem,
  onUndo,
  canUndo,
}: {
  game: X01State;
  disabled: boolean;
  onVisit: (visit: EnteredVisit) => void;
  /** Why the last total was refused, or null once there is nothing to explain. */
  onProblem: (problem: string | null) => void;
  /** Undo sits in the pad, so the pad and its actions fit one short screen. */
  onUndo: () => void;
  canUndo: boolean;
}) {
  const [typed, setTyped] = useState("");
  // A checkout waiting for its number of darts.
  const [asking, setAsking] = useState<number[] | null>(null);
  const p = game.currentPlayer;
  const remaining = game.remaining[p]!;
  const at = { remaining, opened: game.opened[p]!, config: game.log.config as X01Config };
  const checkout = canCheckOut(at, 3);

  const done = (visit: EnteredVisit) => {
    setTyped("");
    setAsking(null);
    onProblem(null);
    onVisit(visit);
  };
  const submit = (total: number, visit: EnteredVisit = { total, darts: 3 }) => {
    if (total === remaining && !visit.bust) {
      const options = [1, 2, 3].filter((darts) => visitProblem(at, { total, darts }) === null);
      if (options.length === 0) return onProblem(visitProblem(at, { total, darts: 3 }));
      // Only one number of darts fits (170 always takes three): nothing to ask.
      if (options.length === 1) return done({ total, darts: options[0]! });
      onProblem(null);
      return setAsking(options);
    }
    const why = visitProblem(at, visit);
    if (why) return onProblem(why);
    done(visit);
  };
  const press = (digit: string) => {
    onProblem(null);
    setTyped((t) => (t.length >= 3 ? t : t === "0" ? digit : t + digit));
  };
  // The suggested route's number of darts is the likely answer to "How many darts?".
  const likely = asking?.includes(game.checkout?.length ?? 0) ? game.checkout!.length : asking?.at(-1);
  const value = typed === "" ? null : Number(typed);
  const digit = (d: string) => (
    <Button key={d} disabled={disabled} onClick={() => press(d)}>
      {d}
    </Button>
  );
  const left = value !== null && value <= remaining ? remaining - value : null;

  if (asking) {
    return (
      <section className="total-pad" aria-label="Checkout">
        <p className="total-question" id="darts-question">
          Checkout {remaining}. How many darts?
        </p>
        <div className="total-darts" role="group" aria-labelledby="darts-question">
          {[1, 2, 3].map((n) => (
            <Button
              key={n}
              variant={n === likely ? "primary" : "secondary"}
              disabled={disabled || !asking.includes(n)}
              onClick={() => done({ total: remaining, darts: n })}
            >
              {n === 1 ? "1 dart" : `${n} darts`}
            </Button>
          ))}
        </div>
        <Button variant="ghost" onClick={() => setAsking(null)}>
          Cancel
        </Button>
      </section>
    );
  }

  return (
    <section className="total-pad" aria-label="Enter the visit's score">
      <div className="total-entry">
        <output className="total-value" aria-live="polite" data-testid="total-value">
          {typed === "" ? <span className="total-placeholder">Score</span> : typed}
        </output>
        {typed !== "" ? (
          <span className="total-left">{left !== null ? `${left} left` : ""}</span>
        ) : (
          checkout && (
            // Outlined, so Enter stays the one filled button on the pad.
            <Button variant="ghost" className="total-checkout" disabled={disabled} onClick={() => submit(remaining)}>
              Checkout {remaining}
            </Button>
          )
        )}
      </div>
      <div className="total-quick" role="group" aria-label="Common scores">
        {QUICK_SCORES.map((n) => (
          <Button key={n} disabled={disabled} onClick={() => submit(n)}>
            {n}
          </Button>
        ))}
      </div>
      {/* 1 2 3 Delete / 4 5 6 Bust / 7 8 9 Undo / 0 Enter */}
      <div className="total-keys" role="group" aria-label="Number pad">
        {["1", "2", "3"].map(digit)}
        <Button
          aria-label="Delete last digit"
          disabled={disabled || typed === ""}
          onClick={() => {
            onProblem(null);
            setTyped((t) => t.slice(0, -1));
          }}
        >
          <Delete aria-hidden="true" />
        </Button>
        {["4", "5", "6"].map(digit)}
        <Button variant="danger" disabled={disabled} onClick={() => submit(0, BUST)}>
          Bust
        </Button>
        {["7", "8", "9"].map(digit)}
        <Button id="remote-undo" className="total-undo" onClick={onUndo} disabled={!canUndo}>
          <Undo2 aria-hidden="true" /> Undo
        </Button>
        <Button className="total-wide" disabled={disabled} onClick={() => press("0")}>
          0
        </Button>
        <Button
          variant="primary"
          className="total-wide"
          aria-label={value === null ? "Enter score" : `Enter ${value}`}
          disabled={disabled || value === null}
          onClick={() => submit(value!)}
        >
          Enter
        </Button>
      </div>
    </section>
  );
}
