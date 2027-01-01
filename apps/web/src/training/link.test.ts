import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  deleteAndStop,
  fromCookie,
  keyForSession,
  leftOf,
  linkProblem,
  LinkError,
  linkUrl,
  stopPhone,
  tokenIn,
  triesIn,
  turnOnAsVisitor,
  turnOnByCode,
  turnOnByLink,
} from "./link";
import { mayAsk, offKey, saidWithNames, savedKey, saveKey, saveOff, sendsDarts } from "./phone";
import { TrainingError } from "./trainingApi";
import { toldWith } from "./whoSees";
import { whyNot } from "./whyNot";

const TOKEN = "k3yb3h1ndTh3H4sh-0123456789_abcdefghijklmnop";
/** What this browser keeps. */
let kept: Map<string, string>;
/** What was asked of the server, and what it answers. "lost": the server did it, and the answer never came. */
let asked: { what: string; auth: string; body: unknown }[];
type Answer = [status: number, body?: object] | "lost";
let answers: (what: string) => Answer;

beforeEach(() => {
  kept = new Map();
  asked = [];
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  vi.stubGlobal("location", { origin: "https://knurl.example.com" });
  vi.stubGlobal("fetch", (url: string, { method, headers, body }: RequestInit) => {
    const what = `${method} ${url.replace("/api/training", "")}`;
    const auth = new Headers(headers).get("authorization")!;
    asked.push({ what, auth, body: body ? JSON.parse(body as string) : undefined });
    const answer = answers(what);
    if (answer === "lost") return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(new Response(answer[1] ? JSON.stringify(answer[1]) : null, { status: answer[0] }));
  });
});
afterEach(() => vi.unstubAllGlobals());
const keyOf = (i: number) => (asked[i]!.body as { key: string }).key;
const problemOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (e: unknown) => (e as LinkError).problem,
  );

it("keeps the secret of a link behind the #, and takes nothing else for one", () => {
  expect(linkUrl(TOKEN)).toBe(`https://knurl.example.com/training/phone#${TOKEN}`);
  expect(tokenIn(new URL(linkUrl(TOKEN)).hash)).toBe(TOKEN);
  // With the other camera model in it.
  const tries = new URL(linkUrl(TOKEN, true)).hash;
  expect([tokenIn(tries), triesIn(tries), triesIn(`#${TOKEN}`)]).toEqual([TOKEN, true, false]);
  expect([triesIn("#short.trial"), triesIn("")]).toEqual([false, false]);
  for (const wrong of [
    "",
    "#",
    "#short",
    `#${TOKEN}.other`,
    `#${TOKEN}?x=1`,
    "#<script>alert(1)</script>",
    `#${"a".repeat(200)}`,
  ])
    expect(tokenIn(wrong), wrong).toBeNull();
});

const TOLD = toldWith("One and Another");

it("turns the phone on with a key that it made itself, and keeps nothing of the link", async () => {
  answers = () => [201, { id: 7, deletes: 3 }];
  const mine = await turnOnByLink(TOKEN, false, TOLD);
  expect(mine).toEqual({ id: 7, key: keyOf(0), saving: true, logs: true, deletes: 3, link: true, told: TOLD });
  expect(keyOf(0)).toMatch(/^[\w-]{43}$/);
  expect(asked).toEqual([
    { what: "POST /phones/link", auth: `Link ${TOKEN}`, body: { key: keyOf(0), allows: false, told: TOLD } },
  ]);
  expect(savedKey()).toEqual(mine);
  expect([...kept.values()].join()).not.toContain(TOKEN);
  await turnOnByLink(TOKEN, false, TOLD);
  expect(keyOf(1)).not.toBe(keyOf(0));
});

it("asks again with the same key when the answer got lost, also after a reload, and says a new yes once more", async () => {
  answers = () => "lost";
  expect(await problemOf(turnOnByLink(TOKEN, false, TOLD))).toBe("no-answer");
  expect(savedKey()).toBeNull();
  answers = (what) => (what.startsWith("POST") ? [201, { id: 7, deletes: 3 }] : [204]);
  await turnOnByLink(TOKEN, true, TOLD);
  expect(keyOf(1)).toBe(keyOf(0));
  // The server only takes a no from a repeat.
  expect(asked[2]).toEqual({ what: "PATCH /phone", auth: `Bearer ${keyOf(0)}`, body: { allows: true } });
  expect(savedKey()?.key).toBe(keyOf(0));
  // Another link is another try.
  saveKey(null);
  answers = () => "lost";
  await problemOf(turnOnByLink(TOKEN, false, TOLD));
  await problemOf(turnOnByLink(`${TOKEN}x`, false, TOLD));
  expect(keyOf(4)).not.toBe(keyOf(3));
});

