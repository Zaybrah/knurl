import { afterEach, describe, expect, it, vi } from "vitest";
import { askTraining, TrainingError, trainingExists, type TrainingEvening } from "./api";
import { savedKey, saveKey } from "./phone";
import {
  codeProblem,
  diskText,
  eveningMeta,
  eveningTitle,
  megabytes,
  phoneText,
  pictures,
  spaceText,
  storageWarning,
} from "./words";

afterEach(() => vi.unstubAllGlobals());

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const NOW = at(24, 9);
const evening: TrainingEvening = {
  ...{ id: "ab12", from: at(23, 20), to: at(23, 22, 10), pictures: 184, bytes: 36_800_000, phones: [1, 2] },
  ...{ testOnly: false, going: false, downloaded: "yes" },
};

describe("the words on the page", () => {
  it("says what there is of an evening", () => {
    expect(eveningTitle(evening, NOW)).toBe("Wed 23 December, from 20:00");
    expect(eveningTitle({ from: new Date(2025, 0, 4, 0, 5).getTime() }, NOW)).toBe("Sat 4 January 2025, from 00:05");
    expect(eveningMeta(evening)).toEqual({ line: "184 pictures · 37 MB · phones A and B", download: null });
    expect(eveningMeta({ ...evening, pictures: 1, bytes: 90_000, phones: [4], going: true, downloaded: "no" })).toEqual(
      {
        line: "1 picture · 1 MB · phone A · still going",
        download: "Not downloaded yet",
      },
    );
    expect(eveningMeta({ ...evening, phones: [1, 2, 9], downloaded: "changed" })).toEqual({
      line: "184 pictures · 37 MB · phones A, B and C",
      download: "Changed since the last download",
    });
  });

  it("says what there is of a phone", () => {
    const phone = { id: 1, addedAt: at(23, 19, 42), on: true, pictures: 1412, last: at(24, 8, 10) };
    expect(phoneText(phone, NOW)).toEqual({
      added: "Added 23 December, 19:42",
      pictures: "1,412 pictures · last one today, 08:10",
    });
    expect(phoneText({ ...phone, on: false, last: at(23, 22, 10) }, NOW)).toEqual({
      added: "Removed. Added 23 December, 19:42",
      pictures: "1,412 pictures · last one 23 December, 22:10",
    });
    expect(phoneText({ ...phone, pictures: 0, last: null }, NOW).pictures).toBe("0 pictures");
  });

  it("says how much room there is, and why phones stopped", () => {
    expect([megabytes(0), megabytes(3), megabytes(2e9), pictures(1240)]).toEqual([
      "0 MB",
      "1 MB",
      "2,000 MB",
      "1,240 pictures",
    ]);
    expect(spaceText({ used: 412e6, max: 2e9 })).toBe("412 MB of 2,000 MB used.");
    expect(diskText({ disk: { free: 632.4e9, total: 933e9, neededFree: 93e9 } })).toBe(
      "The server's disk has 632 GB free of 933 GB.",
    );
    const warning = (used: number, storage: "ok" | "full" | "disk-full" = "ok") =>
      storageWarning({ used, max: 100, storage });
    expect(warning(79.9)).toBeNull();
    expect(warning(83.9)).toMatchObject({ tone: "info", text: expect.stringContaining("is 83% full") as string });
    expect(warning(99, "full")).toMatchObject({
      tone: "bad",
      text: expect.stringContaining("The storage is full") as string,
    });
    expect(warning(3, "disk-full")).toMatchObject({
      tone: "bad",
      text: expect.stringContaining("server's disk") as string,
    });
  });

  it("says what is wrong with a code", () => {
    expect(codeProblem(new TrainingError("code"))).toBe("That code isn't right. Check it and try again.");
    expect(codeProblem(new TrainingError("offline"))).toBe("No connection to the server. Try again.");
    expect(codeProblem(new TrainingError("too-many"))).toBe("Too many wrong codes. Wait a while and try again.");
    expect(codeProblem(new TrainingError("too-many", 42))).toBe("Too many wrong codes. Try again in 42 seconds.");
    expect(codeProblem(new TrainingError("too-many", 700))).toBe("Too many wrong codes. Try again in 12 minutes.");
  });
});

describe("asking the server", () => {
  const answer = (status: number, body = "", headers = {}) => {
    const fetched = vi.fn(() => Promise.resolve(new Response(body || null, { status, headers })));
    vi.stubGlobal("fetch", fetched);
    return fetched as unknown as { mock: { calls: [string, RequestInit][] } };
  };

  it("sends the code or the key in a header, never in the address", async () => {
    const fetched = answer(200, '{"used":1}');
    expect(await askTraining({ code: "secret-code" }, "GET")).toEqual({ used: 1 });
    await askTraining({ key: "secret-key" }, "DELETE", "/phone/pictures");
    expect(fetched.mock.calls.map(([url, init]) => [url, new Headers(init.headers).get("authorization")])).toEqual([
      ["/api/training", "Code secret-code"],
      ["/api/training/phone/pictures", "Bearer secret-key"],
    ]);
    expect(fetched.mock.calls.every(([, init]) => init.cache === "no-store")).toBe(true);
  });

  it("says what went wrong", async () => {
    const problem = async (code = "x") =>
      askTraining({ code }, "GET").catch((e: unknown) => [(e as TrainingError).problem, (e as TrainingError).wait]);
    for (const [status, expected] of [
      [401, "code"],
      [404, "missing"],
      [413, "too-large"],
      [500, "failed"],
    ] as const) {
      answer(status);
      expect(await problem()).toEqual([expected, null]);
    }
    answer(429, "", { "retry-after": "37" });
    expect(await problem()).toEqual(["too-many", 37]);
    const fetched = answer(200, "{}");
    for (const impossible of ["two words", "é", ""]) expect(await problem(impossible)).toEqual(["code", null]);
    expect(fetched.mock.calls).toHaveLength(0);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await problem()).toEqual(["offline", null]);
  });

  it("knows a server that doesn't collect pictures", async () => {
    answer(404);
    expect(await trainingExists()).toBe(false);
    answer(401);
    expect(await trainingExists()).toBe(true);
  });
});

it("remembers a phone's key and its switch, and nothing that isn't one", () => {
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  vi.stubGlobal("localStorage", localStorage);
  expect(savedKey()).toBeNull();
  expect(saveKey({ id: 3, key: "k", saving: false })).toBe(true);
  expect(savedKey()).toEqual({ id: 3, key: "k", saving: false });
  for (const wrong of ["{", "null", '{"key":1,"id":2}', '{"key":"k"}']) {
    kept.set("knurl.training", wrong);
    expect(savedKey(), wrong).toBeNull();
  }
  saveKey(null);
  expect(kept.size).toBe(0);
  vi.stubGlobal("localStorage", {
    ...localStorage,
    setItem: () => {
      throw new Error("blocked");
    },
  });
  expect(saveKey({ id: 3, key: "k", saving: true })).toBe(false);
});
