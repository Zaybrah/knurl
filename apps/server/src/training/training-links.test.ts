import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { allFiles, CODE, HOUR, START, start } from "./test-server";

type Server = Awaited<ReturnType<typeof start>>;
const newKey = () => randomBytes(32).toString("base64url");
const makeLink = async (s: Server) =>
  (await s.owner("POST", "/link")).json<{ token: string; until: number; replaced: boolean }>();
const look = async (s: Server, token: string) => (await s.ask("GET", "/phones/link", `Link ${token}`)).statusCode;
const yes = (s: Server, token: string, key: string, allows = false) =>
  s.ask("POST", "/phones/link", `Link ${token}`, { key, allows });
const me = async (s: Server, key: string) =>
  (await s.ask("GET", "/phone", `Bearer ${key}`)).json<{ id: number; link: boolean; allows: boolean }>();

it("turns one phone on with a link, once, and only by a yes", async () => {
  const s = await start();
  const { token, until, replaced } = await makeLink(s);
  expect([until, replaced]).toEqual([START + 48 * HOUR, false]);
  expect((await s.overview()).link).toEqual({ until, tries: false });
  // Apps such as WhatsApp open a link by themselves.
  for (let i = 0; i < 3; i++) expect(await look(s, token)).toBe(204);
  const key = newKey();
  const res = await yes(s, token, key);
  expect(res.statusCode).toBe(201);
  expect(await me(s, key)).toMatchObject({ link: true, allows: false });
  expect((await s.send(key)).statusCode).toBe(201);
  expect(await s.overview()).toMatchObject({
    link: null,
    phones: [{ id: res.json<{ id: number }>().id, on: true, link: true, allows: false, testOnly: true, pictures: 1 }],
  });
  expect(await look(s, token)).toBe(410);
  expect((await yes(s, token, newKey())).statusCode).toBe(410);
  expect((await s.overview()).phones).toHaveLength(1);
  // The page puts the new camera model in one, and can say so for as long as that one waits.
  await s.owner("POST", "/link", { tries: true });
  expect((await s.overview()).link).toEqual({ until, tries: true });
});

it("gives the same phone the same answer for ten minutes, when the first one got lost", async () => {
  const s = await start();
  const { token } = await makeLink(s);
  const key = newKey();
  const first = (await yes(s, token, key)).json<object>();
  s.clock.now += 9 * 60_000;
  const again = await yes(s, token, key);
  expect([again.statusCode, again.json<object>()]).toEqual([201, first]);
  expect((await yes(s, token, newKey())).statusCode).toBe(410);
  s.clock.now += 2 * 60_000;
  expect((await yes(s, token, key)).statusCode).toBe(410);
  // It is on all the same.
  expect((await s.send(key)).statusCode).toBe(201);
  expect((await s.overview()).phones).toHaveLength(1);
});

it("never undoes a no with a yes that comes in late", async () => {
  const s = await start();
  const { token } = await makeLink(s);
  const key = newKey();
  await yes(s, token, key, true);
  expect(await me(s, key)).toMatchObject({ allows: true });
  await s.ask("PATCH", "/phone", `Bearer ${key}`, { allows: false });
  expect((await yes(s, token, key, true)).statusCode).toBe(201);
  expect(await me(s, key)).toMatchObject({ allows: false });
  // The other way round it is right.
  await s.ask("PATCH", "/phone", `Bearer ${key}`, { allows: true });
  await yes(s, token, key, false);
  expect(await me(s, key)).toMatchObject({ allows: false });
});

