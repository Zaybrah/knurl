import { afterEach, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { runInNewContext, Script } from "node:vm";
import { PROTOCOL_VERSION } from "@knurl/protocol";
import QRCode from "qrcode";
import { WebSocket } from "ws";
import { buildApp, type AppOptions } from "../app";
import { loadConfig } from "../config";
import { Store } from "../store";
import { readMessage } from "./messages";
import { phonePage, tvPage } from "./pages";

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of apps.splice(0)) await app.close();
});

async function start(videoTest: AppOptions["videoTest"], logged: string[] = []) {
  const app = await buildApp({
    store: new Store(":memory:"),
    videoTest: videoTest ?? false,
    logger: { level: "trace", stream: { write: (line: string) => void logged.push(line) } },
  });
  apps.push(app);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  logged.length = 0;
  /** A page that is open on a device. */
  const open = async (hello: object | null, address = "203.0.113.1", path = "/api/tv/ws", autoPong = true) => {
    const headers = { "x-forwarded-for": address };
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers, autoPong });
    const got: Record<string, string>[] = [];
    let closed = false;
    socket.on("message", (data: Buffer) => got.push(JSON.parse(data.toString()) as Record<string, string>));
    socket.on("close", () => (closed = true));
    const say = (m: object) => socket.send(JSON.stringify(m));
    await new Promise((r) => socket.once("open", r));
    if (hello) say(hello);
    const next = async (k: string) => {
      await expect.poll(() => got.some((m) => m.k === k)).toBe(true);
      return got.find((m) => m.k === k)!;
    };
    return { got, say, next, closed: () => closed, leave: () => socket.close(), socket };
  };
  const tv = (address?: string, autoPong = true) =>
    open({ k: "hello", role: "tv", origin: "https://knurl.example" }, address, undefined, autoPong);
  const phone = (code: string, address?: string) => open({ k: "hello", role: "phone", code }, address);
  return { app, logged, open, tv, phone };
}

it("isn't there unless it is turned on", async () => {
  const { app } = await start(undefined);
  for (const url of ["/api/tv", "/api/tv/", "/api/tv/phone"]) expect((await app.inject({ url })).statusCode).toBe(404);
  expect(loadConfig({}).videoTest).toBe(false);
  expect(loadConfig({ VIDEO_TEST: "1" }).videoTest).toBe(false);
  expect(loadConfig({ VIDEO_TEST: "true" }).videoTest).toBe(true);
  const on = await start(true);
  for (const url of ["/api/tv", "/api/tv/phone"]) {
    const res = await on.app.inject({ url });
    expect([res.statusCode, res.headers["cache-control"], res.headers["x-robots-tag"]]).toEqual([
      200,
      "no-store",
      "noindex",
    ]);
  }
});

it("connects one phone to one TV with a code, and passes on only what they need", async () => {
  const s = await start(true);
  const tv = await s.tv();
  const { code, qr } = await tv.next("code");
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
  expect(qr).toContain("<svg");
  const phone = await s.phone(code!.toLowerCase());
  await phone.next("joined");
  await tv.next("phone-here");
  phone.say({ k: "offer", sdp: "one" });
  tv.say({ k: "answer", sdp: "two" });
  tv.say({ k: "state", result: "There is a picture", why: "", ok: true, more: "x" });
  expect(await tv.next("offer")).toEqual({ k: "offer", sdp: "one" });
  expect(await phone.next("answer")).toEqual({ k: "answer", sdp: "two" });
  expect(await phone.next("state")).toEqual({
    ...{ k: "state", result: "There is a picture", why: "" },
    ...{ ok: true, failed: false },
  });
  expect(tv.got.map((m) => m.k)).toEqual(["code", "phone-here", "offer"]);

  // Not a second phone, another code, or another pair's messages.
  expect((await (await s.phone(code!)).next("refused")).why).toBe("taken");
  expect((await (await s.phone("AAAAAA")).next("refused")).why).toBe("no-code");
  const other = await s.tv();
  await other.next("code");
  phone.say({ k: "details", text: "x" });
  await tv.next("details");
  expect(other.got).toHaveLength(1);

  // The phone can come back with the same code. When the TV goes, the code is over.
  phone.leave();
  await tv.next("phone-gone");
  const back = await s.phone(code!);
  await back.next("joined");
  tv.leave();
  await back.next("tv-gone");
  await expect.poll(back.closed).toBe(true);
  expect((await (await s.phone(code!)).next("refused")).why).toBe("no-code");
});

