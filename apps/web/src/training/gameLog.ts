import type { ServerMessage } from "@knurl/protocol";
import { CameraLog, type About, type LogEvents } from "../cameraLog";
import type { Outbox } from "./outbox";

/** A part goes to the server this often, or when it is this large. Less often would lose more when the page is closed. */
const PART = { bytes: 60_000, everyMs: 30_000 };

/**
 * The camera log that goes to the server by itself: one for each game, in parts, through the same outbox as the pictures.
 * Only while a game goes on and the camera model looks. What someone records by hand is another log, and stays on the
 * phone.
 */
export class GameLog implements LogEvents {
  private log: { of: CameraLog; game: string } | null = null;
  /** The game that is being played, and what the server last said about it. */
  private playing: { game: string; state: ServerMessage } | null = null;
  private allowed = false;
  /** Where this phone is, for a match between two homes. */
  private welcome: Extract<ServerMessage, { type: "welcome" }> | null = null;
  /** Everything from before this is thrown away: someone deleted it. */
  private since = -Infinity;

  constructor(
    private readonly room: string,
    private readonly outbox: Pick<Outbox, "add" | "takes" | "deletes">,
    private readonly about: () => About,
    /** Whether it records now. */
    private readonly changed: (recording: boolean) => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** Only after someone said yes to it, and while it can be turned off. */
  allow(allowed: boolean): void {
    this.allowed = allowed;
    if (!allowed) this.end();
  }

  received(m: ServerMessage): void {
    if (m.type === "welcome") this.welcome = m;
    if (m.type !== "state") return this.log?.of.received(m);
    const game = m.game && !m.game.summary.finished ? m.game.id : null;
    // The last dart of a game is in the state that says that it is over.
    if (this.log && m.game?.id === this.log.game) this.log.of.received(m);
    if (this.log && this.log.game !== game) this.end();
    this.playing = game === null ? null : { game, state: m };
  }

  frame(...look: Parameters<CameraLog["frame"]>): void {
    if (!this.log && this.allowed && this.playing && this.outbox.takes()) this.begin(this.playing);
    this.log?.of.frame(...look);
  }
  sent(...a: Parameters<CameraLog["sent"]>): void {
    this.log?.of.sent(...a);
  }
  saw(...a: Parameters<CameraLog["saw"]>): void {
    this.log?.of.saw(...a);
  }
  leftOut(...a: Parameters<CameraLog["leftOut"]>): void {
    this.log?.of.leftOut(...a);
  }
  twenty(...a: Parameters<CameraLog["twenty"]>): void {
    this.log?.of.twenty(...a);
  }
  light(...a: Parameters<CameraLog["light"]>): void {
    this.log?.of.light(...a);
  }

  /** What is still in memory goes to the outbox: the page may close. */
  store(): void {
    void this.log?.of.store();
  }

  /** The camera stopped, or the game is over. What there is still goes. */
  end(): void {
    if (!this.log) return;
    void this.log.of.stop();
    this.log = null;
    this.changed(false);
  }

  /** Someone deleted everything of this phone, or turned it off: also what was still being collected. */
  discard(): void {
    this.since = this.now();
    if (!this.log) return;
    // Not `end`: that still writes a line and stores it, and then something new would be sent right after the delete.
    void this.log.of.clear();
    this.log = null;
    this.changed(false);
  }

  private begin({ game, state }: { game: string; state: ServerMessage }): void {
    const atBoard = this.welcome?.board;
    const pieces = {
      add: async (text: string) => {
        // Stored by the log just before someone deleted everything, and only here now.
        const { t } = JSON.parse(text.slice(0, text.indexOf("\n"))) as { t: number };
        if (t > this.since) {
          const deletes = this.outbox.deletes();
          await this.outbox.add({
            log: { room: this.room, ...(atBoard && { atBoard }), game, deletes },
            at: this.now(),
            text,
          });
        }
        return 0;
      },
      // The outbox looks after them from here on.
      list: () => Promise.resolve([]),
      remove: () => Promise.resolve(),
      read: () => Promise.resolve([]),
    };
    const of = new CameraLog(pieces, this.now, Infinity, PART);
    this.log = { of, game };
    of.start(this.about(), true);
    if (this.welcome) of.received(this.welcome);
    // How the game stands. It can have begun long before this.
    of.received(state);
    this.changed(true);
  }
}
