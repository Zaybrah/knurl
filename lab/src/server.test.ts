import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Seen } from "./format";
import { openLab } from "./lab";
import { sha256 } from "./lock";
import { inPicture, NOTHING, sees, tip } from "./made-up";
import type { Result } from "./result";
import { startServer } from "./server";
import { Store } from "./store";

let root: string;
let server: Server;
const PHOTOS = ["photo 1", "photo 2"];
const KNOWN = { new: { darts: 2, extra: 0, turns: 2 } };
const [ONE, TWO] = PHOTOS.map(sha256) as [string, string];
const [OLD, NEW] = ["model old", "model new"].map(sha256) as [string, string];

const write = (file: string, data: unknown) =>
  writeFileSync(join(root, file), typeof data === "string" ? data : JSON.stringify(data));

/** With a header that fetch doesn't let you choose. */
const ask = (path: string, { method = "GET", headers = {}, body = "" } = {}) =>
  new Promise<{ status: number; text: string; headers: Record<string, unknown> }>((resolve, reject) => {
    const { port, address } = server.address() as AddressInfo;
    const req = request({ host: address, port, path, method, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (d: string) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode!, text, headers: res.headers }));
    });
    req.on("error", reject).end(body);
  });
const get = async (path: string) => JSON.parse((await ask(path)).text) as unknown;
const put = (model: string, picture: string, seen: Seen | string, detector = "d1") =>
  ask(`/api/seen?model=${model}&picture=${picture}&detector=${detector}`, {
    method: "PUT",
    body: typeof seen === "string" ? seen : JSON.stringify(seen),
  });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "knurl-lab-"));
  for (const folder of ["lab", "may/photos", "kept-apart/photos"]) mkdirSync(join(root, folder), { recursive: true });
  const dart = { segment: "T20", ...inPicture({ x: 0, y: -102.4 }) };
  PHOTOS.forEach((p, i) => write(`may/photos/${i + 1}.jpeg`, p));
  write("may/labels.json", { photos: { 1: [dart], 2: [dart] } });
  write("may/private.txt", "not in a set");
  write("lab/locked.sha256", sha256("a locked photo"));
  write("lab/settings.json", {
    locked: { folders: ["kept-apart"], files: 1 },
    sets: [
      { type: "marked", name: "May", folder: join(root, "may"), note: "One board.", known: KNOWN },
      { type: "marked", name: "Apart", folder: join(root, "kept-apart") },
    ],
    models: ["old", "new"].map((name) => ({ name, file: join(root, `${name}.onnx`) })),
  });
  for (const name of ["old", "new"]) write(`${name}.onnx`, `model ${name}`);
  write("index.html", "the page");
  const lab = openLab(join(root, "lab"));
  const page = new Map([["/", { file: join(root, "index.html"), type: "text/html" }]]);
  server = await startServer(lab, new Store(lab.folder, { detector: "d1", rules: "r1" }), page, 0);
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

describe("who can ask", () => {
  it("is only this computer", async () => {
    expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
    const { port } = server.address() as AddressInfo;
    expect((await ask("/")).text).toBe("the page");
    expect((await ask("/", { headers: { host: `localhost:${port}` } })).status).toBe(200);
    for (const host of [`example.com:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`])
      expect((await ask("/", { headers: { host } })).status, host).toBe(403);
  });

  it("isn't another site in the same browser", async () => {
    const from = (site: string) => ({ headers: { "sec-fetch-site": site } });
    for (const site of ["cross-site", "same-site"]) {
      expect((await ask("/api/lab", from(site))).status, site).toBe(403);
      expect((await ask(`/picture/${ONE}`, from(site))).status, site).toBe(403);
    }
    expect((await ask("/api/lab", from("same-origin"))).status).toBe(200);
    // A link to the page is fine.
    expect((await ask("/", from("cross-site"))).status).toBe(200);
    const { headers } = await ask(`/picture/${ONE}`);
    expect(headers).toMatchObject({ "cross-origin-resource-policy": "same-origin", "cache-control": "no-store" });
    expect(headers).not.toHaveProperty("access-control-allow-origin");
  });
});

describe("what it gives out", () => {
  it("is the photos of the open sets and the models, by their SHA-256", async () => {
    expect(await ask(`/picture/${ONE}`)).toMatchObject({ text: "photo 1", headers: { "content-type": "image/jpeg" } });
    expect((await ask(`/model/${NEW}`)).text).toBe("model new");
  });

  it("is no other file, whatever the address", async () => {
    const paths = [
      ...["/may/photos/1.jpeg", "/picture/1.jpeg", "/picture/../may/private.txt", "/picture/..%2Fmay%2Fprivate.txt"],
      ...["/../lab/settings.json", "//lab/settings.json", "/index.html", "/picture/", "/picture", "/model/", "/model"],
      ...[
        `/picture/${NEW}`,
        `/model/${ONE}`,
        `/picture/${sha256("a locked photo")}`,
        `/picture/${sha256("not in a set")}`,
      ],
    ];
    for (const path of paths) expect((await ask(path)).status, path).toBe(404);
  });

  it("isn't a photo that changed since the start", async () => {
    write("may/photos/1.jpeg", "another photo");
    expect((await ask(`/picture/${ONE}`)).status).toBe(410);
    write("may/photos/1.jpeg", "a locked photo");
    expect((await ask(`/picture/${ONE}`)).text).not.toContain("a locked photo");
  });

  it("says which sets there are, and why one isn't open", async () => {
    expect(await get("/api/lab")).toEqual({
      folder: expect.stringContaining("lab") as string,
      sets: [
        { name: "May", boardIsKnown: false, turns: 2, truth: "Marked by eye", note: "One board.", known: KNOWN },
        { name: "Apart", refused: expect.stringContaining("locked") as string, isLocked: true },
      ],
      models: [
        { name: "old", sha256: OLD },
        { name: "new", sha256: NEW },
      ],
    });
    const { status, text } = await ask(`/api/pictures?set=Apart&model=${NEW}`);
    expect([status, text]).toEqual([404, expect.stringContaining("locked")]);
  });
});

