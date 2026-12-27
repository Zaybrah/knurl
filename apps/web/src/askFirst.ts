import { fromSnapshot, type GameSnapshot } from "@knurl/protocol";
import { GameError, dartsLostBy, type Dart } from "@knurl/rules";

/** A press this soon after the question is the second half of a double tap: nobody has read it by then. */
export const READ_MS = 500;

/** With the rest of the question this just fits on the two lines of the remote at 320 px. */
const WHAT = {
  won: "That's a win",
  back: "Then it's no win any more",
  bust: "That's a bust",
};

/** Beside the small picture on a camera phone there are two lines for it at 320 px. */
const WHAT_ON_CAMERA = {
  won: "That's a win",
  back: "Then it's no win",
  bust: "That's a bust",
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
  const slot = slotKey(snapshot.id, turn, index);
  const about = `${slot} ${dart?.segment ?? "none"} ${what}`;
  if (asked?.about === about) return now - asked.at < READ_MS ? asked : null;
  // As it stands in the score, or on the button.
  const answer = !dart ? "No dart" : dart.segment === "MISS" ? "Miss" : dart.segment;
  const text = `${WHAT[what]}, and the darts after it go. Tap ${answer} again to do that.`;
  const line = `${WHAT_ON_CAMERA[what]}, and darts after it go.`;
  const onCamera = { status: `Tap ${answer} again`, line, asks: true } as const;
  return { slot, text, onCamera, about, at: now };
}
