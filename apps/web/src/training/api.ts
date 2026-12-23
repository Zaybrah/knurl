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
}

export interface TrainingEvening {
  id: string;
  from: number;
  to: number;
  pictures: number;
  bytes: number;
  /** Their numbers, in the order in which they are called A, B and so on. */
  phones: number[];
  testOnly: boolean;
  going: boolean;
  /** `changed`: a picture or a change of the score came after the last download. */
  downloaded: "yes" | "changed" | "no";
}

export interface TrainingPhone {
  id: number;
  addedAt: number;
  /** False once it was removed: it is only here for its pictures. */
  on: boolean;
  pictures: number;
  last: number | null;
}

/** `code`: this code or key isn't right (any more). */
export type TrainingProblem = "code" | "too-many" | "missing" | "too-large" | "offline" | "failed";

export class TrainingError extends Error {
  constructor(
    readonly problem: TrainingProblem,
    /** With "too-many": seconds to wait, if the server says so. */
    readonly wait: number | null = null,
  ) {
    super(`Training pictures: ${problem}`);
  }
}

const PROBLEMS: Record<number, TrainingProblem> = { 401: "code", 404: "missing", 413: "too-large", 429: "too-many" };

/** Whoever asks: the owner with the private code, or a phone with its own key. */
export type Asker = { code: string } | { key: string };

/** Sends it in a header: addresses end up in logs and in the browser's history. */
export async function askTraining<T = void>(
  asker: Asker,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path = "",
  body?: object,
): Promise<T> {
  const secret = "code" in asker ? asker.code : asker.key;
  // Anything else can't be right, and can't be sent in a header either.
  if (!/^[\x21-\x7e]+$/.test(secret)) throw new TrainingError("code");
  let res: Response;
  try {
    res = await fetch(`/api/training${path}`, {
      method,
      cache: "no-store",
      headers: {
        authorization: `${"code" in asker ? "Code" : "Bearer"} ${secret}`,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new TrainingError("offline");
  }
  if (!res.ok) {
    const wait = Number(res.headers.get("retry-after"));
    throw new TrainingError(PROBLEMS[res.status] ?? "failed", wait > 0 ? wait : null);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Whether this server collects training pictures at all. Throws when it can't be reached. */
export async function trainingExists(): Promise<boolean> {
  const res = await fetch("/api/training", { cache: "no-store" });
  return res.status !== 404;
}
