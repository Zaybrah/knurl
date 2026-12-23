import { afterEach, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { runInNewContext, Script } from "node:vm";
import { WebSocket } from "ws";
import { buildApp, type AppOptions } from "../app";
import { loadConfig } from "../config";
import { Store } from "../store";
import { phonePage, tvPage } from "./pages";

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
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
  const open = async (hello: object) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/tv/ws`);
    const got: Record<string, string>[] = [];
    let closed = false;
    socket.on("message", (data: Buffer) => got.push(JSON.parse(data.toString()) as Record<string, string>));
    socket.on("close", () => (closed = true));
    const say = (m: object) => socket.send(JSON.stringify(m));
    await new Promise((r) => socket.once("open", r));
    say(hello);
    const next = async (k: string) => {
      await expect.poll(() => got.some((m) => m.k === k)).toBe(true);
      return got.find((m) => m.k === k)!;
    };
    return { got, say, next, closed: () => closed, leave: () => socket.close() };
  };
  const tv = () => open({ k: "hello", role: "tv", origin: "https://knurl.example" });
  const phone = (code: string) => open({ k: "hello", role: "phone", code });
  return { app, logged, tv, phone };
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
  phone.say({ k: "something else" });
  tv.say({ k: "answer", sdp: "two" });
  tv.say({ k: "state", result: "There is a picture" });
  expect(await tv.next("offer")).toEqual({ k: "offer", sdp: "one" });
  expect(await phone.next("answer")).toEqual({ k: "answer", sdp: "two" });
  await phone.next("state");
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

  const s = await start({ maxMessages: 5 });
  const busy = await s.tv();
  for (let i = 0; i < 5; i++) busy.say({ k: "ping" });
  await expect.poll(busy.closed).toBe(true);
  const all = await Promise.all(Array.from({ length: 20 }, () => s.tv()));
  await Promise.all(all.map((t) => t.next("code")));
  expect((await (await s.tv()).next("refused")).why).toBe("busy");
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
  expect(counts).toEqual({ "home IPv4": 5, "home IPv6": 1, "hidden name": 1, "left out": 7 });
});