describe("a model that looks", () => {
  const result = (model: string) => ask(`/api/result?set=May&model=${model}`);

  it("goes on where it stopped, and has no figures before it has seen all photos", async () => {
    const pictures = `/api/pictures?set=May&model=${NEW}`;
    expect(await get(pictures)).toEqual({ all: [ONE, TWO], left: [ONE, TWO] });
    expect(JSON.parse((await put(NEW, ONE, sees(tip("T20")))).text)).toEqual({ was: "new" });
    expect(await get(pictures)).toEqual({ all: [ONE, TWO], left: [TWO] });
    expect((await result(NEW)).status).toBe(409);
    await put(NEW, TWO, NOTHING);
    const { totals, versions } = JSON.parse((await result(NEW)).text) as Result;
    expect(totals.turns).toMatchObject({ right: 1, of: 2 });
    expect(totals.causes).toMatchObject({ "no-board": 1 });
    expect(versions).toEqual({ detector: "d1", rules: "r1" });
    expect(await get(`/api/progress?set=May&model=${NEW}`)).toEqual({ photos: 2, seen: 2, totals });
    expect(await get(`/api/progress?set=May&model=${OLD}`)).toEqual({ photos: 2, seen: 0, totals: null });
    // The other model has its own.
    expect((await result(OLD)).status).toBe(409);
  });

  it("is compared with another one that saw all photos too", async () => {
    const comparison = `/api/comparison?set=May&first=${NEW}&second=${OLD}`;
    for (const p of [ONE, TWO]) await put(NEW, p, sees(tip("T20")));
    expect((await ask(comparison)).status).toBe(409);
    for (const p of [ONE, TWO]) await put(OLD, p, sees());
    expect(await get(comparison)).toMatchObject({
      onlyFirst: ["1", "2"],
      title: "new got more turns right, but that can be chance",
    });
  });

  it("can't save what another version of the detector saw", async () => {
    for (const other of ["d2", ""]) {
      const { status, text } = await put(NEW, ONE, NOTHING, other);
      expect([status, text]).toEqual([409, "Close this page and start the Failure Explorer again."]);
    }
    // As a page from before this check would.
    const old = await ask(`/api/seen?model=${NEW}&picture=${ONE}`, { method: "PUT", body: JSON.stringify(NOTHING) });
    expect(old.status).toBe(409);
    expect(await get(`/api/pictures?set=May&model=${NEW}`)).toMatchObject({ left: [ONE, TWO] });
  });

  it("can only save a real look, of a photo and a model that are there", async () => {
    expect((await put(NEW, sha256("elsewhere"), NOTHING)).status).toBe(404);
    expect((await put("../../may", ONE, NOTHING)).status).toBe(404);
    expect((await put(NEW, ONE, "{")).status).toBe(400);
    expect((await put(NEW, ONE, "{}")).status).toBe(400);
    expect((await put(NEW, ONE, " ".repeat(200_000))).status).toBe(413);
    expect((await ask("/api/lab", { method: "POST" })).status).toBe(405);
    expect(await get(`/api/pictures?set=May&model=${NEW}`)).toMatchObject({ left: [ONE, TWO] });
  });
});

it("doesn't open with two of the same name, or without a model file", () => {
  const settings = (models: unknown) =>
    write("lab/settings.json", { locked: { folders: ["kept-apart"], files: 1 }, models });
  const model = { name: "new", file: join(root, "new.onnx") };
  settings([model, { ...model, file: join(root, "old.onnx") }]);
  expect(() => openLab(join(root, "lab"))).toThrow("two of the name new");
  settings([{ ...model, file: join(root, "gone.onnx") }]);
  expect(() => openLab(join(root, "lab"))).toThrow("isn't there");
});

it("doesn't give out a locked photo that the settings call a model", () => {
  const settings = (file: string) =>
    write("lab/settings.json", {
      locked: { folders: ["kept-apart"], files: 1 },
      models: [{ name: "new", file: join(root, file) }],
    });
  write("kept-apart/photos/1.jpeg", "a photo");
  settings("kept-apart/photos/1.jpeg");
  expect(() => openLab(join(root, "lab"))).toThrow("locked");
  write("copy.onnx", "a locked photo");
  settings("copy.onnx");
  expect(() => openLab(join(root, "lab"))).toThrow("locked");
});
