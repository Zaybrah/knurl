import { isComputer, type Dart, type GameState } from "@knurl/rules";
import { Button, DartSlots } from "@knurl/ui";
import { useEffect, useRef } from "react";
import { currentTurn, slotsFor } from "../format";
import type { TakenBack } from "../undo";
import type { useFixDart } from "../useFixDart";
import { FixRow } from "./FixRow";

/** Under the result of a game: a wrong dart can have won it. `says`: what became of the last one that was fixed. */
export function NotRight({
  game,
  fix,
  says,
  connected,
  onChoose,
  undo = null,
}: {
  game: GameState;
  fix: Pick<ReturnType<typeof useFixDart>, "selected" | "question" | "answers" | "answer">;
  says: string | null;
  connected: boolean;
  onChoose: (index: number) => void;
  /** What Undo takes back. Not on a camera phone. */
  undo?: { back: TakenBack; press: () => void } | null;
}) {
  const text = useRef<HTMLParagraphElement>(null);
  const block = useRef<HTMLElement>(null);
  const { selected } = fix;
  // On a camera phone there is a large picture above it, and nothing where the answers come.
  const makesRoom = selected !== null && !undo;
  useEffect(() => {
    if (makesRoom) block.current?.scrollIntoView({ block: "nearest" });
  }, [makesRoom]);
  const last = currentTurn(game);
  const { config } = game.log;
  // Those of the computer can't be wrong.
  const hasDarts = last.darts.length > 0 && !isComputer(config, last.player);
  if (!hasDarts && !undo) return null;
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
          label={`Last visit, ${config.players[last.player]}`}
        />
      )}
      {selected ? (
        <FixRow answers={fix.answers} disabled={!connected} onAnswer={answer} />
      ) : (
        undo && (
          <Button block disabled={!connected} onClick={undo.press}>
            {undo.back.what === "next"
              ? `Back to ${config.players[undo.back.player]}'s turn`
              : undo.back.what === "total"
                ? "Undo last visit"
                : "Undo last dart"}
          </Button>
        )
      )}
    </section>
  );
}
