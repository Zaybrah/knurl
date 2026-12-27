import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { allFiles, another, CODE, HOUR, START, start } from "./test-server";

/** A phone that was stopped or removed: what its key is still good for. */

type Server = Awaited<ReturnType<typeof start>>;
const frame = (t: number) => ({ t, type: "frame", ms: 90, board: true, tips: [] });
const left = async (s: Server, key: string) => {
  const res = await s.ask("GET", "/phone/left", `Bearer ${key}`);
  return res.statusCode === 200 ? res.json<object>() : res.statusCode;
};
const remove = async (s: Server, key: string) => {
  const res = await s.ask("DELETE", "/phone/pictures", `Bearer ${key}`);
  return res.statusCode === 200 ? res.json<{ deleted: number; downloaded: boolean }>() : res.statusCode;
};
const stop = (s: Server, key: string) => s.ask("DELETE", "/phone", `Bearer ${key}`);
const again = async (s: Server, key: string, allows = false) => {
  const { token } = (await s.owner("POST", "/link")).json<{ token: string }>();
  return (await s.ask("POST", "/phones/link", `Link ${token}`, { key, allows })).json<{ id: number }>();
};

it.each([
  ["its user stopped", async (s: Server, p: { id: number; key: string }) => void (await stop(s, p.key))],
  ["the owner removed", async (s: Server, p: { id: number }) => void (await s.owner("DELETE", `/phones/${p.id}`))],
])("only lets a phone that %s ask what is left of it, and delete that", async (_, off) => {
  const s = await start();
  const [phone, own] = [await s.addPhoneByLink(true), await s.addPhone()];
  await s.send(phone.key);
  await s.sendLog(phone.key, [frame(START)]);
  await s.send(own.key);
  const [evening] = (await s.overview()).evenings;
  const { pictures } = (await s.owner("GET", `/evenings/${evening!.id}`)).json<{ pictures: { id: string }[] }>();
  await off(s, phone);
  const { token } = (await s.owner("POST", "/link")).json<{ token: string }>();
  // Everything else that the server has, with each way to give a key.
  const before = JSON.stringify((await s.overview()).phones);
  for (const scheme of ["Bearer", "Code", "Link"])
    for (const [method, path, body] of [
      ["GET", "/phone"],
      ["PATCH", "/phone", { allows: true }],
      ["DELETE", "/phone"],
      ["POST", "/test-evening", { room: "ROOM22", clientId: "x", on: true }],
      ["GET", "/"],
      ["POST", "/phones", { key: phone.key }],
      ["POST", "/link"],
      ["DELETE", "/link"],
      ["GET", `/evenings/${evening!.id}`],
      ["GET", `/evenings/${evening!.id}/file`],
      ["DELETE", `/evenings/${evening!.id}`],
      ["PATCH", `/phones/${phone.id}`, { testOnly: false }],
      ["DELETE", `/phones/${own.id}/pictures`],
      ["GET", `/pictures/${pictures[0]!.id}`],
      ["DELETE", "/pictures"],
      ["POST", "/download"],
    ] as const) {
      s.clock.now += 60_000;
      expect((await s.ask(method, path, `${scheme} ${phone.key}`, body)).statusCode, `${scheme} ${path}`).toBe(401);
    }
  const link = { key: phone.key, allows: true };
  expect((await s.ask("POST", "/phones/link", `Bearer ${phone.key}`, link)).statusCode).toBe(401);
  expect((await s.ask("POST", "/phones/link", `Link ${phone.key}`, link)).statusCode).toBe(410);
  // The helpers ask for a number first, which this phone doesn't get any more. Here it has the right one all the same.
  expect((await s.send(phone.key, { deletes: phone.deletes })).statusCode).toBe(401);
  expect((await s.sendLog(phone.key, [frame(START + 1)], { deletes: phone.deletes })).statusCode).toBe(401);
  expect(JSON.stringify((await s.overview()).phones)).toBe(before);

  expect(await left(s, phone.key)).toEqual({ on: false, server: true, copies: false });
  expect(await remove(s, phone.key)).toMatchObject({ deleted: 1, downloaded: false });
  expect(await s.overview()).toMatchObject({ evenings: [{ pictures: 1, logs: [] }], phones: [{ id: own.id }] });
  // Nothing is left, so the server forgets the phone. The link has waited all the time.
  expect([await left(s, phone.key), await remove(s, phone.key)]).toEqual([401, 401]);
  expect(allFiles(s.base)).not.toContain(createHash("sha256").update(phone.key).digest("hex"));
  expect((await s.ask("GET", "/phones/link", `Link ${token}`)).statusCode).toBe(204);
});

