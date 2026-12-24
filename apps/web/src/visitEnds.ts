import type { ServerMessage } from "@knurl/protocol";
import type { Detector, DetectorEvent } from "@knurl/protocol/detector";

type Count = Required<Pick<Detector, "visitOver" | "visitBack">> & Pick<Detector, "takenBack">;
type State = Extract<ServerMessage, { type: "state" }>;

/** The darts of the turn that is being played. None in a turn that was entered as a total. */
const dartsNow = (game: State["game"]) => {
  const turn = game?.turns?.at(-1);
  return Array.isArray(turn) ? turn : [];
};

/**
 * Tells the camera's own count when a person ended the visit, with Darts out here or Next on another device, and when
 * someone took that back. Otherwise a visit that got stuck, for example on something that the model takes for a dart,
 * stays stuck. A takeout that another camera saw doesn't count: this one will see it too, and the server sorts it out.
 * Unless this one doesn't know whether the darts are out: then the other one is the answer, also when that came first.
 * Otherwise the next player's darts would go to the visit that it still holds. It also says which dart someone took back.
 */
export function visitEnds() {
  let counts: readonly Count[] = [];
  let now: { game: string; turn: number; darts: ReturnType<typeof dartsNow> } | null = null;
  /** The visit that the count still holds, since a person ended it. */
  let over: number | null = null;
  let unsure = false;
  /** The visit that another camera ended, while the count may still hold darts of it. */
  let past: number | null = null;
  let me: string | undefined;
  const end = (turn: number) => {
    unsure = false;
    past = null;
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
      if (m.type === "welcome") me = m.clientId;
      if (m.type !== "state") return;
      const before = now;
      now = m.game && { game: m.game.id, turn: m.game.summary.turnIndex, darts: dartsNow(m.game) };
      if (now?.game !== before?.game) over = past = null;
      if (!now || !before || now.game !== before.game || !m.cause) return;
      const { command, by } = m.cause;
      if (command.type === "undo") {
        if (past !== null && now.turn <= past) past = null;
        const gone = now.turn === before.turn ? before.darts[now.darts.length] : undefined;
        if (gone?.x !== undefined && gone.y !== undefined)
          for (const c of counts) c.takenBack?.({ x: gone.x, y: gone.y });
        if (over === null || now.turn > over) return;
        over = null;
        for (const c of counts) c.visitBack();
      } else if (now.turn > before.turn) {
        if (by.role !== "camera" || unsure) end(before.turn);
        else if (by.clientId !== me) past ??= before.turn;
      }
    },
    /** The camera counted a dart or saw the board empty, so there is nothing to take back any more. */
    event: (e: DetectorEvent) => {
      if (e.type === "unsure") {
        unsure = e.unsure;
        if (unsure && past !== null) end(past);
        return;
      }
      if (e.type !== "status" || e.status === "starting") {
        over = past = null;
        unsure = false;
      }
    },
  };
}
