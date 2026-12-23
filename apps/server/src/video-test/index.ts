/**
 * A test, not a part of Knurl: can a phone show its camera on this TV, straight over the home network? Off unless
 * VIDEO_TEST=true. The TV opens /api/tv and shows a code; the phone opens the QR code. To remove it: this folder,
 * `videoTest` in app.ts, config.ts and main.ts, the `qrcode` dependency, and apps/web/e2e/video-test.spec.ts.
 */
import type { WebSocket } from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import QRCode from "qrcode";
import { phonePage, tvPage } from "./pages";

export interface VideoTestOptions {
  /** A test ends by itself after this long. */
  lastsMs?: number;
  /** Messages one device may send in a test. It needs about ten, and one every 25 seconds to stay connected. */
  maxMessages?: number;
}

/** How many tests there can be at once. */
const MAX_TESTS = 20;
const MAX_WAITING = 40;
const HELLO_MS = 10_000;
/** Without letters and digits that look alike. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Passed on to the other device as they are. Nothing in them is looked at, kept or logged. */
const PASSED_ON = ["offer", "answer", "state", "details", "bye"];

interface Test {
  tv: WebSocket;
  phone: WebSocket | null;
  end: ReturnType<typeof setTimeout>;
}
type Message = { k: string } & Record<string, unknown>;

export function videoTest({ lastsMs = 30 * 60_000, maxMessages = 300 }: VideoTestOptions = {}) {
  return (app: FastifyInstance, _opts: unknown, done: () => void) => {
    const tests = new Map<string, Test>();
    let open = 0;
    const send = (to: WebSocket | null, m: Message) => {
      if (to && to.readyState === to.OPEN) to.send(JSON.stringify(m));
    };
    const stop = (code: string, m: Message) => {
      const test = tests.get(code);
      if (!test) return;
      tests.delete(code);
      clearTimeout(test.end);
      for (const socket of [test.tv, test.phone]) {
        send(socket, m);
        socket?.close();
      }
    };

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

    app.get("/ws", { ...quiet, websocket: true }, (socket) => {
      if (open >= MAX_WAITING) return socket.close(1013, "try again later");
      open++;
      let code = "";
      let isTv = false;
      let messages = 0;
      const hello = setTimeout(() => socket.close(1008, "hello expected"), HELLO_MS);

      const greet = async (m: Message) => {
        if (m.role === "tv") {
          const origin = String(m.origin);
          if (!/^https?:\/\/[\w.:-]{1,100}$/.test(origin)) return socket.close(1008, "bad origin");
          if (tests.size >= MAX_TESTS) return send(socket, { k: "refused", why: "busy" });
          do code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
          while (tests.has(code));
          isTv = true;
          const end = setTimeout(() => stop(code, { k: "over" }), lastsMs);
          end.unref();
          tests.set(code, { tv: socket, phone: null, end });
          // Behind the #, so the code isn't in any log on the way.
          const qr = await QRCode.toString(`${origin}/api/tv/phone#${code}`, { type: "svg", margin: 1 });
          return send(socket, { k: "code", code, qr });
        }
        const asked = String(m.code).toUpperCase();
        const test = tests.get(asked);
        if (!test) return send(socket, { k: "refused", why: "no-code" });
        if (test.phone) return send(socket, { k: "refused", why: "taken" });
        code = asked;
        test.phone = socket;
        send(socket, { k: "joined" });
        send(test.tv, { k: "phone-here" });
      };

      socket.on("message", (data: Buffer, isBinary: boolean) => {
        if (isBinary || ++messages > maxMessages) return socket.close(1008, "too many messages");
        let m: Message;
        try {
          m = JSON.parse(data.toString("utf8")) as Message;
        } catch {
          return socket.close(1008, "bad message");
        }
        const test = tests.get(code);
        if (m.k === "hello" && code === "") {
          clearTimeout(hello);
          void greet(m).catch(() => socket.close(1011, "error"));
        } else if (test && PASSED_ON.includes(m.k)) send(isTv ? test.phone : test.tv, m);
      });
      socket.on("close", () => {
        open--;
        clearTimeout(hello);
        const test = tests.get(code);
        if (!test) return;
        if (isTv) stop(code, { k: "tv-gone" });
        else {
          test.phone = null;
          send(test.tv, { k: "phone-gone" });
        }
      });
    });

    app.addHook("onClose", (_app, closed) => {
      for (const code of [...tests.keys()]) stop(code, { k: "over" });
      closed();
    });
    done();
  };
}