it("only takes a link that is there: not an old, a cancelled or a replaced one, or one from an older code", async () => {
  const s = await start();
  const refused = async (token: string) => {
    expect(await look(s, token)).toBe(410);
    expect((await yes(s, token, newKey())).statusCode).toBe(410);
  };
  const old = await makeLink(s);
  s.clock.now += 48 * HOUR;
  await refused(old.token);
  expect((await s.overview()).link).toBeNull();
  expect((await s.owner("DELETE", "/link")).statusCode).toBe(404);
  const cancelled = await makeLink(s);
  expect(cancelled.replaced).toBe(false);
  expect((await s.owner("DELETE", "/link")).statusCode).toBe(204);
  await refused(cancelled.token);
  const [first, second] = [await makeLink(s), await makeLink(s)];
  expect(second.replaced).toBe(true);
  s.clock.now += 60_000;
  await refused(first.token);
  await refused("nope");
  expect(await look(s, second.token)).toBe(204);
  await s.stop();
  const other = await start({ dir: s.base, code: "another-Long-Random-Code", now: s.clock.now });
  expect((await other.ask("GET", "/phones/link", `Link ${second.token}`)).statusCode).toBe(410);
  expect((await other.overview()).phones).toEqual([]);
});

it("keeps neither the link nor the key where someone could read them, and forgets the link's print", async () => {
  const s = await start();
  const { token } = await makeLink(s);
  const key = newKey();
  await yes(s, token, key);
  const waiting = await makeLink(s);
  const everything = allFiles(s.base);
  for (const never of [token, key, waiting.token]) expect(everything).not.toContain(never);
  const print = (await import("node:crypto")).createHash("sha256").update(token).digest("hex");
  expect(everything).toContain(print);
  await s.stop();
  await start({ dir: s.base, now: s.clock.now + HOUR });
  expect(allFiles(s.base)).not.toContain(print);
});

it("asks for a link and for a real yes, and not too often", async () => {
  const s = await start();
  const { token } = await makeLink(s);
  const post = async (auth: string | undefined, body?: object) =>
    (await s.ask("POST", "/phones/link", auth, body)).statusCode;
  const key = newKey();
  for (const auth of [undefined, `Code ${token}`, `Bearer ${token}`])
    expect(await post(auth, { key, allows: true })).toBe(401);
  for (const body of [undefined, {}, { key }, { allows: true }, { key: "short", allows: true }, { key, allows: "yes" }])
    expect(await post(`Link ${token}`, body)).toBe(400);
  for (const method of ["POST", "DELETE"] as const)
    for (const auth of [undefined, "Code wrong", `Link ${token}`])
      expect((await s.ask(method, "/link", auth)).statusCode).toBe(401);
  s.clock.now += 60_000;
  for (let i = 0; i < 20; i++) expect(await look(s, "nope")).toBe(410);
  expect(await look(s, token)).toBe(429);
  // Someone else isn't held up by that, and neither is the owner.
  expect((await s.ask("GET", "/phones/link", `Link ${token}`, undefined, "9.9.9.9")).statusCode).toBe(204);
  expect((await s.owner("GET", "/")).statusCode).toBe(200);
});

it("takes a phone that is on already for the same one: it may never have heard that it was turned on", async () => {
  const s = await start();
  const key = newKey();
  const first = (await yes(s, (await makeLink(s)).token, key, true)).json<{ id: number }>();
  // By then its first link is too old to ask again with.
  s.clock.now += HOUR;
  const { token } = await makeLink(s);
  const res = await yes(s, token, key);
  expect([res.statusCode, res.json<{ id: number }>().id]).toEqual([201, first.id]);
  expect(await me(s, key)).toMatchObject({ link: true, allows: false });
  expect(await look(s, token)).toBe(410);
  expect((await s.overview()).phones).toHaveLength(1);
});