it("ends by itself, and limits what one device can send and how many tests there are", async () => {
  const short = await start({ lastsMs: 300 });
  const tv = await short.tv();
  const phone = await short.phone((await tv.next("code")).code!);
  await Promise.all([tv.next("over"), phone.next("over")]);
  await expect.poll(() => tv.closed() && phone.closed()).toBe(true);

  const s = await start(true);
  const mine = [await s.tv(), await s.tv(), await s.tv()];
  for (const t of mine) await t.next("code");
  expect((await (await s.tv()).next("refused")).why).toBe("busy");
  for (let i = 3; i < 20; i++) await (await s.tv(`203.0.113.${i}`)).next("code");
  expect((await (await s.tv("203.0.113.99")).next("refused")).why).toBe("busy");
  // A place is free as soon as the TV has gone.
  mine[0]!.leave();
  await expect.poll(mine[0]!.closed).toBe(true);
  await (await s.tv()).next("code");
});

it("starts only ten tests a minute for one address", async () => {
  const clock = { now: 0 };
  const s = await start({ now: () => clock.now });
  for (let i = 0; i < 10; i++) {
    const tv = await s.tv();
    await tv.next("code");
    tv.leave();
    await expect.poll(tv.closed).toBe(true);
  }
  expect((await (await s.tv()).next("refused")).why).toBe("busy");
  clock.now = 60_000;
  await (await s.tv()).next("code");
});

