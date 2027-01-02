import type { ServerMessage } from "@knurl/protocol";
import type { BoardPhone } from "@knurl/protocol/board-session";
import { CameraLog, LastCheck, type About, type LogEvents } from "../cameraLog";
import type { LostPage } from "../openNote";
import type { Outbox } from "./outbox";

/** A part goes to the server this often, or when it is this large. Less often would lose more when the page is closed. */
const PART = { bytes: 60_000, everyMs: 30_000 };
/** A browser that closes the page by itself mostly does so in its first minute, and then the last seconds say why. */
const FIRST = { forMs: 2 * 60_000, everyMs: 5000 };

/**
 * The camera log that goes to the server by itself: one for each game, in parts, through the same outbox as the pictures.
 * Only while a game goes on and the camera model looks. What someone records by hand is another log, and stays on the
 * phone.
 */
export class GameLog implements LogEvents {
  /** `named`: it says what kind of phone it is. */
  private log: { of: CameraLog; game: string; named?: true } | null = null;
  /** The game that is being played, and what the server last said about it. */
  private playing: { game: string; state: ServerMessage } | null = null;
  private allowed = false;
  /** Where this phone is, for a match between two homes. */
  private welcome: Extract<ServerMessage, { type: "welcome" }> | null = null;
  /** The page before this one, until the first log has it. */
  private lost: LostPage | null = null;
  /** Of the page, for the log of each game. */
  private readonly lastCheck = new LastCheck();
  private readonly part: { bytes: number; everyMs: number };
  /** Everything from before this is thrown away: someone deleted it. */
  private since = -Infinity;

  constructor(
    private readonly room: string,
    private readonly outbox: Pick<Outbox, "add" | "takes" | "deletes">,
    private readonly about: () => About,
    /** Whether it records now. */
    private readonly changed: (recording: boolean) => void = () => undefined,
    private readonly now: () => number = Date.now,
    /** What kind of phone it is. Null while that isn't known, and when nobody was told about it. */
    private readonly device: () => BoardPhone | null = () => null,
  ) {
    const opened = now();
    this.part = {
      bytes: PART.bytes,
      get everyMs() {
        return now() - opened < FIRST.forMs ? FIRST.everyMs : PART.everyMs;
      },
    };
  }

  lostPage(page: LostPage): void {
    if (this.log) this.log.of.lostPage(page);
    else this.lost = page;
  }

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
    // Also without a log: finding out takes a moment, and then it's there when one begins.
    const device = this.log?.named || !this.allowed ? null : this.device();
    if (!this.log && this.allowed && this.playing && this.outbox.takes()) this.begin(this.playing);
    if (this.log && device) {
      this.log.named = true;
      this.log.of.device(device);
    }
    this.log?.of.frame(...look);
  }
  who(...a: Parameters<CameraLog["who"]>): void {
    this.log?.of.who(...a);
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
  told(...a: Parameters<CameraLog["told"]>): void {
    this.log?.of.told(...a);
  }
  twenty(...a: Parameters<CameraLog["twenty"]>): void {
    if (this.log) this.log.of.twenty(...a);
    else this.lastCheck.heard(...a, this.now());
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
    this.lastCheck.forget();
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
    const of = new CameraLog(pieces, this.now, Infinity, this.part, this.lastCheck);
    this.log = { of, game };
    of.start(this.about(), true);
    if (this.lost) of.lostPage(this.lost);
    this.lost = null;
    if (this.welcome) of.received(this.welcome);
    // How the game stands. It can have begun long before this.
    of.received(state);
    this.changed(true);
  }
}
