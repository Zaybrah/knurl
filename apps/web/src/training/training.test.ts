import { afterEach, describe, expect, it, vi } from "vitest";
import { askTraining, TrainingError, trainingExists, type TrainingEvening } from "./trainingApi";
import { countWholeView, savedKey, saveKey } from "./phone";
import {
  codeProblem,
  aiLines,
  dartsLinkDay,
  diskText,
  eveningMeta,
  eveningTitle,
  gamePhoneLines,
  has,
  letter,
  linkUntil,
  megabytes,
  phoneAiLine,
  phoneText,
  pictureText,
  pictures,
  question,
  scoreText,
  sessionPhoneLine,
  sessionsRoomText,
  sessionsText,
  spaceText,
  storageWarning,
  testPhonesText,
  visitorsSpaceText,
  askFor,
  whyNotFor,
} from "./words";

afterEach(() => vi.unstubAllGlobals());

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const NOW = at(24, 9);
const evening: TrainingEvening = {
  ...{ id: "ab12", from: at(23, 20), to: at(23, 22, 10), pictures: 184, bytes: 36_800_000, phones: [1, 2] },
  ...{ logs: [], testPhones: [], testOnly: false, test: false, going: false, downloaded: "yes" },
};
const PHONE = { lastLog: null, link: false, allows: true, strict: false };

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

  it("says of a board session what was sent", () => {
    const session = { photos: 4, thrown: 12, before: false };
    const sent = { ...evening, visitors: true as const, phones: [7], session };
    expect(eveningTitle(sent, NOW)).toBe("Board session, Wed 23 December, 20:00");
    expect(eveningMeta(sent).line).toBe("4 photos · 12 turns · 37 MB · phone A");
    const begun = { photos: 1, thrown: 0, before: true };
    expect(eveningMeta({ ...sent, session: begun, going: true }).line).toBe(
      "1 photo · 37 MB · phone A · sent this board before · still going",
    );
  });

  it("says on what kind of phone a board session was, without what isn't known", () => {
    const sizes = { gave: { width: 2160, height: 3840 }, most: { width: 4080, height: 3060 } };
    const android = {
      ...({ browser: "Chrome", browserVersion: "131", system: "Android" } as const),
      ...{ systemVersion: "15", model: "Pixel 8" },
    };
    type Said = NonNullable<TrainingEvening["session"]>["phone"];
    const line = (phone: Said, thrown = 5) => sessionPhoneLine({ photos: 4, thrown, before: false, phone });
    expect(line({ ...android, inApp: false, camera: { kind: "main", ...sizes } })).toBe(
      "Pixel 8 · Android 15 · Chrome 131 · main camera · 2160 x 3840",
    );
    expect(line({ ...android, camera: { kind: "main", ...sizes } }, 0)).toBe("Pixel 8 · Android 15 · Chrome 131");
    const iPhone = { browser: "Safari", browserVersion: "26.1", system: "iOS", model: "iPhone" } as const;
    expect(line({ ...iPhone, camera: { kind: "switches", gave: sizes.gave } })).toBe(
      "iPhone · Safari 26.1 · camera that switches lenses · 2160 x 3840",
    );
    expect(line({ ...iPhone, systemVersion: "18.5" })).toBe("iPhone · iOS 18.5 · Safari 26.1");
    const camera = { nth: 2, backs: 3, gave: { width: 1080, height: 1920 }, most: { width: 3840, height: 2160 } };
    expect(line({ system: "Android", inApp: true, camera })).toBe(
      "Android · camera 2 of 3 · 1080 x 1920, can give 2160 x 3840 · opened in another app",
    );
    expect(line({ camera: { nth: 1, backs: 1 } })).toBe("the only back camera");
    expect(line({ inApp: false })).toBe("Phone not known: the browser didn't say");
    expect(line("old")).toBe("Phone not saved: the yes was to a text without it");
    expect(line(null)).toBeNull();
  });

  it("says on what kind of phone the games were, and whose it was when there are more", () => {
    const camera = { kind: "main", gave: { width: 1080, height: 1920 }, most: { width: 4032, height: 3024 } } as const;
    const kinds = [{ phone: 2, kind: { browser: "Safari", browserVersion: "27.0", model: "iPhone", camera } as const }];
    const line = "iPhone · Safari 27.0 · main camera · 1080 x 1920";
    expect(gamePhoneLines({ ...evening, phones: [2], kinds })).toEqual([line]);
    expect(gamePhoneLines({ ...evening, kinds })).toEqual([`Phone B: ${line}`]);
    expect(gamePhoneLines(evening)).toEqual([]);
  });

  it("says of the link for everybody until when it works and how far the sessions are", () => {
    expect(dartsLinkDay(at(31, 23), NOW)).toBe("Thu 31 December");
    const link = { token: "x", until: 0, most: 30, used: 8, complete: 5, busy: 1, nothing: 2 };
    expect(sessionsText(link)).toBe("5 sent · 1 busy · 2 sent nothing");
    expect(sessionsText({ ...link, complete: 0, busy: 0, nothing: 0 })).toBe("");
  });

  it("says whether an AI service may see it, by what people said yes to and what it's for", () => {
    const told = { ai: ["One and Another"], all: true, own: false };
    expect(aiLines({ told, use: "training" })).toEqual(["AI may see it: One and Another"]);
    // Of a friend's phone nothing is chosen for an evening.
    expect(aiLines({ told })).toEqual(["AI may see it: One and Another"]);
    expect(aiLines({ told, use: "not-yet" })).toEqual(["AI may see it once you choose what it's for: One and Another"]);
    const old = "AI may not see it: the yes was to a text without these names";
    expect(aiLines({ told: { ai: [], all: false, own: false }, use: "testing" })).toEqual([old]);
    expect(aiLines({ told: { ...told, all: false }, use: "testing" })).toEqual([
      "AI may see only a part of it: the download says which pictures",
    ]);
    const own = "AI may see it if you say so: you turned on this phone yourself";
    expect([aiLines({}), aiLines({ told: { ...told, own: true } })]).toEqual([
      [own],
      ["AI may see it: One and Another", own],
    ]);
    const phone = { link: false, visitor: true as const };
    expect([
      phoneAiLine({ link: false }),
      phoneAiLine({ ...phone, yes: { text: 2, ai: "One" } }),
      phoneAiLine({ ...phone, yes: { text: 1, ai: null } }),
      phoneAiLine(phone),
    ]).toEqual([own, "AI may see it: One", old, null]);
  });

  it("says when more sessions are chosen than fit on the server", () => {
    expect(sessionsRoomText(100, 4e9)).toBeNull();
    expect(sessionsRoomText(100, 800e6)).toContain("room for about 44 sessions now");
    expect(sessionsRoomText(1, 1e6)).toContain("has no room for sessions now");
  });

  it("says which phones sent a log, once there is one", () => {
    const log = (phone: number, bytes: number) => ({ phone, bytes });
    const line = (more: Partial<TrainingEvening>) => eveningMeta({ ...evening, ...more }).line;
    expect(line({ logs: [log(1, 2_100_000), log(2, 900_000)] })).toBe(
      "184 pictures · 37 MB · log 3 MB · phones A and B",
    );
    expect(line({ logs: [log(1, 3_000_000)] })).toBe(
      "184 pictures · 37 MB · log 3 MB · phones A and B · no log from phone B",
    );
    expect(line({ phones: [1, 2, 3], logs: [log(2, 40)], going: true })).toBe(
      "184 pictures · 37 MB · log 1 MB · phones A, B and C · no log from phones A and C · still going",
    );
    expect(line({ pictures: 0, bytes: 0, phones: [2], logs: [log(2, 3_000_000)] })).toBe(
      "No pictures · log 3 MB · phone A",
    );
  });

  it("says which phones are only for testing, and until when a link works", () => {
    expect(testPhonesText(evening)).toBeNull();
    expect(testPhonesText({ phones: [4, 9], testPhones: [9] })).toBe("Phone B: only for testing");
    expect([0, 25, 26, 27, 51, 52].map(letter)).toEqual(["A", "Z", "AA", "AB", "AZ", "BA"]);
    expect(testPhonesText({ phones: [4, 9], testPhones: [4, 9] })).toBe("Phones A and B: only for testing");
    expect(linkUntil(at(28, 20, 14), NOW)).toBe("Mon 28 December, 20:14");
  });

  it("names the logs in what it says of a phone and in each question that deletes them", () => {
    const phone = { ...PHONE, id: 2, addedAt: at(23, 19, 42), on: true, pictures: 412, last: at(24, 8, 10) };
    const about = { now: NOW, own: false, evenings: [evening], phones: [phone] };
    const both = { ...phone, lastLog: at(24, 8, 10), link: true };
    const only = { ...both, pictures: 0 };
    expect([phone, both, only, { ...phone, pictures: 0 }].map(has)).toEqual([
      "pictures",
      "pictures and logs",
      "logs",
      null,
    ]);
    expect(phoneText(both, about)).toMatchObject({
      title: "Added 23 December, 19:42 · with a link",
      pictures: "412 pictures and its log · last one today, 08:10",
    });
    expect(phoneText(only, about).pictures).toBe("No pictures, only its log · last one today, 08:10");
    const start = (text: string) => text.split(/ (?:from|of) /)[0];
    expect(start(question.phone(both, about))).toBe("Delete all 412 pictures and the logs");
    expect(start(question.phone({ ...both, pictures: 1 }, about))).toBe("Delete 1 picture and the logs");
    expect(start(question.phone(only, about))).toBe("Delete the logs");
    expect(question.removePhone(both, about)).toMatch(/ Its pictures and logs stay until you delete them\.$/);
    expect(question.removePhone(only, about)).toMatch(/ Its logs stay until you delete them\.$/);
    const logs = [{ phone: 2, bytes: 9 }];
    expect(question.evening({ ...evening, logs, downloaded: "no", pictures: 1 }, NOW)).toBe(
      "Delete 1 picture and the logs of Wed 23 December, from 20:00? This can't be undone. You haven't downloaded them yet.",
    );
    expect(start(question.everything([evening, { ...evening, logs }]))).toBe("Delete all 368 pictures and the logs");
    expect(question.phoneOfEvening(3, "B", true)).toBe(
      "Delete all 3 pictures and the logs from phone B of this evening? This can't be undone.",
    );
    expect(start(question.phoneOfEvening(3, "B", false))).toBe("Delete all 3 pictures");
  });

  it("says what there is of a phone, and what it is called in its newest evening", () => {
    const phone = { ...PHONE, id: 2, addedAt: at(23, 19, 42), on: true, pictures: 1412, last: at(24, 8, 10) };
    const evenings = [
      { ...evening, from: at(23, 23), phones: [1] },
      { ...evening, from: at(23, 20), phones: [1, 2] },
      { ...evening, from: at(22, 20), phones: [2, 3] },
    ];
    expect(phoneText(phone, { now: NOW, own: true, evenings })).toEqual({
      title: "Added 23 December, 19:42 · this phone",
      pictures: "1,412 pictures · last one today, 08:10",
      letter: "Phone B on Wed 23 December, from 20:00",
    });
    expect(phoneText({ ...phone, on: false, last: at(23, 22, 10) }, { now: NOW, own: false, evenings: [] })).toEqual({
      title: "Added 23 December, 19:42 · removed",
      pictures: "1,412 pictures · last one 23 December, 22:10",
      letter: null,
    });
    const without = phoneText({ ...phone, pictures: 0, last: null }, { now: NOW, own: false, evenings: [] });
    expect(without).toMatchObject({ title: "Added 23 December, 19:42", pictures: "No pictures" });
  });

  it("asks before deleting, with the time, the phone, and whether there is a copy", () => {
    expect(question.evening(evening, NOW)).toBe(
      "Delete all 184 pictures of Wed 23 December, from 20:00? This can't be undone.",
    );
    expect(question.evening({ ...evening, pictures: 1, downloaded: "no", testOnly: true }, NOW)).toBe(
      "Delete 1 picture of Wed 23 December, from 20:00? This can't be undone. You haven't downloaded it yet. This is a test evening.",
    );
    expect(question.evening({ ...evening, downloaded: "changed" }, NOW)).toMatch(
      / This can't be undone\. Something changed since your last download\.$/,
    );
    expect(question.evening({ ...evening, downloaded: "no" }, NOW)).toMatch(/ You haven't downloaded them yet\.$/);
    const phone = { ...PHONE, id: 2, addedAt: at(23, 19, 42), on: true, pictures: 412, last: NOW };
    const about = { now: NOW, own: false, evenings: [evening], phones: [phone] };
    expect(question.phone(phone, about)).toBe(
      "Delete all 412 pictures from the phone added 23 December, 19:42? That's from every evening, also the test evenings. This can't be undone.",
    );
    expect(question.phone({ ...phone, pictures: 1 }, { ...about, own: true })).toMatch(
      /^Delete 1 picture from this phone\? /,
    );
    expect(question.removePhone(phone, about)).toBe(
      "Remove the phone added 23 December, 19:42? It stops saving. Its pictures stay until you delete them.",
    );
    expect(question.removePhone({ ...phone, pictures: 0 }, { ...about, own: true })).toBe(
      "Remove this phone? It stops saving.",
    );
    // Turned on within the same minute.
    const other = { ...phone, id: 1, addedAt: at(23, 19, 42) + 30_000 };
    const third = { ...phone, id: 3, pictures: 0, last: null };
    const several = { ...about, phones: [phone, other, third] };
    expect([phone, other, third].map((p) => question.removePhone(p, several).split("?")[0])).toEqual([
      "Remove the phone added 23 December, 19:42 (phone B on Wed 23 December)",
      "Remove the phone added 23 December, 19:42 (phone A on Wed 23 December)",
      "Remove the phone added 23 December, 19:42 (without pictures)",
    ]);
    expect(question.phone({ ...phone, addedAt: at(23, 19, 43) }, several)).toContain("added 23 December, 19:43?");
    expect(question.everything([evening, { ...evening, pictures: 1056 }])).toBe(
      "Delete all 1,240 pictures from every evening, also the test evenings? This can't be undone.",
    );
    expect(question.everything([evening, { ...evening, downloaded: "changed" }])).toMatch(
      / This can't be undone\. Not everything has been downloaded\.$/,
    );
  });

  it("says which picture it is, with the game when there were several", () => {
    const p = {
      ...{ id: "x", phone: 9, game: 2, turn: 11, why: "person" as const },
      ...{ takenAt: at(23, 20, 34) + 59_000, whole: false },
    };
    const evening = { phones: [4, 9], from: at(23, 20), games: 1 };
    expect(pictureText(p, evening)).toEqual({
      line: "Phone B · visit 12 · 34 minutes in",
      why: "Score changed",
      alt: "Phone B, visit 12, score changed",
    });
    expect(pictureText({ ...p, takenAt: at(23, 20, 1) }, { ...evening, games: 3 }).line).toBe(
      "Phone B · game 2 · visit 12 · 1 minute in",
    );
  });

  it("says of visitors until when they played and at what time each picture was made, and whose it is", () => {
    const theirs = {
      ...evening,
      visitors: true as const,
      use: "not-yet" as const,
      testOnly: true,
      downloaded: "yes" as const,
    };
    expect(eveningTitle(theirs, NOW)).toBe("Wed 23 December, 20:00 to 22:10");
    expect(question.evening(theirs, NOW)).toBe(
      "Delete all 184 pictures from visitors of Wed 23 December, 20:00 to 22:10? This can't be undone.",
    );
    expect(question.everything([theirs])).toMatch(/^Delete all 184 pictures from visitors, from every evening, /);
    const p = {
      ...{ id: "x", phone: 1, game: 1, turn: 11, why: "dart" as const },
      takenAt: at(23, 20, 34),
      whole: false,
    };
    expect(pictureText(p, { ...theirs, games: 1 }).line).toBe("Phone A · visit 12 · 20:34");
    const places = ["photo-2", "turn-2-0", "turn-12-1"].map((place) =>
      pictureText({ ...p, place }, { ...theirs, games: 1 }),
    );
    expect(places.map((t) => t.line)).toEqual([
      "Phone A · Photo 2 · 20:34",
      "Phone A · Turn 2, empty board · 20:34",
      "Phone A · Turn 12, picture 1 · 20:34",
    ]);
    const thrown = [{ segment: "S20" }, { segment: "MISS" }, { segment: "MISS", auto: true }] as const;
    expect(scoreText([...thrown])).toBe("Score of the whole turn: S20 · Miss");
    expect(scoreText({ total: 45, darts: 3 })).toBe("Score of the whole turn: 45 in all");
    expect([undefined, []].map(scoreText)).toEqual([
      "Score of the whole turn: no darts",
      "Score of the whole turn: no darts",
    ]);
    const phone = { ...PHONE, id: 2, addedAt: at(2, 19, 42), on: true, pictures: 4, last: NOW, visitor: true as const };
    const about = { now: NOW, own: false, evenings: [theirs], phones: [phone] };
    expect(phoneText(phone, about)).toMatchObject({
      title: "Visitor since 2 December, 19:42",
      letter: "Phone B on Wed 23 December, 20:00 to 22:10",
    });
    expect(question.removePhone(phone, about)).toBe(
      "Remove the visitor's phone of 2 December, 19:42? It stops saving, and its user can't turn it on again. Its pictures stay until you delete them.",
    );
    expect(visitorsSpaceText({ used: 120e6, max: 5e9, asks: true })).toBe(
      "The pictures and logs from visitors use 120 MB of the 5,000 MB for visitors. They're deleted a year after they were made.",
    );
    expect(visitorsSpaceText({ used: 120e6, max: 0, asks: false })).toMatch(
      /^The .+ from visitors use 120 MB\. They're/,
    );
  });

  it("says what an evening of visitors can't be used for, and asks when it's about more than that evening", () => {
    const none = { use: "not-yet" as const, test: false, tests: [], trained: [], marked: [], open: [] };
    const of = (visitors: object, phones = [4]) => ({ phones, visitors: { ...none, ...visitors } });
    const [one, two] = [of({}), of({}, [4, 9])];
    for (const use of ["not-yet", "training", "testing"] as const) expect(whyNotFor(use, one, NOW)).toBeNull();
    expect([askFor("not-yet", one), askFor("training", one)]).toEqual([null, null]);
    expect(askFor("testing", one)).toBe(
      "Use this for testing? Then nothing from phone A goes into a training, also not its other evenings and later ones: they are of the same board.",
    );
    expect(askFor("testing", two)).toContain("nothing from phones A and B goes into a training, also not their other");
    expect(askFor("testing", of({ tests: [4] }, [4, 9]))).toContain("nothing from phone B goes");
    expect(askFor("testing", of({ tests: [4] }))).toBeNull();
    const tests = of({ tests: [4] });
    expect(whyNotFor("training", tests, NOW)).toBe(
      "Phone A is for testing, so nothing from it goes into a training. To change that, choose For testing first, and then For training.",
    );
    const chosen = of({ use: "testing", tests: [4] });
    expect(whyNotFor("training", chosen, NOW)).toBeNull();
    expect(askFor("training", chosen)).toBe(
      "Use this for training? Then phone A is no test any more. Its other evenings go back to Not yet. After the next download you can't change that back.",
    );
    const own = of({ tests: [4], marked: [4] });
    expect(whyNotFor("training", own, NOW)).toBe(
      "You turned on phone A yourself, and it's only for testing, so nothing from it goes into a training. You can only change that under Your phones.",
    );
    // Also after For testing was chosen here: then the games on it would be trained on.
    expect(whyNotFor("training", of({ use: "testing", tests: [4], marked: [4] }), NOW)).toBe(
      whyNotFor("training", own, NOW),
    );
    expect([whyNotFor("testing", own, NOW), askFor("testing", own)]).toEqual([null, null]);
    const open = of({ open: [4] });
    expect(whyNotFor("training", open, NOW)).toBeNull();
    expect(whyNotFor("testing", open, NOW)).toBe(
      'You turned on phone A yourself, and the games on it can be used for training. To use this for testing, first choose "Only for testing" under Your phones.',
    );
    const both = of({ tests: [4], trained: [{ phone: 9, at: at(3, 20) }] }, [4, 9]);
    expect(whyNotFor("training", both, NOW)).toBe("Phone A is for testing, so nothing from it goes into a training.");
    expect(whyNotFor("testing", both, NOW)).toBe(
      "Phone B was downloaded for training on 3 December, so a model can know this board. It can't be a test any more.",
    );
    const trained = [4, 9].map((phone) => ({ phone, at: at(phone, 20) }));
    expect(whyNotFor("testing", of({ trained }, [4, 9]), NOW)).toBe(
      "Phones A and B were downloaded for training, the first on 4 December, so a model can know this board. They can't be a test any more.",
    );
  });

  it("says how much room there is, and why phones stopped", () => {
    expect([megabytes(0), megabytes(3), megabytes(2e9), pictures(1240)]).toEqual([
      "0 MB",
      "1 MB",
      "2,000 MB",
      "1,240 pictures",
    ]);
    expect(spaceText({ used: 412e6, max: 2e9 })).toBe("The pictures and logs use 412 MB of the 2,000 MB allowed.");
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
    await askTraining({ link: "secret-link" }, "GET", "/phones/link");
    expect(fetched.mock.calls.map(([url, init]) => [url, new Headers(init.headers).get("authorization")])).toEqual([
      ["/api/training", "Code secret-code"],
      ["/api/training/phone/pictures", "Bearer secret-key"],
      ["/api/training/phones/link", "Link secret-link"],
    ]);
    expect(fetched.mock.calls.every(([, init]) => init.cache === "no-store")).toBe(true);
  });

  it("says what went wrong", async () => {
    const problem = async (code = "x") =>
      askTraining({ code }, "GET").catch((e: unknown) => [(e as TrainingError).problem, (e as TrainingError).wait]);
    for (const [status, expected] of [
      [401, "code"],
      [404, "missing"],
      [410, "gone"],
      [413, "too-large"],
      [500, "failed"],
    ] as const) {
      answer(status, '{"error":"No"}');
      expect(await problem()).toEqual([expected, null]);
      // Not from Knurl, but from something in front of it.
      for (const other of ["", "404 page not found", '{"message":"No"}', "null"]) {
        answer(status, other);
        expect(await problem(), other).toEqual(["offline", null]);
      }
    }
    answer(429, '{"error":"No"}', { "retry-after": "37" });
    expect(await problem()).toEqual(["too-many", 37]);
    const fetched = answer(200, "{}");
    for (const impossible of ["two words", "é", ""]) expect(await problem(impossible)).toEqual(["code", null]);
    expect(fetched.mock.calls).toHaveLength(0);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await problem()).toEqual(["offline", null]);
  });

  it("gives up on a server that takes the question and never answers, or stops halfway", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const c = new AbortController();
      setTimeout(() => c.abort(), ms);
      return c.signal;
    });
    const stuck = (signal: AbortSignal) =>
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new DOMException("", "AbortError"))),
      );
    for (const fetched of [
      (_: string, { signal }: RequestInit) => stuck(signal!),
      (_: string, { signal }: RequestInit) => Promise.resolve({ ok: true, text: () => stuck(signal!) }),
    ]) {
      vi.stubGlobal("fetch", fetched);
      const asked = askTraining({ key: "k" }, "GET", "/phone").catch((e: unknown) => (e as TrainingError).problem);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await asked).toBe("offline");
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("knows a server that doesn't collect pictures", async () => {
    answer(404);
    expect(await trainingExists()).toBe(false);
    answer(401);
    expect(await trainingExists()).toBe(true);
  });
});

it("counts pictures of the whole view on the phone: five in any hour, whatever happens to its key", () => {
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  vi.stubGlobal("localStorage", localStorage);
  const MINUTE = 60_000;
  const start = 1_000 * MINUTE;
  for (let i = 0; i < 5; i++) expect(countWholeView(start + 10 * i * MINUTE)).toBe(true);
  saveKey(null);
  expect(countWholeView(start + 59 * MINUTE)).toBe(false);
  expect(countWholeView(start + 60 * MINUTE)).toBe(true);
  expect(countWholeView(start + 61 * MINUTE)).toBe(false);
  // A clock that is put back a little doesn't give more, and one that was far ahead doesn't block it for good.
  expect(countWholeView(start + 40 * MINUTE)).toBe(false);
  kept.set("knurl.training.whole", JSON.stringify(Array(5).fill(start + 1e9)));
  expect(countWholeView(start)).toBe(true);
  // What can't be counted isn't made.
  vi.stubGlobal("localStorage", {
    ...localStorage,
    setItem: () => {
      throw new Error("full");
    },
  });
  expect(countWholeView(start + 1e10)).toBe(false);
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
