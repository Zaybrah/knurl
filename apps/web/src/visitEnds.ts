import type { ServerMessage } from "@knurl/protocol";
import type { Detector, DetectorEvent } from "@knurl/protocol/detector";

type Count = Required<Pick<Detector, "visitOver" | "visitBack">>;

/**
 * Tells the camera's own count when a person ended the visit, with Darts out here or Next on another device, and when
 * someone took that back. Otherwise a visit that got stuck, for example on something that the model takes for a dart,
 * stays stuck. A takeout that another camera saw doesn't count: this one will see it too, and the server sorts it out.
 */
export function visitEnds() {
  let counts: readonly Count[] = [];
  let now: { game: string; turn: number } | null = null;
  /** The visit that the count still holds, since a person ended it. */
  let over: number | null = null;
  const end = (turn: number) => {
    // The first one: after two Nexts in a row, one undo doesn't bring the darts of this visit back.
    over ??= turn;
    for (const c of counts) c.visitOver();
  };
  return {
    /** Who has to know. */
    follow: (...all: readonly Count[]) => {
      counts = all;
    },
    /** Darts out on this phone's own page, in this turn. */
    clear: end,
    /** A person says that the board is empty: what the camera sees there is old. No undo brings that back. */
    boardIsEmpty: () => end(-1),
    received: (m: ServerMessage) => {
      if (m.type !== "state") return;
      const before = now;
      now = m.game && { game: m.game.id, turn: m.game.summary.turnIndex };
      if (now?.game !== before?.game) over = null;
      if (!now || !before || now.game !== before.game || !m.cause) return;
      if (m.cause.command.type === "undo") {
        if (over === null || now.turn > over) return;
        over = null;
        for (const c of counts) c.visitBack();
      } else if (now.turn > before.turn && m.cause.by.role !== "camera") end(before.turn);
    },
    /** The camera counted a dart or saw the board empty, so there is nothing to take back any more. */
    event: (e: DetectorEvent) => {
      if (e.type !== "status" || e.status === "starting") over = null;
    },
  };
}