it("takes nothing of a picture that was on its way when the phone was stopped", async () => {
  const s = await start();
  const phone = await s.addPhoneByLink();
  await s.send(phone.key);
  const res = await s.send(phone.key, {}, another(), () => stop(s, phone.key));
  expect(res.statusCode).toBe(410);
  expect((await s.overview()).phones).toMatchObject([{ on: false, pictures: 1 }]);
});

it("knows the phone again with a new link: a delete and a no reach all it ever sent", async () => {
  const s = await start();
  const first = await s.addPhoneByLink(true);
  await s.send(first.key);
  await s.sendLog(first.key, [frame(START)]);
  await s.unzipped();
  await stop(s, first.key);
  s.clock.now += 24 * HOUR;
  expect((await again(s, first.key)).id).toBe(first.id);
  await s.send(first.key);
  // Without the tick this time.
  const { evenings, phones } = await s.overview();
  expect(phones).toMatchObject([{ on: true, allows: false, testOnly: true, pictures: 2, addedAt: s.clock.now }]);
  expect(evenings.map((e) => [e.testPhones, e.downloaded])).toEqual([
    [[first.id], "no"],
    [[first.id], "changed"],
  ]);
  expect([...(await s.unzipped()).keys()].filter((f) => f.startsWith("training/"))).toEqual([]);
  expect(await remove(s, first.key)).toMatchObject({ deleted: 2, downloaded: true });
  expect((await s.overview()).evenings).toEqual([]);
});

it("knows the phone again with the code, and that lets nobody train on it who couldn't before", async () => {
  const s = await start();
  const phone = await s.addPhoneByLink();
  await s.send(phone.key);
  await stop(s, phone.key);
  const on = async (key?: unknown) => s.owner("POST", "/phones", key === undefined ? undefined : { key });
  const res = (await on(phone.key)).json<{ id: number; key: string; link: boolean; deletes: number }>();
  expect(res).toMatchObject({ id: phone.id, key: phone.key, link: true });
  // What still waited on the phone from before that isn't taken any more.
  const sent = async (deletes: number) => (await s.send(phone.key, { deletes })).statusCode;
  expect([await sent(phone.deletes), await sent(res.deletes)]).toEqual([410, 201]);
  expect((await s.overview()).phones).toMatchObject([{ on: true, allows: false, pictures: 2 }]);
  // A key that the server doesn't know is a new phone's, and without one it makes one.
  const other = "k".repeat(43);
  expect((await on(other)).json()).toMatchObject({ key: other, link: false });
  expect((await on()).json<{ key: string }>().key).toMatch(/^[\w-]{43}$/);
  for (const wrong of ["short", 5, null]) expect((await on(wrong)).statusCode).toBe(400);
  expect((await s.overview()).phones).toHaveLength(3);
});

it("lets a phone from before a new code delete what it sent", async () => {
  const s = await start();
  const phone = await s.addPhoneByLink(true);
  await s.send(phone.key);
  await s.stop();
  const other = await start({ dir: s.base, code: "another-Long-Random-Code", now: s.clock.now });
  expect((await other.send(phone.key, { deletes: phone.deletes })).statusCode).toBe(401);
  expect(await left(other, phone.key)).toEqual({ on: false, server: true, copies: false });
  expect(await remove(other, phone.key)).toMatchObject({ deleted: 1 });
  expect((await other.overview()).phones).toEqual([]);
});

