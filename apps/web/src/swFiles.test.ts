import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The part of the service worker that keeps ONNX Runtime's files (public/sw-files.js), without a browser. */
const CODE = readFileSync(new URL("../public/sw-files.js", import.meta.url), "utf8");
const at = (path: string) => `https://knurl.test${path}`;
const WASM = at("/ort/1.31.1/ort.wasm");
const SIZE = "the file".length;

let kept: Map<string, { bytes: ArrayBuffer; headers: Headers }>;
/** What the browser kept by itself. */
let own: Set<string>;
let browserKeeps: boolean;
/** As in Safari: asked for only what it kept, it downloads it. */
let asksServer: boolean;
let downloads: string[];
let hangs: { own?: boolean; open?: boolean; put?: boolean };
/** How often the service worker itself had all of a kept file in memory. */
let read: number;
let status: number;
/** One request of the page. Null when the service worker leaves it to the browser. */
let ask: (url: string, method?: string) => Promise<string> | null;

/** The service worker as it is after it was started again. */
function start(): void {
  let listener!: (event: object) => void;
  const never = () => new Promise<never>(() => undefined);
  const caches = {
    open: () =>
      hangs.open
        ? never()
        : Promise.resolve({
            match: (url: string) => {
              if (!kept.has(url)) return Promise.resolve(undefined);
              const file = new Response(kept.get(url)!.bytes, kept.get(url));
              const arrayBuffer = () => (read++, Response.prototype.arrayBuffer.call(file));
              return Promise.resolve(Object.assign(file, { arrayBuffer }));
            },
            put: async (url: string, file: Response) =>
              hangs.put
                ? never()
                : void kept.set(url, { headers: file.headers, bytes: await Response.prototype.arrayBuffer.call(file) }),
            delete: (url: string) => Promise.resolve(kept.delete(url)),
            keys: () => Promise.resolve([...kept.keys()].map((url) => ({ url }))),
          }),
  };
  const fetch = (url: string, options?: RequestInit) => {
    if (options?.cache === "only-if-cached") {
      if (hangs.own) return never();
      if (asksServer) {
        if (url.includes("/ort/")) downloads.push(url);
        return Promise.resolve(new Response("the file"));
      }
      return own.has(url)
        ? Promise.resolve(new Response("from the browser"))
        : Promise.reject(new TypeError("not cached"));
    }
    downloads.push(url);
    if (browserKeeps) own.add(url);
    return Promise.resolve(new Response("the file", { status, headers: { "content-type": "application/wasm" } }));
  };
  const self = {
    KNURL_ORT_SIZES: Object.fromEntries(["ort.wasm", "other.wasm", "a.mjs", "b.wasm"].map((f) => [f, SIZE])),
    location: { origin: "https://knurl.test" },
    addEventListener: (_: string, f: typeof listener) => (listener = f),
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
  new Function("self", "caches", "fetch", CODE)(self, caches, fetch);
  ask = (url, method = "GET") => {
    let answer: Promise<Response> | null = null;
    const after: Promise<unknown>[] = [];
    listener({
      request: { url, method },
      respondWith: (a: Promise<Response>) => (answer = a),
      waitUntil: (p: Promise<unknown>) => after.push(p),
    });
    if (!answer) return null;
    return (answer as Promise<Response>).then(async (file) => {
      const text = await file.text();
      await Promise.all(after);
      return text;
    });
  };
}
beforeEach(() => {
  kept = new Map();
  own = new Set();
  downloads = [];
  browserKeeps = false;
  asksServer = false;
  hangs = {};
  read = 0;
  status = 200;
  start();
});
afterEach(() => void vi.useRealTimers());

it("downloads a file once in a browser that keeps nothing itself, also when it is started again", async () => {
  expect(await ask(WASM)).toBe("the file");
  expect(await ask(WASM)).toBe("the file");
  start();
  expect(await ask(WASM)).toBe("the file");
  expect(downloads).toEqual([WASM]);
  // The browser compiles it while it reads, and needs this for it.
  expect(kept.get(WASM)!.headers.get("content-type")).toBe("application/wasm");
});

it("isn't misled by a browser that downloads it when it is asked for only what it kept", async () => {
  asksServer = true;
  for (let i = 0; i < 3; i++) {
    start();
    expect(await ask(WASM)).toBe("the file");
  }
  expect([downloads, kept.size]).toEqual([[WASM], 1]);
});

it("leaves it to a browser that keeps it itself, and has no second copy then", async () => {
  browserKeeps = true;
  expect([await ask(WASM), await ask(WASM), await ask(WASM)]).toEqual([
    "the file",
    "from the browser",
    "from the browser",
  ]);
  expect([downloads, kept.size]).toEqual([[WASM], 0]);
  // Until the browser deletes it.
  own.clear();
  browserKeeps = false;
  await ask(WASM);
  await ask(WASM);
  expect([downloads.length, kept.size]).toEqual([2, 1]);
});

it("makes no copy of a kept file in memory: a phone has none to spare then", async () => {
  await ask(WASM);
  for (let i = 0; i < 3; i++) expect(await ask(WASM)).toBe("the file");
  expect([read, downloads.length]).toEqual([0, 1]);
});

it.each(["the fi", "the file and more", ""])(
  "never uses a copy of another size, and downloads it again: %j",
  async (is) => {
    await ask(WASM);
    kept.get(WASM)!.bytes = new TextEncoder().encode(is).buffer;
    expect(await ask(WASM)).toBe("the file");
    expect(await ask(WASM)).toBe("the file");
    expect([read, downloads.length]).toEqual([0, 2]);
  },
);

it("doesn't use a copy whose size nobody knows", async () => {
  const other = at("/ort/1.31.1/new.wasm");
  expect([await ask(other), await ask(other), downloads.length]).toEqual(["the file", "the file", 2]);
});

it.each([
  ["what the browser kept", { own: true }, 10_000],
  ["its own storage", { put: true }, 120_000],
] as const)("isn't busy for ever while it waits for %s: a newer one could never take over", async (_, waits, ms) => {
  vi.useFakeTimers();
  hangs = waits;
  let isDone = false;
  void ask(WASM)!.then(() => (isDone = true));
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(isDone).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect([isDone, kept.size]).toEqual([true, "put" in waits ? 0 : 1]);
});

it("doesn't wait for the network when it has a copy", async () => {
  asksServer = true;
  await ask(WASM);
  // Wi-Fi without internet, just after the service worker started.
  start();
  hangs = { own: true };
  expect(await ask(WASM)).toBe("the file");
  expect(downloads).toHaveLength(1);
});

it("throws away the files of another version, and keeps the others", async () => {
  const files = ["a.mjs", "b.wasm"];
  for (const file of files) await ask(at(`/ort/1.31.1/${file}`));
  for (const file of files) await ask(at(`/ort/1.32.0/${file}`));
  expect([...kept.keys()]).toEqual(files.map((file) => at(`/ort/1.32.0/${file}`)));
});

it("keeps no answer that isn't the file", async () => {
  status = 502;
  await ask(WASM);
  expect(kept.size).toBe(0);
});

it("goes on without a storage that never answers", async () => {
  vi.useFakeTimers();
  hangs = { own: true, open: true };
  const file = ask(WASM);
  await vi.advanceTimersByTimeAsync(9999);
  expect(downloads).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(downloads).toEqual([WASM]);
  // Nor for one that only hangs when it opens ours.
  hangs = { open: true };
  const other = ask(at("/ort/1.31.1/other.wasm"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(downloads).toHaveLength(2);
  void [file, other];
});

it("leaves everything else alone", () => {
  for (const url of [at("/api/rooms"), at("/models/a.onnx"), at("/assets/index.js"), "https://other.test/ort/x.wasm"])
    expect(ask(url)).toBeNull();
  expect(ask(WASM, "HEAD")).toBeNull();
});
