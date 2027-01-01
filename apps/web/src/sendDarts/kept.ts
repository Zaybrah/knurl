import type { BoardPhone, BoardPicture, BoardTimes } from "@knurl/protocol/board-session";
import type { Told } from "@knurl/protocol/training";
import { browserStore, done } from "../browserStore";
import type { Broke } from "./turns";

/** What the phone keeps of a session that isn't sent yet, for at most two days. */
export interface KeptSession {
  id: string;
  /** The phone's own, for everything after the yes. */
  key: string;
  /** See TrainingKey. */
  deletes: number;
  /** Of the link: with it the phone comes in again when somebody stopped it meanwhile. */
  token: string;
  /** This board was sent before, so no photos are needed. */
  before: boolean;
  /** What the yes was to. */
  told: Told;
  /** Until when pictures can be made, and until when they can be sent. */
  takes: number;
  until: number;
  /** Where the page is, to go on there. */
  step: Step;
  /** How many of the four photos are done or skipped. */
  photos: number;
  /** The turn that is going on, and after which one it's enough. */
  turn: number;
  turns: number;
  /** What the server has. */
  sent: string[];
  times: Omit<BoardTimes, "session" | "phone">;
  /** Of the last camera that it threw with. Only after a yes to a text that names it. */
  camera?: BoardPhone["camera"];
  /** The browser closed the page while the camera was on: from then on it asks for the usual picture. */
  small?: true;
  /** Somebody wanted to delete it, and that didn't work yet: nothing more goes until they say so. */
  holds?: boolean;
  /**
   * Something came in between while somebody threw, so darts that no picture shows can still be in the board. See Broke: whether
   * the turn before this one ended by it, or this one begins again, or neither.
   */
  doubts?: Broke;
}
export type Step = "photos" | "stand" | "throw" | "look" | "sent";

export type Seen = Pick<BoardPicture, "board" | "tips" | "model" | "from">;
/** What there is to know of a picture without reading it. */
export interface PictureLabel {
  id: number;
  /** 0: a photo of the board. */
  turn: number;
  /** Of the empty board, just before the first dart of this turn. */
  empty?: true;
  /** Its place in the session. A picture of a turn gets one when it's sent: somebody can delete one before that. */
  place: string | null;
  at: number;
}
export interface KeptPicture extends PictureLabel {
  seen: Seen;
  jpeg: ArrayBuffer;
}

export const labelOf = ({ id, turn, empty, place, at }: KeptPicture): PictureLabel => ({
  ...{ id, turn, place, at },
  ...(empty && { empty }),
});

/** Where all this is kept. */
export interface Cupboard {
  session: () => Promise<KeptSession | null>;
  saveSession: (s: KeptSession) => Promise<void>;
  labels: () => Promise<PictureLabel[]>;
  read: (id: number) => Promise<KeptPicture | undefined>;
  save: (p: KeptPicture) => Promise<void>;
  remove: (ids: number[]) => Promise<void>;
  /** All of it. */
  clear: () => Promise<void>;
}

const SESSION = "session";
export function browserCupboard(): Cupboard {
  const run = browserStore("knurl-send-darts", "kept");
  return {
    session: () =>
      run("readonly", async (s) => (await done(s.get(SESSION) as IDBRequest<KeptSession | undefined>)) ?? null),
    saveSession: (session) => run("readwrite", async (s) => void (await done(s.put(session, SESSION)))),
    labels: () =>
      run("readonly", async (s) => {
        const ids = (await done(s.getAllKeys())).filter((key) => typeof key === "number");
        const all: PictureLabel[] = [];
        // One at a time: together they can be 50 MB.
        for (const key of ids) all.push(labelOf(await done(s.get(key) as IDBRequest<KeptPicture>)));
        return all;
      }),
    read: (id) => run("readonly", (s) => done(s.get(id) as IDBRequest<KeptPicture | undefined>)),
    save: (p) => run("readwrite", async (s) => void (await done(s.put(p, p.id)))),
    remove: (ids) => run("readwrite", async (s) => void (await Promise.all(ids.map((id) => done(s.delete(id)))))),
    clear: () => run("readwrite", async (s) => void (await done(s.clear()))),
  };
}