it("says whether anything of a phone was ever downloaded, and nothing else of the evening counts", async () => {
  const s = await start();
  const [early, late] = [await s.addPhone(), await s.addPhone()];
  await s.send(early.key);
  await s.unzipped();
  await s.send(late.key);
  expect(await remove(s, late.key)).toMatchObject({ downloaded: false });
  expect(await left(s, early.key)).toEqual({ on: true, server: true, copies: true });
  expect(await remove(s, early.key)).toMatchObject({ deleted: 1, downloaded: true });
  // Someone can still have that file.
  await s.send(early.key);
  expect(await left(s, early.key)).toEqual({ on: true, server: true, copies: false });
  expect(await remove(s, early.key)).toMatchObject({ deleted: 1, downloaded: true });
});

it("remembers who was in an evening that is gone only by a number, and until that phone's delete", async () => {
  const s = await start();
  const [phone, never] = [await s.addPhoneByLink(true), await s.addPhoneByLink(true)];
  await s.send(phone.key);
  await s.unzipped();
  await s.send(never.key);
  await s.owner("DELETE", "/pictures");
  for (const p of [phone, never]) await stop(s, p.key);
  // Nothing of this one was ever in a copy.
  expect(await left(s, never.key)).toBe(401);
  expect(await left(s, phone.key)).toEqual({ on: false, server: false, copies: true });
  // Longer than the server remembers a delete for other reasons.
  s.clock.now += 400 * 24 * HOUR;
  await s.stop();
  const later = await start({ dir: s.base, now: s.clock.now });
  const gone = async () => (await later.owner("GET", "/")).json<{ gone: object[] }>().gone;
  expect(await gone()).toMatchObject([{ copies: false, lost: false, takenBack: [] }]);
  const kept = allFiles(s.base);
  for (const never of ["ROOM22", "g_first", phone.key, CODE]) expect(kept).not.toContain(never);
  expect(await remove(later, phone.key)).toMatchObject({ deleted: 0, downloaded: true });
  expect(await left(later, phone.key)).toBe(401);
  expect((await later.overview()).phones).toEqual([]);
  expect(await gone()).toMatchObject([{ takenBack: [{ phone: phone.id, times: 1 }] }]);
  // From then on the script has a year to hear of it.
  await later.stop();
  for (const [days, expected] of [
    [364, 1],
    [366, 0],
  ] as const) {
    const s = await start({ dir: later.base, now: later.clock.now + days * 24 * HOUR });
    expect((await s.owner("GET", "/")).json<{ gone: object[] }>().gone, `${days}`).toHaveLength(expected);
    await s.stop();
  }
});

it("leaves the copies of other evenings alone when a phone is deleted from one", async () => {
  const s = await start();
  const { id, key } = await s.addPhone();
  await s.send(key);
  await s.send(key, { room: "OTHER2", game: "g_other" });
  await s.unzipped();
  const [first] = (await s.overview()).evenings;
  await s.owner("DELETE", `/evenings/${first!.id}?phone=${id}`);
  await s.owner("DELETE", "/pictures");
  const gone = async () =>
    (await s.owner("GET", "/"))
      .json<{ gone: { id: string; takenBack: object[] }[] }>()
      .gone.filter((g) => g.id !== first!.id);
  expect(await gone()).toMatchObject([{ takenBack: [] }]);
  expect(await left(s, key)).toMatchObject({ server: false, copies: true });
  await remove(s, key);
  expect(await gone()).toMatchObject([{ takenBack: [{ phone: id, times: 1 }] }]);
});

it("takes the last single picture of a phone for a delete of all of it", async () => {
  const s = await start();
  const [a, b] = [await s.addPhone(), await s.addPhone()];
  await s.send(a.key);
  await s.send(b.key);
  await s.unzipped();
  const [{ id }] = (await s.overview()).evenings as unknown as [{ id: string }];
  const { pictures } = (await s.owner("GET", `/evenings/${id}`)).json<{ pictures: { id: string; phone: number }[] }>();
  await s.owner("DELETE", `/pictures/${pictures.find((p) => p.phone === a.id)!.id}`);
  expect(await left(s, a.key)).toEqual({ on: true, server: false, copies: false });
  await remove(s, b.key);
  expect((await s.owner("GET", "/")).json<{ gone: object[] }>().gone).toMatchObject([
    { id, copies: true, lost: false },
  ]);
});