it("lets the phone's user decide about training, and the owner only be stricter", async () => {
  const s = await start();
  const phone = await s.addPhoneByLink();
  const own = await s.addPhone();
  const state = async (id: number) => {
    const { allows, testOnly } = (await s.overview()).phones.find((p) => p.id === id)!;
    return [allows, testOnly];
  };
  const strict = async (id: number, testOnly: unknown) =>
    (await s.owner("PATCH", `/phones/${id}`, { testOnly })).statusCode;
  const allow = async (key: string, allows: unknown) =>
    (await s.ask("PATCH", "/phone", `Bearer ${key}`, { allows })).statusCode;
  expect(await state(phone.id)).toEqual([false, true]);
  // His own box, which he can also untick. It stays only for testing: the phone's user wants that.
  for (const on of [true, false]) {
    expect(await strict(phone.id, on)).toBe(204);
    expect((await s.overview()).phones[0]).toMatchObject({ strict: on, allows: false, testOnly: true });
  }
  // In advance: it stays so when its user allows it later.
  expect(await strict(phone.id, true)).toBe(204);
  expect(await allow(phone.key, true)).toBe(204);
  expect(await state(phone.id)).toEqual([true, true]);
  expect(await strict(phone.id, false)).toBe(204);
  expect(await state(phone.id)).toEqual([true, false]);
  expect(await strict(phone.id, true)).toBe(204);
  expect(await state(phone.id)).toEqual([true, true]);
  expect(await strict(phone.id, false)).toBe(204);
  expect(await state(phone.id)).toEqual([true, false]);
  expect(await allow(phone.key, false)).toBe(204);
  expect(await state(phone.id)).toEqual([false, true]);
  // A phone that the owner turned on himself: he decides, both ways.
  expect(await state(own.id)).toEqual([true, false]);
  expect(await allow(own.key, false)).toBe(409);
  for (const testOnly of [true, false]) {
    expect(await strict(own.id, testOnly)).toBe(204);
    expect(await state(own.id)).toEqual([true, testOnly]);
  }
  for (const wrong of [undefined, "yes", 1]) {
    expect(await allow(phone.key, wrong)).toBe(400);
    expect(await strict(own.id, wrong)).toBe(400);
  }
  expect(await strict(99, true)).toBe(404);
  // One phone never changes another, and the owner's way isn't open to it.
  expect((await s.ask("PATCH", `/phones/${own.id}`, `Bearer ${phone.key}`, { testOnly: true })).statusCode).toBe(401);
});