it("makes a visitor's phone one of the owner's, and keeps it the same phone", async () => {
  saveKey({ id: 7, key: "a-visitors-key", saving: true, logs: true, deletes: 3, visitor: true });
  answers = () => [201, { id: 7, deletes: 4 }];
  await turnOnByLink(TOKEN, true, TOLD);
  expect(keyOf(0)).toBe("a-visitors-key");
  expect(savedKey()).toEqual({
    id: 7,
    key: "a-visitors-key",
    saving: true,
    logs: true,
    deletes: 4,
    link: true,
    told: TOLD,
  });
});

it("has one key for a board session, and that turns nothing on", async () => {
  answers = () => [200, { asks: true }];
  const key = await keyForSession();
  expect(key).toMatch(/^[\w-]{43}$/);
  // Kept before the server hears of it, only to delete with.
  expect([savedKey(), offKey()]).toEqual([null, { key, visitor: true }]);
  expect(asked.map((a) => [a.what, a.auth])).toEqual([["POST /phone/again", null]]);
  expect(await keyForSession()).toBe(key);
  // A phone that is on keeps its own, and so does one that only its cookie still knows.
  const mine = { id: 7, key: "the-key-of-this-phone", saving: true, logs: true, deletes: 3 };
  saveKey(mine);
  expect(await keyForSession()).toBe(mine.key);
  expect(savedKey()).toEqual(mine);
  saveKey(null);
  saveOff(null);
  answers = () => [200, { asks: true, phone: { key: "from-the-cookie", link: false, visitor: true, barred: false } }];
  expect(await keyForSession()).toBe("from-the-cookie");
});

it("doesn't stop a phone in the middle of a board session by looking what is left of it", async () => {
  answers = (what) => (what.startsWith("GET") ? [200, { on: true, server: true, copies: false }] : [204]);
  const off = { key: "a-key", visitor: true };
  sendsDarts(Date.now() + 60_000);
  expect(await leftOf(off)).toBe("server");
  expect(asked.map((a) => a.what)).toEqual(["GET /phone/left"]);
  for (const until of [null, Date.now() - 1]) {
    sendsDarts(until);
    await leftOf(off);
    expect(asked.at(-1)!.what).toBe("DELETE /phone");
  }
});

it("uses no link in a browser that keeps nothing", async () => {
  answers = () => [201, { id: 7, deletes: 3 }];
  for (const setItem of [
    () => {
      throw new Error("blocked");
    },
    () => undefined,
  ]) {
    vi.stubGlobal("localStorage", { getItem: () => null, removeItem: () => undefined, setItem });
    expect(await problemOf(turnOnByLink(TOKEN, true, TOLD))).toBe("nothing-kept");
  }
  expect(asked).toEqual([]);
});

it("says why a yes didn't work", async () => {
  for (const [answer, problem, text] of [
    [[410, { error: "No" }], "gone", "This link doesn't work any more. Ask for a new one."],
    [[429, { error: "No" }], "too-many", "Too many tries at once. Wait a minute and try again."],
    [[500, { error: "No" }], "failed", "That didn't work. Nothing was changed. Try again."],
    ["lost", "no-answer", "The server didn't answer. Try again."],
  ] as [Answer, string, string][]) {
    answers = () => answer;
    const e = await turnOnByLink(TOKEN, false, TOLD).catch((e: unknown) => e);
    expect((e as LinkError).problem).toBe(problem);
    expect(linkProblem(e, true)).toBe(text);
    expect(savedKey()).toBeNull();
  }
  expect(linkProblem(new LinkError("no-answer"), false)).toBe("No connection to the server. Try again.");
  expect(linkProblem(new LinkError("nothing-kept"), true)).toContain("Turn off private browsing");
});