it("survives every kind of broken message, and a game goes on", async () => {
  const s = await start(true);
  const { code: room } = (await s.app.inject({ method: "POST", url: "/api/rooms" })).json<{ code: string }>();
  const remote = await s.open(
    { type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote" },
    "203.0.113.7",
    "/ws",
  );
  const states = () => remote.got.filter((m) => m.type === "state").length;
  await expect.poll(states).toBe(1);
  remote.say({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
  await expect.poll(states).toBe(2);

  const deep = "[".repeat(8000) + "]".repeat(8000);
  const broken = [
    "null",
    "",
    "{",
    "1",
    "true",
    '"x"',
    "[]",
    "[null]",
    "{}",
    deep,
    '{"k":null}',
    '{"k":{}}',
    '{"k":"x"}',
  ]
    .concat(['{"k":["hello"]}', '{"k":"constructor"}', '{"k":"hello"}', '{"k":"hello","role":"tv"}'])
    .concat(['{"k":"hello","role":"tv","origin":{}}', '{"k":"hello","role":"tv","origin":"javascript:1"}'])
    .concat(['{"k":"hello","role":"phone"}', '{"k":"hello","role":"phone","code":{"toUpperCase":1}}'])
    .concat([
      '{"k":"offer"}',
      '{"k":"offer","sdp":null}',
      '{"k":"state","result":1,"why":""}',
      '{"k":"details","text":[]}',
    ]);
  for (const text of broken) expect(readMessage(text)).toBeNull();
  const send = async (text: string | Buffer, i: number) => {
    const first = await s.open(null, `203.0.113.${10 + i}`);
    first.socket.send(text);
    await expect.poll(first.closed).toBe(true);
    const address = `198.51.100.${i}`;
    const tv = await s.tv(address);
    const phone = await s.phone((await tv.next("code")).code!, address);
    await phone.next("joined");
    phone.socket.send(text);
    await expect.poll(phone.closed).toBe(true);
    await tv.next("phone-gone");
    tv.leave();
    await expect.poll(tv.closed).toBe(true);
  };
  const all = [...broken, Buffer.from('{"k":"ping"}'), Buffer.from([255, 0, 1])];
  for (let i = 0; i < all.length; i += 9) await Promise.all(all.slice(i, i + 9).map((text, n) => send(text, i + n)));
  // Something else that goes wrong while a message is handled.
  vi.spyOn(QRCode, "toString").mockImplementationOnce(() => Promise.reject(new Error("no")) as never);
  await expect.poll((await s.tv()).closed).toBe(true);

  remote.say({ type: "throw", dart: { segment: "T20" } });
  await expect.poll(states).toBe(3);
  expect(remote.closed()).toBe(false);
}, 20_000);

it("doesn't keep what a device doesn't read", async () => {
  const s = await start({ maxMessages: 1_000_000 });
  const tv = await s.tv();
  const phone = await s.phone((await tv.next("code")).code!);
  await phone.next("joined");
  tv.socket.pause();
  let sent = 0;
  while (!phone.closed() && sent < 5000) {
    phone.say({ k: "offer", sdp: "x".repeat(15_000) });
    if (++sent % 20 === 0) await new Promise((r) => setTimeout(r, 1));
  }
  expect(sent).toBeLessThan(5000);
  await phone.next("over");
  // The TV never answers that it's closing, and yet nothing of it stays in the server.
  await expect.poll(() => s.app.websocketServer.clients.size, { timeout: 3000 }).toBe(0);
  tv.socket.terminate();
});

it("counts what is sent in a test and who joins it, also when phones come and go", async () => {
  const s = await start({ maxMessages: 10 });
  const tv = await s.tv();
  const { code } = await tv.next("code");
  for (const last of [false, false, true]) {
    const phone = await s.phone(code!);
    await phone.next("joined");
    for (let i = 0; i < 4; i++) phone.say({ k: "ping" });
    if (last) await phone.next("over");
    phone.leave();
    await expect.poll(phone.closed).toBe(true);
  }
  await expect.poll(tv.closed).toBe(true);

  const other = await s.tv();
  const next = (await other.next("code")).code!;
  for (let i = 0; i < 20; i++) {
    const phone = await s.phone(next);
    await phone.next("joined");
    phone.leave();
    await expect.poll(phone.closed).toBe(true);
    await expect.poll(() => other.got.filter((m) => m.k === "phone-gone").length).toBe(i + 1);
  }
  await (await s.phone(next)).next("refused");
  await other.next("over");
});

it("closes a refused connection, and stops someone who guesses codes", async () => {
  const clock = { now: 0 };
  const s = await start({ now: () => clock.now });
  const tv = await s.tv();
  const { code } = await tv.next("code");
  const guess = async (typed: string, address?: string) => {
    const phone = await s.phone(typed, address);
    const { why } = await phone.next("refused");
    await expect.poll(phone.closed).toBe(true);
    return why;
  };
  for (let i = 0; i < 10; i++) expect(await guess("AAAAAA")).toBe("no-code");
  // From now on a right code gets the same answer as a wrong one. Another address isn't affected.
  for (const typed of ["AAAAAA", code!]) expect(await guess(typed)).toBe("later");
  const phone = await s.phone(code!, "203.0.113.2");
  await phone.next("joined");
  phone.leave();
  await tv.next("phone-gone");
  // The refused ones hold no places.
  await (await s.tv()).next("code");
  clock.now = 60_000;
  await (await s.phone(code!)).next("joined");
});

it("limits the connections of one address and of everyone together", async () => {
  const s = await start(true);
  const silent = await Promise.all(Array.from({ length: 8 }, () => s.open(null)));
  expect((await (await s.open(null)).next("refused")).why).toBe("later");
  silent[0]!.leave();
  await expect.poll(silent[0]!.closed).toBe(true);
  await s.open(null);
  for (let i = 8; i < 60; i++) await s.open(null, `203.0.${113 + (i >> 3)}.9`);
  expect((await (await s.open(null, "198.51.100.1")).next("refused")).why).toBe("later");
});

it("notices a TV that is gone without a word, also before its code is ready", async () => {
  const s = await start({ heartbeatMs: 150 });
  const tv = await s.tv(undefined, false);
  const phone = await s.phone((await tv.next("code")).code!);
  await phone.next("tv-gone");
  const real = await s.tv();
  await real.next("code");
  await new Promise((r) => setTimeout(r, 600));
  expect(real.closed()).toBe(false);
  real.leave();
  await expect.poll(real.closed).toBe(true);

  const ready: ((qr: string) => void)[] = [];
  vi.spyOn(QRCode, "toString").mockImplementation(() => new Promise<string>((r) => ready.push(r)) as never);
  for (let i = 1; i <= 3; i++) {
    const quick = await s.tv();
    await expect.poll(() => ready.length).toBe(i);
    quick.leave();
    await expect.poll(quick.closed).toBe(true);
  }
  ready.forEach((r) => r("<svg/>"));
  vi.restoreAllMocks();
  await (await s.tv()).next("code");
});

it("logs nothing of it: no code, no address and no request", async () => {
  const s = await start(true);
  await s.app.inject({ url: "/api/tv" });
  const tv = await s.tv();
  const { code } = await tv.next("code");
  const phone = await s.phone(code!);
  await phone.next("joined");
  phone.say({ k: "offer", sdp: "a=candidate:1 1 udp 1 192.168.7.7 5000 typ host" });
  await tv.next("offer");
  phone.leave();
  await tv.next("phone-gone");
  const all = s.logged.join("");
  expect(all).not.toContain(code);
  expect(all).not.toContain("192.168.7.7");
  expect(all).not.toContain("api/tv");
});

it("has pages that stand by themselves and that an old TV browser can read", () => {
  for (const page of [tvPage(1), phonePage(1)]) {
    // Nothing from anywhere else, and no server that helps to connect.
    expect(page).not.toMatch(/https?:\/\/|<link|src=|stun:|turn:/);
    expect(page).toContain("iceServers: []");
    const script = /<script>([\s\S]*)<\/script>/.exec(page)![1]!;
    expect(() => new Script(script)).not.toThrow();
    // Newer than ES5. Texts can hold anything.
    const code = script.replace(/"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|\/\/[^\n]*/g, '""');
    expect(code).not.toMatch(/=>|`|\b(let|const|class|async|await)\b|\?\.|\?\?|\.\.\./);
  }
});

/** The part of the pages that decides which addresses the other device gets. */
const onlyHome = (candidates: string[]) => {
  const script = /<script>([\s\S]*?)function gathered/.exec(tvPage(1))![1]!;
  const run = runInNewContext(`${script}; onlyHome`, { window: {} }) as (
    sdp: string,
    counts: Record<string, number>,
  ) => string;
  const counts = {};
  const sdp = run(["v=0", "c=IN IP6 2001:db8::1", ...candidates].join("\r\n"), counts);
  return { lines: sdp.split("\r\n").slice(1), counts };
};

it("gives the other device only addresses that work inside a home", () => {
  const line = (address: string, proto = "udp") => `a=candidate:1 1 ${proto} 2122 ${address} 5000 typ host`;
  const home = [
    "192.168.1.20",
    "10.0.0.4",
    "172.16.0.9",
    "172.31.255.1",
    "169.254.3.3",
    "fd12:3456::7",
    "1f47-aa.local",
  ];
  const outside = ["172.32.0.1", "100.101.4.5", "84.22.1.9", "2001:db8::1", "fe80::1", "192.169.1.1"];
  const { lines, counts } = onlyHome([...home, ...outside].map((a) => line(a)).concat(line("192.168.1.20", "tcp")));
  expect(lines).toEqual(["c=IN IP4 0.0.0.0", ...home.map((a) => line(a))]);
  // The server doesn't trust a page to do this.
  const tricks = [line("84.22.1.9").replace(/^a/, " a"), line("84.22.1.9").toUpperCase(), line("10.0.0.4.example.com")]
    .concat(["a=candidate:1 1 udp 2122 192.168.1.20 5000 typ srflx raddr 84.22.1.9 rport 1"])
    .concat(`a=x\n${line("84.22.1.9")}\r${line("2001:db8::1")}`);
  for (const k of ["offer", "answer"]) {
    const sdp = ["v=0", "c=IN IP6 2001:db8::1", ...[...home, ...outside].map((a) => line(a)), ...tricks].join("\r\n");
    expect(readMessage(JSON.stringify({ k, sdp }))).toEqual({ k, sdp: ["v=0", ...lines, "a=x"].join("\r\n") });
    expect(onlyHome(tricks).lines).toEqual(["c=IN IP4 0.0.0.0", "a=x"]);
  }
  expect(counts).toEqual({ "home IPv4": 5, "home IPv6": 1, "hidden name": 1, "left out": 7 });
});
