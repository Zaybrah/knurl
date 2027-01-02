import type { BoardPhone } from "@knurl/protocol/board-session";
import type { Told, TrainingReason } from "@knurl/protocol/training";
import type { Turn } from "@knurl/rules";

/** GET /api/training, asked with the private code. */
export interface TrainingOverview {
  /** Bytes. */
  used: number;
  max: number;
  /** Why no more pictures are taken, if they aren't. */
  storage: "ok" | "full" | "disk-full";
  disk: { free: number; total: number; neededFree: number };
  /** Newest first. */
  evenings: TrainingEvening[];
  phones: TrainingPhone[];
  /**
   * A link for another phone that waits to be used. The link itself is only in the answer when it is made. `tries`: with
   * the new camera model in it.
   */
  link: { until: number; tries: boolean } | null;
  /** The AI services that may look at pictures and logs, as the owner named them. Null without any. */
  ai?: string | null;
  /** For everybody who wants to send pictures of their own board. The owner can see it again for as long as it works. */
  dartsLink?: DartsLink | null;
  /** How many bytes can still come in with that link, or with a new one. */
  dartsRoom?: number;
  /** Only when this server asks visitors, or still has something of them. */
  visitors?: OfVisitors;
}

export interface DartsLink {
  token: string;
  until: number;
  /** For how many sessions it is, and how many began. */
  most: number;
  used: number;
  /** `complete`: something was sent, and their time is over. `busy`: it isn't over. `nothing`: there is nothing of it. */
  complete: number;
  busy: number;
  nothing: number;
}

/** Visitors turned their phone on themselves, on the camera page. */
export interface OfVisitors {
  used: number;
  max: number;
  /** Whether the camera page asks now. */
  asks: boolean;
  evenings: TrainingEvening[];
  phones: TrainingPhone[];
}

/** What an evening of visitors may be used for. */
export type Use = "not-yet" | "training" | "testing";

export interface TrainingEvening {
  id: string;
  from: number;
  to: number;
  pictures: number;
  /** Of the pictures. */
  bytes: number;
  /** How much each phone's camera log is, for the phones that sent one. */
  logs: { phone: number; bytes: number }[];
  /** Their numbers, in the order in which they are called A, B and so on. */
  phones: number[];
  /** Those that are only for testing, whatever `testOnly` says. */
  testPhones: number[];
  /** What the owner chose for the evening. */
  testOnly: boolean;
  /** People scored by hand here, so it stays test only. */
  test: boolean;
  /** Not of the owner's phones. `use`: what he chose for it after looking at it. */
  visitors?: true;
  use?: Use;
  /**
   * Somebody sent pictures of their own board. `thrown`: turns with pictures. `before`: this board was sent before.
   * `phone`: on what kind. "old": the yes was to a text that didn't name that. Null: nothing came in about it.
   */
  session?: { photos: number; thrown: number; before: boolean; phone?: BoardPhone | "old" | null };
  /** On what kind of phone the games were, for the phones of which the log says so. */
  kinds?: { phone: number; kind: BoardPhone }[];
  /**
   * What somebody else than the owner said yes to. `ai`: the companies that were named before it, `all`: for all there is of
   * theirs, and `own`: some of it is from a phone that the owner turned on himself. Absent when all of it is.
   */
  told?: { ai: string[]; all: boolean; own: boolean };
  going: boolean;
  /** `changed`: a picture or a change of the score came after the last download. */
  downloaded: "yes" | "changed" | "no";
}

export interface TrainingPhone {
  id: number;
  addedAt: number;
  /** False once it was removed: it is only here for its pictures and logs. */
  on: boolean;
  pictures: number;
  last: number | null;
  /** When the last part of its camera log was made. */
  lastLog: number | null;
  /** Turned on with a link. Then its user says whether it may be trained on: `allows`. */
  link: boolean;
  allows: boolean;
  /** The owner of this server wants it only for testing. */
  strict: boolean;
  visitor?: true;
  /** One of its evenings as a visitor is for testing, and then all of the phone is. */
  tests?: true;
  /** What its user said yes to, for games. */
  yes?: Told;
}

/** What a phone hears about itself. */
export interface OwnPhone {
  id: number;
  pictures: number;
  lastLog: number | null;
  deletes: number;
  link: boolean;
  allows: boolean;
  visitor?: true;
  storage: "ok" | "full" | "disk-full";
}