const ON = { id: 7, key: "my-key", saving: true, deletes: 3 };

it("stops on this phone, also without a connection", async () => {
  for (const answer of [[204], "lost"] as Answer[]) {
    saveKey(ON);
    answers = () => answer;
    await stopPhone();
    expect(savedKey()).toBeNull();
  }
  expect(asked.map((a) => a.what)).toEqual(["DELETE /phone", "DELETE /phone"]);
});

it("is off at once when everything is deleted, and keeps the key only until that worked", async () => {
  saveKey(ON);
  answers = () => "lost";
  expect(await deleteAndStop()).toBe("not-yet");
  expect(savedKey()).toBeNull();
  expect(offKey()).toMatchObject({ key: "my-key" });
  // The pictures are gone, and then the connection is.
  answers = (what) => (what === "DELETE /phone/pictures" ? [200, { deleted: 0, downloaded: false }] : "lost");
  expect(await deleteAndStop()).toBe("not-yet");
  answers = () => [204];
  // Nobody knows whether there were copies: the first answer got lost.
  expect(await deleteAndStop()).toBe("deleted-with-copies");
  expect(asked.map((a) => a.what)).toEqual([
    "DELETE /phone/pictures",
    "DELETE /phone/pictures",
    "DELETE /phone",
    "DELETE /phone",
  ]);
  expect(asked.every((a) => a.auth === "Bearer my-key")).toBe(true);
  expect(offKey()).toBeNull();
  // Only that somebody chose something, so that the camera page doesn't ask.
  expect([...kept.keys()]).toEqual(["knurl.askedForPictures"]);
});

it("says whether there are copies, when the server does", async () => {
  for (const [downloaded, expected] of [
    [true, "deleted-with-copies"],
    [false, "deleted"],
    [undefined, "deleted-with-copies"],
  ] as const) {
    saveKey(ON);
    answers = (what) => (what === "DELETE /phone" ? [204] : [200, { deleted: 4, downloaded }]);
    expect(await deleteAndStop()).toBe(expected);
  }
});

it("doesn't say that all is deleted when the server didn't know the phone any more", async () => {
  saveKey(ON);
  answers = () => [401, { error: "No" }];
  expect(await deleteAndStop()).toBe("unknown");
  // Only that somebody chose something, so that the camera page doesn't ask.
  expect([...kept.keys()]).toEqual(["knurl.askedForPictures"]);
  // It had deleted the pictures already, and only the answer to the last question got lost.
  saveOff({ key: "my-key", deleting: true, copies: false });
  expect(await deleteAndStop()).toBe("deleted");
});

const LINKED = { ...ON, link: true };
const what = () => asked.map((a) => `${a.what} ${a.auth}`);

it("remembers of a phone that is off whether AI services were named before its yes", async () => {
  answers = () => [204];
  for (const [told, more, named] of [
    [undefined, {}, {}],
    [toldWith(null), {}, {}],
    [TOLD, {}, { ai: true }],
    // Of a session: that yes said it, and the one for games didn't.
    [undefined, { ai: true }, { ai: true }],
  ] as const) {
    saveKey({ ...LINKED, ...(told && { told }), ...more });
    await stopPhone();
    expect(offKey()).toEqual({ key: "my-key", link: true, ...named });
  }
  saveOff({ key: "k", visitor: true });
  saidWithNames();
  expect(offKey()).toEqual({ key: "k", visitor: true, ai: true });
  saveKey(LINKED);
  saidWithNames();
  expect(savedKey()).toEqual({ ...LINKED, ai: true });
});

it("keeps the key of a phone that was stopped, and is the same phone again with a new link or the code", async () => {
  for (const [on, told] of [
    [() => turnOnByLink(TOKEN, false, TOLD), { told: TOLD }],
    [() => turnOnByCode("the-code"), {}],
  ] as const) {
    // From before the log went along: whoever turns it on now reads that it does.
    saveKey(LINKED);
    answers = () => [204];
    await stopPhone();
    expect([savedKey(), offKey()]).toEqual([null, { key: "my-key", link: true }]);
    asked = [];
    answers = () => [201, { id: 7, key: "my-key", deletes: 4, link: true }];
    expect(await on()).toEqual({ ...LINKED, logs: true, deletes: 4, ...told });
    expect(keyOf(0)).toBe("my-key");
    expect([savedKey(), offKey()]).toEqual([{ ...LINKED, logs: true, deletes: 4, ...told }, null]);
  }
  // Without an answer it still has it.
  await stopPhone();
  answers = () => "lost";
  await problemOf(turnOnByLink(TOKEN, false, TOLD));
  await turnOnByCode("the-code").catch(() => undefined);
  expect(offKey()?.key).toBe("my-key");
});

