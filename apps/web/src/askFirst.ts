import { fromSnapshot, type GameSnapshot } from "@knurl/protocol";
import { GameError, dartsLostBy, windowState, type Dart } from "@knurl/rules";

/** A press this soon after the question is the second half of a double tap: nobody has read it by then. */
export const READ_MS = 500;

/** With the rest of the question this just fits on the two lines of the remote at 320 px. */
const WHAT = {
  won: "That's a win",
  back: "Then it's no win any more",
  bust: "That's a bust",
  made: "That's a checkout",
};

/** Beside the small picture on a camera phone there are two lines for it at 320 px. */
const WHAT_ON_CAMERA = {
  won: "That's a win",
  back: "Then it's no win",
  bust: "That's a bust",
  made: "That's a checkout",
};

/** A longer one would take a third line. */
export const cut = (name: string) => {
  const letters = Array.from(name);
  return letters.length > 10 ? `${letters.slice(0, 10).join("")}…` : name;
};

/** What a camera phone says beside its picture. With the phone on its side only `status` shows, unless it `asks`. */
export interface PhoneText {
  status: string;
  line: string;
  asks?: true;
}

export interface Question {
  /** The dart in the score that it is about. */
  slot: string;
  text: string;
  onCamera: PhoneText;
  /** The answer that was pressed, with what it does: anything else is another question. */
  about: string;
  at: number;
}

export const slotKey = (game: string, turn: number, index: number) => `${game} ${turn} ${index}`;

/**
 * What to ask before a correction that takes away darts thrown after it: nothing brings those back. Null when it can be
 * done, because it takes none away or because the same answer was pressed again. `asked`: the last question.
 */
export function askFirst(
  snapshot: GameSnapshot,
  { turn, index }: { turn: number; index: number },
  /** Null: it was never a dart. */
  dart: Dart | null,
  asked: Question | null,
  now: number,
): Question | null {
  let lost: ReturnType<typeof dartsLostBy>;
  try {
    lost = dartsLostBy(fromSnapshot(snapshot), turn, index, dart);
  } catch (e) {
    // The server doesn't have this dart, or not any more. It says so itself.
    if (e instanceof GameError) return null;
    throw e;
  }
  if (lost.darts === 0) return null;
  const what = lost.leg ?? "bust";
  const { config, previous, firstTurn } = snapshot;
  const thrown = turn === previous?.turn ? previous : windowState(fromSnapshot(snapshot)).turns[turn - firstTurn]!;
  // In Cricket somebody else can have won in a later turn then.
  const other = lost.winner === null || lost.winner === thrown.player ? null : cut(config.players[lost.winner]!);
  const slot = slotKey(snapshot.id, turn, index);
  const about = `${slot} ${dart?.segment ?? "none"} ${what}`;
  if (asked?.about === about) return now - asked.at < READ_MS ? asked : null;
  // As it stands in the score, or on the button.
  const answer = !dart ? "No dart" : dart.segment === "MISS" ? "Miss" : dart.segment;
  const many = lost.darts === 1 ? "1 dart" : `${lost.darts} darts`;
  const goes = lost.darts === 1 ? "goes" : "go";
  const [says, line] =
    what === "goal"
      ? [`That changes the next number: ${many} after it ${goes}.`, `The next number changes: ${many} ${goes}.`]
      : [
          `${other === null ? WHAT[what] : `Then ${other} wins`}, and the darts after it go.`,
          `${other === null ? WHAT_ON_CAMERA[what] : `${other} wins`}, and darts after it go.`,
        ];
  const text = `${says} Tap ${answer} again to do that.`;
  const onCamera = { status: `Tap ${answer} again`, line, asks: true } as const;
  return { slot, text, onCamera, about, at: now };
}
