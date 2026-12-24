/**
 * A test, not a part of Knurl: can a phone show its camera on this TV, straight over the home network? Off unless
 * VIDEO_TEST=true. The TV opens /api/tv and shows a code; the phone opens the QR code. To remove it: this folder,
 * `videoTest` in app.ts, config.ts and main.ts, the `qrcode` dependency, and apps/web/e2e/video-test.spec.ts.
 */
import type { WebSocket } from "@fastify/websocket";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomInt } from "node:crypto";
import QRCode from "qrcode";
import { JoinLimit } from "../join-limit";
import { readMessage, type Message } from "./messages";
import { phonePage, tvPage } from "./pages";

export interface VideoTestOptions {
  /** A test ends by itself after this long. */
  lastsMs?: number;
  /** Messages the two devices may send in one test. In half an hour they need about 400. */
  maxMessages?: number;
  /** How often to look whether a device is still there. */
  heartbeatMs?: number;
  now?: () => number;
}

/** At once, from everyone and from one address. */
const MAX_TESTS = 20;
const MAX_TESTS_PER_ADDRESS = 3;
const MAX_SOCKETS = 60;
const MAX_SOCKETS_PER_ADDRESS = 8;
/** From one address in a minute. Above it, a right code gets the same answer. */
const WRONG_CODES_PER_MINUTE = 10;
const TESTS_PER_MINUTE = 10;
/** Phones that may join one test, one after the other. */
const MAX_JOINS = 20;
/** What may wait for a device that doesn't read. An offer is about 6 KB. */
const MAX_WAITING_BYTES = 64 * 1024;
const HELLO_MS = 10_000;
/** Without letters and digits that look alike. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

interface Test {
  code: string;
  tv: WebSocket;
  phone: WebSocket | null;
  address: string;
  joins: number;
  messages: number;
  end: ReturnType<typeof setTimeout>;
}

export function videoTest(addressOf: (req: FastifyRequest) => string, o: VideoTestOptions = {}) {
  const { lastsMs = 30 * 60_000, maxMessages = 1000, heartbeatMs = 15_000 } = o;
  return (app: FastifyInstance, _opts: unknown, done: () => void) => {
    const tests = new Map<string, Test>();
    /** Every open connection, by address, and whether it has answered the last ping. */
    const sockets = new Map<WebSocket, { address: string; answered: boolean }>();
    const guesses = new JoinLimit({ unknownPerMinute: WRONG_CODES_PER_MINUTE, ...(o.now && { now: o.now }) });
    const starts = new JoinLimit({ unknownPerMinute: TESTS_PER_MINUTE, ...(o.now && { now: o.now }) });

    /** Its place is free at once, also when the other side never answers that it's closing. */
    const close = (socket: WebSocket | null) => {
      if (!socket) return;
      sockets.delete(socket);
      socket.close(1000);
      const late = setTimeout(() => socket.terminate(), 1000);
      late.unref();
      socket.once("close", () => clearTimeout(late));
    };
    const send = (to: WebSocket | null, m: object) => {
      if (to?.readyState === to?.OPEN) to?.send(JSON.stringify(m));
    };
    const stop = (test: Test, why: string) => {
      if (!tests.delete(test.code)) return;
      clearTimeout(test.end);
      for (const socket of [test.tv, test.phone]) {
        send(socket, { k: why });
        close(socket);
      }
    };
    const refuse = (socket: WebSocket, why: string) => {
      send(socket, { k: "refused", why });
      close(socket);
      return null;
    };

    const startTest = async (tv: WebSocket, address: string, origin: string) => {
      const mine = [...tests.values()].filter((t) => t.address === address);
      const limit = starts.for(address);
      if (tests.size >= MAX_TESTS || mine.length >= MAX_TESTS_PER_ADDRESS || !limit.allows(""))
        return refuse(tv, "busy");
      limit.noSuchRoom();
      let code: string;
      do code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
      while (tests.has(code));
      const end = setTimeout(() => stop(test, "over"), lastsMs);
      end.unref();
      const test: Test = { code, tv, phone: null, address, joins: 0, messages: 0, end };
      tests.set(code, test);
      // Behind the #, so the code isn't in any log on the way.
      const qr = await QRCode.toString(`${origin}/api/tv/phone#${code}`, { type: "svg", margin: 1 });
      send(tv, { k: "code", code, qr });
      return test;
    };
    const join = (phone: WebSocket, address: string, code: string) => {
      const guess = guesses.for(address);
      if (!guess.allows(code)) return refuse(phone, "later");
      const test = tests.get(code);
      if (!test) {
        guess.noSuchRoom();
        return refuse(phone, "no-code");
      }
      if (test.phone) return refuse(phone, "taken");
      if (++test.joins > MAX_JOINS) {
        stop(test, "over");
        return refuse(phone, "no-code");
      }
      guess.wasIn(code);
      test.phone = phone;
      send(phone, { k: "joined" });
      send(test.tv, { k: "phone-here" });
      return test;
    };
    const passOn = (test: Test, from: WebSocket, m: Message) => {
      const to = from === test.tv ? test.phone : test.tv;
      if (++test.messages > maxMessages) return stop(test, "over");
      if (m.k === "ping" || m.k === "hello" || !to) return;
      // It doesn't read. What waits for it is in the memory of the server that runs the games.
      if (to.bufferedAmount > MAX_WAITING_BYTES) return stop(test, "over");
      send(to, m);
    };

    const heartbeat = setInterval(() => {
      for (const [socket, s] of sockets) {
        if (!s.answered) {
          socket.terminate();
          continue;
        }
        s.answered = false;
        socket.ping();
      }
      guesses.cleanup();
      starts.cleanup();
    }, heartbeatMs);
    heartbeat.unref();

    // Nothing about these requests goes in the log.
    const quiet = { logLevel: "silent" } as const;
    for (const [path, page] of [
      ["/", tvPage(lastsMs)],
      ["/phone", phonePage(lastsMs)],
    ] as const)
      app.get(path, quiet, (_req, reply) =>
        reply
          .type("text/html; charset=utf-8")
          .header("cache-control", "no-store")
          .header("x-robots-tag", "noindex")
          .header("referrer-policy", "no-referrer")
          .send(page),
      );

    app.get("/ws", { ...quiet, websocket: true }, (socket, req) => {
      /** The games run in this process too, so nothing that goes wrong here may get out. */
      const safely = (work: () => unknown) => {
        const failed = () => socket.terminate();
        try {
          Promise.resolve(work()).catch(failed);
        } catch {
          failed();
        }
      };
      socket.on("error", () => socket.terminate());
      safely(() => {
        const address = addressOf(req);
        const mine = [...sockets.values()].filter((s) => s.address === address).length;
        if (sockets.size >= MAX_SOCKETS || mine >= MAX_SOCKETS_PER_ADDRESS) return refuse(socket, "later");
        const state = { address, answered: true };
        sockets.set(socket, state);
        let greeted = false;
        let test: Test | null = null;
        const hello = setTimeout(() => close(socket), HELLO_MS);
        const greet = async (m: Message) => {
          if (m.k !== "hello") return close(socket);
          test = m.role === "tv" ? await startTest(socket, address, m.origin) : join(socket, address, m.code);
          // It can be gone by the time that its code is ready.
          if (test?.tv === socket && !sockets.has(socket)) stop(test, "over");
        };
        socket.on("pong", () => (state.answered = true));
        socket.on("message", (data: Buffer, isBinary: boolean) =>
          safely(() => {
            const m = isBinary ? null : readMessage(data.toString("utf8"));
            if (!m || !sockets.has(socket)) return close(socket);
            if (test) return passOn(test, socket, m);
            if (greeted) return;
            greeted = true;
            clearTimeout(hello);
            return greet(m);
          }),
        );
        socket.on("close", () =>
          safely(() => {
            sockets.delete(socket);
            clearTimeout(hello);
            if (test?.tv === socket) return stop(test, "tv-gone");
            if (test?.phone !== socket) return;
            test.phone = null;
            if (tests.has(test.code)) send(test.tv, { k: "phone-gone" });
          }),
        );
      });
    });

    app.addHook("onClose", (_app, closed) => {
      clearInterval(heartbeat);
      for (const test of [...tests.values()]) stop(test, "over");
      closed();
    });
    done();
  };
}