it("asks for a new key with the code when this phone was never on, and takes what a server from before gives", async () => {
  answers = () => [201, { id: 8, key: "from-the-server", deletes: 4 }];
  expect(await turnOnByCode("the-code")).toEqual({
    id: 8,
    key: "from-the-server",
    saving: true,
    logs: true,
    deletes: 4,
  });
  expect(asked).toEqual([{ what: "POST /phones", auth: "Code the-code", body: undefined }]);
});

it("turns nothing on before a delete that waits is done, with a link or with the code", async () => {
  for (const on of [() => turnOnByLink(TOKEN, false, TOLD), () => turnOnByCode("the-code")]) {
    saveKey(ON);
    answers = () => "lost";
    expect(await deleteAndStop()).toBe("not-yet");
    asked = [];
    await expect(on()).rejects.toThrow();
    expect(what()).toEqual(["DELETE /phone/pictures Bearer my-key"]);
    expect([savedKey(), offKey()?.deleting]).toEqual([null, true]);
    asked = [];
    answers = (w) => (w.startsWith("POST") ? [201, { id: 9, key: "new", deletes: 1 }] : [200, { downloaded: false }]);
    await on();
    expect(asked.map((a) => a.what).slice(0, 2)).toEqual(["DELETE /phone/pictures", "DELETE /phone"]);
    expect((asked[2]!.body as { key?: string } | undefined)?.key).not.toBe("my-key");
    expect(offKey()).toBeNull();
    saveKey(null);
  }
});

it("says what is left of a phone that is off, and forgets the key once that is nothing", async () => {
  const off = { key: "my-key", link: true };
  const is = async (answer: Answer, key: { key: string; link?: boolean } = off) => {
    saveOff(key);
    answers = () => answer;
    return [await leftOf(key), offKey() !== null];
  };
  const left = (server: boolean, copies: boolean, on = false): Answer => [200, { on, server, copies }];
  expect(await is(left(true, true))).toEqual(["server", true]);
  expect(await is(left(false, true))).toEqual(["copies", true]);
  expect(await is(left(false, false))).toEqual(["nothing", false]);
  expect(await is("lost")).toEqual(["no-answer", true]);
  expect(await is([500, { error: "No" }])).toEqual(["no-answer", true]);
  // Nothing was left when the server forgot it; but one of an older server may have been removed with all still there.
  expect(await is([401, { error: "No" }])).toEqual(["nothing", false]);
  expect(await is([401, { error: "No" }], { key: "my-key" })).toEqual(["unknown", false]);
  expect(asked.every((a) => a.what === "GET /phone/left")).toBe(true);
  // It was stopped without a connection.
  asked = [];
  await is(left(true, false, true));
  expect(what()).toEqual(["GET /phone/left Bearer my-key", "DELETE /phone Bearer my-key"]);
});

it("deletes what a phone sent that was stopped or removed before", async () => {
  saveOff({ key: "my-key", link: true, removed: true });
  answers = (w) => (w === "DELETE /phone" ? [401, { error: "No" }] : [200, { deleted: 4, downloaded: false }]);
  expect(await deleteAndStop()).toBe("deleted");
  expect(offKey()).toBeNull();
  // The first answer got lost. By now the server has forgotten the phone, because nothing is left of it.
  saveOff({ key: "my-key", link: true });
  answers = () => "lost";
  expect(await deleteAndStop()).toBe("not-yet");
  // That is what the page shows after a reload.
  expect(offKey()).toEqual({ key: "my-key", link: true, deleting: true, asked: true });
  answers = () => [401, { error: "No" }];
  expect(await deleteAndStop()).toBe("deleted-with-copies");
});

