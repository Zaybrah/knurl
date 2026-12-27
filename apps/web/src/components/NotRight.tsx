import type { Dart, GameState } from "@knurl/rules";
import { Button, DartSlots } from "@knurl/ui";
import { useEffect, useRef } from "react";
import { currentTurn, slotsFor } from "../format";
import type { useFixDart } from "../useFixDart";
import { FixRow } from "./FixRow";

/** Under the result of a game: a wrong dart can have won it. `says`: what became of the last one that was fixed. */
export function NotRight({
  game,
  fix,
  says,
  connected,
  onChoose,
  onUndo,
}: {
  game: GameState;
  fix: Pick<ReturnType<typeof useFixDart>, "selected" | "question" | "answers" | "answer">;
  says: string | null;
  connected: boolean;
  onChoose: (index: number) => void;
  /** Takes back the last dart, or the last visit when that was entered as a total. Not on a camera phone. */
  onUndo?: () => void;
}) {
  const text = useRef<HTMLParagraphElement>(null);
  const block = useRef<HTMLElement>(null);
  const { selected } = fix;
  // On a camera phone there is a large picture above it, and nothing where the answers come.
  const makesRoom = selected !== null && !onUndo;
  useEffect(() => {
    if (makesRoom) block.current?.scrollIntoView({ block: "nearest" });
  }, [makesRoom]);
  const last = currentTurn(game);
  const hasDarts = last.darts.length > 0;
  if (!hasDarts && !onUndo) return null;
  const answer = (dart: Dart | null) => {
    // The row that had the focus goes.
    if (fix.answer(dart)) text.current?.focus({ preventScroll: true });
  };
  return (
    <section className="not-right" ref={block}>
      <p role="status" ref={text} tabIndex={-1} data-testid="not-right">
        {fix.question ??
          (selected
            ? `What was dart ${selected.index + 1}? Press it below. Tap the dart again to cancel.`
            : (says ?? (
                <>
                  <b>Not right?</b>
                  {hasDarts && " Tap the wrong dart."}
                </>
              )))}
      </p>
      {hasDarts && (
        <DartSlots
          darts={slotsFor(last, game.kind)}
          selected={selected?.index}
          onSlotClick={connected ? onChoose : undefined}
          label={`Last visit, ${game.log.config.players[last.player]}`}
        />
      )}
      {selected ? (
        <FixRow answers={fix.answers} disabled={!connected} onAnswer={answer} />
      ) : (
        onUndo && (
          <Button block disabled={!connected} onClick={onUndo}>
            {last.entered ? "Undo last visit" : "Undo last dart"}
          </Button>
        )
      )}
    </section>
  );
}
