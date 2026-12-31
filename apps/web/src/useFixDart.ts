import type { Dart, GameState, Segment } from "@knurl/rules";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { askFirst, slotKey, type Question } from "./askFirst";
import {
  answersFor,
  beginsWith,
  canPutBack,
  changed,
  commandFor,
  dartsOf,
  missingDart,
  onCamera,
  outcome,
  stillChosen,
  type Chosen,
  type DartRef,
  type Fixed,
  type PutBack,
} from "./fixDart";
import type { RoomConnection } from "./useRoom";

/** After an answer other buttons come back under the finger, and a double tap would press one of those. */
export const SETTLE_MS = 700;
/** Nobody holds a camera phone. A dart that somebody tapped later on would change the one that was chosen before. */
const CHOSEN_MS = 20_000;
/** As long as such a text stays on a remote. */
const CHANGED_MS = 10_000;

/** Only for what happens at a tap, never while a page is drawn. */
const clock = () => performance.now();

/**
 * Fixing a dart in the score: which one somebody chose, what it probably was, and what became of it. `game`: what the
 * page shows. `isCamera`: on a camera's page. There it is only for the turn that is on, or for `check` (see stillChosen),
 * and a choice doesn't last.
 */
export function useFixDart<Ref extends DartRef>(
  room: RoomConnection,
  game: GameState | null,
  isCamera = false,
  check: number | null = null,
) {
  const { snapshot } = room;
  // Without it, the server takes a camera's command for something that the camera saw.
  const source = isCamera ? ({ source: "manual" } as const) : {};
  const [chosen, setChosen] = useState<Chosen<Ref> | null>(null);
  // A correction that takes later darts away needs a second press.
  const [asked, setAsked] = useState<Question | null>(null);
  /** What the server was asked, and what it knew then. */
  const [sent, setSent] = useState<{
    ref: DartRef;
    now: readonly Segment[];
    fixed: Fixed;
    before: Pick<RoomConnection, "snapshot" | "error" | "dartsChanged">;
  } | null>(null);
  const [fixed, setFixed] = useState<Fixed | null>(null);
  const answeredAt = useRef(-Infinity);
  // The board comes where the names were, and somebody can still have a finger there.
  const forBull = room.bull !== null;
  useLayoutEffect(() => (forBull ? () => void (answeredAt.current = clock()) : undefined), [forBull]);

  const is = chosen && stillChosen(chosen, game, snapshot?.id, isCamera, check);
  const selected = is === "there" ? chosen!.ref : null;
  if (chosen && !selected) {
    setChosen(null);
    if (is === "changed") setFixed(changed());
  }

  useEffect(() => {
    if (!isCamera || !selected) return;
    const timer = setTimeout(() => setChosen(null), CHOSEN_MS);
    return () => clearTimeout(timer);
  }, [isCamera, selected, asked]);
  useEffect(() => {
    if (!isCamera || !fixed) return;
    const timer = setTimeout(() => setFixed(null), CHANGED_MS);
    return () => clearTimeout(timer);
  }, [isCamera, fixed]);

  // Only said once the server has done it.
  if (sent) {
    const { ref, now, before } = sent;
    if (room.dartsChanged !== before.dartsChanged) {
      setSent(null);
      setFixed(changed());
    } else if (snapshot?.id !== ref.game || (room.error !== null && room.error !== before.error)) setSent(null);
    else if (snapshot !== before.snapshot && beginsWith(dartsOf(room.game, ref.turn), now)) {
      setSent(null);
      setFixed(sent.fixed);
    }
  }

  const missing = selected?.turn === check ? missingDart(game, check, room.fourthHit) : null;
  const question = selected && asked?.slot === slotKey(selected.game, selected.turn, selected.index) ? asked : null;
  return {
    selected,
    /** Chooses a dart, or cancels when it was chosen already. */
    choose: (ref: Ref) => {
      setAsked(null);
      setFixed(null);
      const isThis = selected?.turn === ref.turn && selected.index === ref.index;
      setChosen(isThis ? null : { ref, was: dartsOf(game, ref.turn) });
    },
    cancel: () => setChosen(null),
    answers: selected && snapshot && game ? answersFor(snapshot, game, selected, missing) : [],
    /** False when it asks something first. */
    answer: (to: Dart | null): boolean => {
      if (!selected || !snapshot || !game) return false;
      const asks = askFirst(snapshot, selected, to, asked, clock());
      setAsked(asks);
      if (asks) return false;
      room.send(commandFor(snapshot, chosen!, to, source));
      const result = outcome(snapshot, game, selected, to);
      if (result) setSent({ ref: selected, ...result, before: room });
      answeredAt.current = clock();
      setChosen(null);
      return true;
    },
    question: question?.text ?? null,
    /** What a camera phone says about it. */
    onCamera: onCamera(selected, question, fixed, missing),
    /** What to say, after the server has done it or refused it. */
    fixed,
    canPutBack: (back: PutBack | undefined): back is PutBack =>
      back !== undefined &&
      room.status === "open" &&
      snapshot !== null &&
      game !== null &&
      // One that was just thrown here isn't in the snapshot yet.
      (back.again || room.pending.length === 0) &&
      canPutBack(back, snapshot, game),
    /** Not one with `again`: the page throws that itself, as any dart. */
    putBack: ({ game: id, turn, index, dart }: PutBack) => {
      const was = { game: id, darts: dartsOf(game, turn) };
      // A dart can be on its way here.
      room.send({ type: "correct", turn, index, dart, was, takesNone: true, ...source });
    },
    /** For another button that brings other ones under the finger. */
    settle: () => {
      answeredAt.current = clock();
      setChosen(null);
    },
    /** Whether a tap now can be the second half of a double tap on an answer. */
    isSettling: () => clock() - answeredAt.current < SETTLE_MS,
  };
}