/** GET /api/training/evenings/:id: in the order they were made. */
export interface EveningPictures {
  id: string;
  from: number;
  to: number;
  /** Goes up with each picture that comes in. */
  version: number;
  /**
   * Only for one of visitors. `test`: people scored by hand. `tests`: its phones that are for testing. `trained`: those
   * of which something was downloaded for training, and when first. The owner's own phones only change at the phone itself:
   * `marked` are those that he keeps for testing, and `open` those that can be trained on.
   */
  visitors?: {
    use: Use;
    test: boolean;
    tests: number[];
    trained: { phone: number; at: number }[];
    marked: number[];
    open: number[];
  };
  testOnly: boolean;
  /** Their numbers, in the order in which they are called A, B and so on. */
  phones: number[];
  /** Of these there is a camera log too. */
  logs: number[];
  /** As they are in the score now. */
  visits: { game: number; turn: number; darts: Turn }[];
  pictures: PictureInfo[];
  /** Somebody sent pictures of their own board. */
  session?: object;
}

export interface PictureInfo {
  id: string;
  phone: number;
  /** 1 for the first game of the evening. */
  game: number;
  /** From 0, over all players. */
  turn: number;
  why: TrainingReason;
  takenAt: number;
  /**
   * The board wasn't found, so it is the whole middle of the camera's view: check it for people. In a board session it's a
   * photo in which a person put the square around the board.
   */
  whole: boolean;
  /** Only in a board session: "photo-1", or "turn-2-0" (the empty board before that turn), "turn-2-1" and so on. */
  place?: string;
}

/**
 * `code`: this code or key isn't right (any more). `gone`: this link doesn't work any more. `changed`: it isn't any more as
 * whoever asks has seen it, or it can't be done now. `refused`: not for this phone. `full`: no room for more. `offline`: no answer, so nobody knows whether the server did what was
 * asked.
 */
export type TrainingProblem =
  "code" | "gone" | "changed" | "refused" | "full" | "too-many" | "missing" | "too-large" | "offline" | "failed";

export class TrainingError extends Error {
  constructor(
    readonly problem: TrainingProblem,
    /** With "too-many": seconds to wait, if the server says so. */
    readonly wait: number | null = null,
  ) {
    super(`Training pictures: ${problem}`);
  }
}

const PROBLEMS: Record<number, TrainingProblem> = {
  ...{
    401: "code",
    403: "refused",
    404: "missing",
    409: "changed",
    410: "gone",
    413: "too-large",
    429: "too-many",
    507: "full",
  },
};

/** A server that takes the connection and never answers. Deleting a lot takes a while. */
const GIVE_UP_MS = 30_000;

/**
 * Whoever asks: the owner with the private code, a phone with its own key, or one that isn't on yet with a link. Null: a
 * visitor's phone that isn't on yet.
 */
export type Asker = { code: string } | { key: string } | { link: string } | null;

export async function askTraining<T = void>(
  asker: Asker,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path = "",
  body?: object,
): Promise<T> {
  // The limit is for all of it: headers can come without the rest.
  const res = await send(asker, method, path, body, AbortSignal.timeout(GIVE_UP_MS));
  const text = await res.text().catch(() => {
    throw new TrainingError("offline");
  });
  return (text ? JSON.parse(text) : undefined) as T;
}

export const trainingPicture = async (code: string, id: string, signal: AbortSignal): Promise<Blob> =>
  (await send({ code }, "GET", `/pictures/${id}`, undefined, signal)).blob();

/** Sends it in a header: addresses end up in logs and in the browser's history. */
async function send(
  asker: Asker,
  method: string,
  path: string,
  body?: object,
  signal?: AbortSignal,
): Promise<Response> {
  const [scheme, secret] = !asker
    ? ["", "nobody"]
    : "code" in asker
      ? ["Code", asker.code]
      : "key" in asker
        ? ["Bearer", asker.key]
        : ["Link", asker.link];
  // Anything else can't be right, and can't be sent in a header either.
  if (!/^[\x21-\x7e]+$/.test(secret)) throw new TrainingError("code");
  let res: Response;
  try {
    res = await fetch(`/api/training${path}`, {
      method,
      cache: "no-store",
      ...(signal && { signal }),
      headers: {
        ...(asker && { authorization: `${scheme} ${secret}` }),
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new TrainingError("offline");
  }
  if (!res.ok) {
    // Knurl always says what is wrong. Anything else comes from something in front of it, such as a proxy during an
    // update, and says nothing about the code, the phone or what was asked.
    const says = (await res.json().catch(() => null)) as { error?: unknown } | null;
    if (typeof says?.error !== "string") throw new TrainingError("offline");
    const wait = Number(res.headers.get("retry-after"));
    throw new TrainingError(PROBLEMS[res.status] ?? "failed", wait > 0 ? wait : null);
  }
  return res;
}

/** Whether this server collects training pictures at all. Throws when it can't be reached. */
export async function trainingExists(): Promise<boolean> {
  const res = await fetch("/api/training", { cache: "no-store" });
  return res.status !== 404;
}