it("keeps what is only for testing out of the training folder, and says when both show the same board", async () => {
  const s = await start();
  const own = await s.addPhone();
  const friend = await s.addPhoneByLink();
  const frame = (t: number) => ({ t, type: "frame", ms: 90, board: true, tips: [] });
  await s.send(own.key);
  await s.send(friend.key);
  await s.sendLog(friend.key, [frame(START)]);
  const [evening] = (await s.overview()).evenings;
  expect(evening).toMatchObject({ phones: [own.id, friend.id], testPhones: [friend.id], testOnly: false, test: false });
  const names = async () =>
    [...(await s.unzipped()).keys()].filter((f) => f !== "README.txt").map((f) => f.replace(/\/.*\//, "/"));
  expect(await names()).toEqual([
    ...["0001-game1-turn00-A-dart.jpg", "pictures.jsonl", "visits.jsonl", "split.jsonl"].map((f) => `training/${f}`),
    ...["0002-game1-turn00-B-dart.jpg", "log-game1-B.jsonl"].map((f) => `test-only/${f}`),
    ...["pictures.jsonl", "visits.jsonl", "logs.jsonl", "split.jsonl"].map((f) => `test-only/${f}`),
  ]);
  const split = [...(await s.unzipped())]
    .filter(([name]) => name.endsWith("split.jsonl"))
    .map(([, data]) => data.toString());
  expect(split[0]).toBe('{"phone":"A","folder":"training"}\n{"phone":"B","folder":"test-only"}\n');
  expect(split[1]).toBe(split[0]);
  // The whole evening only for testing: one folder, and nothing to warn about.
  await s.owner("PATCH", `/evenings/${evening!.id}`, { testOnly: true });
  expect((await names()).every((f) => f.startsWith("test-only/") && !f.includes("split"))).toBe(true);
  await s.owner("PATCH", `/evenings/${evening!.id}`, { testOnly: false });
  // Unticking the owner's box makes no difference while the phone's user only allows testing.
  for (const testOnly of [true, false]) await s.owner("PATCH", `/phones/${friend.id}`, { testOnly });
  expect((await names()).filter((f) => f.startsWith("training/")).join()).not.toContain("-B-");
  // It counts for what was sent before, too.
  await s.ask("PATCH", "/phone", `Bearer ${friend.key}`, { allows: true });
  expect((await names()).every((f) => f.startsWith("training/") && !f.includes("split"))).toBe(true);
});

it("says that an evening changed since the download when something of it is only for testing now, or no longer", async () => {
  const s = await start();
  const friend = await s.addPhoneByLink(true);
  const own = await s.addPhone();
  await s.send(friend.key);
  await s.send(own.key);
  const [{ id }] = (await s.overview()).evenings as unknown as [{ id: string }];
  const downloaded = async () => (await s.overview()).evenings[0]!.downloaded;
  const allow = (allows: boolean) => s.ask("PATCH", "/phone", `Bearer ${friend.key}`, { allows });
  const strict = (testOnly: boolean) => s.owner("PATCH", `/phones/${friend.id}`, { testOnly });
  const evening = (testOnly: boolean) => s.owner("PATCH", `/evenings/${id}`, { testOnly });
  for (const [what, change, expected] of [
    ["the user says no", () => allow(false), "changed"],
    ["and no once more", () => allow(false), "yes"],
    // It was that already.
    ["the owner is strict too", () => strict(true), "yes"],
    ["the user says yes, but the owner is strict", () => allow(true), "yes"],
    ["the owner isn't any more", () => strict(false), "changed"],
    ["the whole evening", () => evening(true), "changed"],
    ["a phone of an evening that is only for testing", () => strict(true), "yes"],
    ["not the whole evening any more", () => evening(false), "changed"],
  ] as const) {
    await s.unzipped();
    expect(await downloaded(), what).toBe("yes");
    await change();
    expect(await downloaded(), what).toBe(expected);
  }
});

it("keeps the owner's own choice for an evening apart from what its phones allow", async () => {
  const s = await start();
  const friend = await s.addPhoneByLink();
  await s.send(friend.key);
  const evening = async () => (await s.overview()).evenings[0]!;
  const { id } = await evening();
  const folders = async () => [...(await s.unzipped()).keys()].slice(1).map((f) => f.split("/")[0]);
  const choose = async (testOnly: boolean) => (await s.owner("PATCH", `/evenings/${id}`, { testOnly })).statusCode;
  expect(await evening()).toMatchObject({ testOnly: false, test: false, testPhones: [friend.id] });
  expect(new Set(await folders())).toEqual(new Set(["test-only"]));
  // In advance: it stays so when the phone's user allows training later.
  expect(await choose(true)).toBe(204);
  await s.ask("PATCH", "/phone", `Bearer ${friend.key}`, { allows: true });
  expect(await evening()).toMatchObject({ testOnly: true, testPhones: [] });
  expect(new Set(await folders())).toEqual(new Set(["test-only"]));
  expect(await choose(false)).toBe(204);
  expect(new Set(await folders())).toEqual(new Set(["training"]));
});

it("lets a phone stop and delete everything of itself, and says whether there are copies", async () => {
  const s = await start();
  const [friend, own] = [await s.addPhoneByLink(true), await s.addPhone()];
  await s.send(friend.key);
  await s.send(own.key);
  const remove = async () =>
    (await s.ask("DELETE", "/phone/pictures", `Bearer ${friend.key}`)).json<{ deleted: number; downloaded: boolean }>();
  expect(await remove()).toMatchObject({ deleted: 1, downloaded: false });
  await s.send(friend.key);
  await s.unzipped();
  expect(await remove()).toMatchObject({ deleted: 1, downloaded: true });
  expect((await s.ask("DELETE", "/phone", `Bearer ${friend.key}`)).statusCode).toBe(204);
  expect((await s.overview()).phones).toMatchObject([{ id: own.id, pictures: 1 }]);
  // Nothing of what the owner may see or do.
  for (const [method, path] of [
    ["GET", "/"],
    ["GET", "/evenings/x"],
    ["POST", "/link"],
    ["DELETE", "/pictures"],
  ] as const)
    expect((await s.ask(method, path, `Bearer ${own.key}`)).statusCode).toBe(401);
  expect(CODE).not.toBe("");
});
