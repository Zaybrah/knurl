import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import { Store } from "./store";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const TRIAL = "knurl-darts-0.0.70.onnx";

async function server({ folder = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "knurl-trial-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const [publicDir, trialModels] = [join(dir, "public"), join(dir, "data", "models")];
  mkdirSync(join(publicDir, "models"), { recursive: true });
  writeFileSync(join(publicDir, "index.html"), "<html></html>");
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "knurl.db"), "all games");
  if (folder) mkdirSync(trialModels);
  const store = new Store(":memory:");
  const app = await buildApp({ store, publicDir, trialModels });
  cleanup.push(async () => {
    await app.close();
    store.close();
  });
  const get = async (name: string, method: "GET" | "HEAD" = "GET") => {
    const res = await app.inject({ method, url: `/models/${name}` });
    return {
      status: res.statusCode,
      body: res.body,
      cache: res.headers["cache-control"],
      type: res.headers["content-type"],
    };
  };
  return { publicDir, trialModels, get };
}

it("serves a trial from the folder beside the database, from when it's there until it's taken away", async () => {
  const { trialModels, get } = await server();
  for (const method of ["GET", "HEAD"] as const) {
    const missing = await get(TRIAL, method);
    expect([missing.status, missing.cache]).toEqual([404, "no-store"]);
    expect(missing.type).not.toContain("text/html");
  }
  writeFileSync(join(trialModels, TRIAL), "the trial");
  expect(await get(TRIAL)).toMatchObject({ status: 200, body: "the trial", type: "application/octet-stream" });
  expect((await get(TRIAL)).cache).toContain("immutable");
  expect((await get(TRIAL, "HEAD")).status).toBe(200);
  rmSync(join(trialModels, TRIAL));
  expect((await get(TRIAL)).status).toBe(404);
});

it("serves nothing else from there", async () => {
  const { publicDir, trialModels, get } = await server();
  // With the name of a normal one: that only ever comes with the app.
  const NORMAL = "knurl-darts-0.4.0.onnx";
  const others = [
    NORMAL,
    "knurl-check-20-0.1.0.onnx",
    "knurl-darts-0.0.5.txt",
    "secret.onnx",
    "xknurl-darts-0.0.1.onnx",
  ];
  for (const name of others) writeFileSync(join(trialModels, name), "not from here");
  mkdirSync(join(trialModels, "knurl-darts-0.0.7.onnx"));
  for (const name of [
    ...others,
    ...["", "knurl-darts-0.0.7.onnx", "knurl-darts-0.0.1234.onnx"],
    ...[
      "..%2Fknurl.db",
      "%2e%2e%2Fknurl.db",
      "..%2Fmodels%2Fsecret.onnx",
      "knurl-darts-0.0.70.onnx%2F..%2F..%2Fknurl.db",
    ],
  ]) {
    const { status, body } = await get(name);
    expect([status, body.includes("not from here"), body.includes("all games")], name).toEqual([404, false, false]);
  }
  writeFileSync(join(publicDir, "models", NORMAL), "the normal one");
  expect((await get(NORMAL)).body).toBe("the normal one");
});

it("changes nothing without that folder, and has none for a database in memory", async () => {
  const { get } = await server({ folder: false });
  expect((await get(TRIAL)).status).toBe(404);
  const { trialModels } = loadConfig({ DATABASE_PATH: "/data/knurl.db" });
  expect(trialModels?.replaceAll("\\", "/")).toMatch(/\/data\/models$/);
  expect(loadConfig({ DATABASE_PATH: ":memory:" }).trialModels).toBeUndefined();
});