it("turns a visitor's phone on with a key of its own, and with the same one when the answer got lost", async () => {
  const again = "POST /phone/again";
  answers = (what) => (what === again ? [200, { asks: true }] : "lost");
  await expect(turnOnAsVisitor("ROOM22", "c1", TOLD)).rejects.toThrow();
  expect([savedKey(), offKey()]).toEqual([null, null]);
  answers = (what) => (what === again ? [200, { asks: true }] : [201, { id: 7, deletes: 3 }]);
  await turnOnAsVisitor("ROOM22", "c1", TOLD);
  expect(asked.map((a) => a.what)).toEqual([again, "POST /phones/visitor", again, "POST /phones/visitor"]);
  expect(keyOf(3)).toBe(keyOf(1));
  expect(asked[3]).toMatchObject({ auth: null, body: { room: "ROOM22", clientId: "c1", told: TOLD } });
  expect(savedKey()).toEqual({ id: 7, key: keyOf(3), saving: true, logs: true, deletes: 3, visitor: true, told: TOLD });
});

it("takes a key from the cookie only to stop and delete, until somebody says yes", async () => {
  const phone = { id: 7, key: "from-the-cookie", on: true, link: false, visitor: true, barred: false, deletes: 3 };
  answers = (what) => {
    if (what === "POST /phone/again") return [200, { asks: true, phone }];
    if (what === "GET /phone/left") return [200, { on: true, server: true, copies: false }];
    return what.startsWith("DELETE") ? [200, { downloaded: false }] : [201, { id: 7, deletes: 3 }];
  };
  expect(await fromCookie()).toEqual({ asks: true });
  // While a yes is on its way it only has this, and it can still fail.
  expect(mayAsk()).toBe(true);
  // Somebody else can have put it there, so nothing is on.
  // And nothing of it says to which text there was a yes: only the next one does.
  expect([savedKey(), offKey()]).toEqual([null, { key: "from-the-cookie", visitor: true }]);
  expect(await leftOf(offKey()!)).toBe("server");
  // The server thought it was on.
  expect(asked.at(-1)).toMatchObject({ what: "DELETE /phone", auth: "Bearer from-the-cookie" });
  // After a yes it's the same phone again, so it can delete what it sent before.
  await turnOnAsVisitor("ROOM22", "c1", TOLD);
  expect(savedKey()).toMatchObject({ key: "from-the-cookie", visitor: true });

  saveKey(null);
  saveOff(null);
  answers = () => [200, { asks: true, phone: { ...phone, barred: true } }];
  await fromCookie();
  expect(offKey()).toMatchObject({ removed: true });
  localStorage.removeItem("knurl.askedForPictures");
  // The owner turned it off.
  expect(mayAsk()).toBe(false);

  // Deleted with nothing but the cookie: that is a choice too.
  answers = (what) => {
    if (what === "POST /phone/again") return [200, { asks: true, phone }];
    return what === "DELETE /phone" ? [204] : [200, { downloaded: false }];
  };
  await fromCookie();
  expect(mayAsk()).toBe(true);
  expect(await deleteAndStop()).toBe("deleted");
  expect([offKey(), mayAsk()]).toEqual([null, false]);
});

it("says that it's the connection only when it can be that", () => {
  const says = (problem: ConstructorParameters<typeof TrainingError>[0]) => whyNot(new TrainingError(problem));
  expect(says("offline")).toContain("Check the connection");
  for (const problem of ["refused", "full", "too-many"] as const) {
    expect(says(problem)).not.toContain("connection");
    expect(says(problem)).toMatch(/nothing (new )?is saved/i);
  }
  expect(new Set((["offline", "refused", "full", "too-many"] as const).map(says)).size).toBe(4);
});

it("doesn't take a refusal for a delete, and can tell about copies the next time", async () => {
  saveKey({ id: 7, key: "k", saving: true, visitor: true });
  vi.stubGlobal("indexedDB", {
    open: () => {
      throw new Error("none");
    },
    deleteDatabase: () => undefined,
  });
  answers = () => [429, { error: "Too many at once" }];
  expect(await deleteAndStop()).toBe("too-many");
  expect(offKey()).toEqual({ key: "k", visitor: true, deleting: true });
  answers = (what) => (what === "DELETE /phone/pictures" ? [200, { downloaded: false }] : [204]);
  expect(await deleteAndStop()).toBe("deleted");
  expect(offKey()).toBeNull();
});
