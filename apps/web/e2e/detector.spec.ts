import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const cli = fileURLToPath(new URL("../../../examples/detector/cli.mjs", import.meta.url));

test("the reference detector joins a room as a camera and scores darts typed into it", async ({ browser, baseURL }) => {
  const tvCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvCtx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await phoneCtx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toHaveText("301");
  await expect(tv.getByTestId("device-camera")).toHaveText("No camera");

  const out: string[] = [];
  const child = spawn(process.execPath, [cli, baseURL!, code, "Test rig"], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.on("data", (d: Buffer) => out.push(d.toString()));
  child.stderr.on("data", (d: Buffer) => out.push(d.toString()));
  const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
  try {
    // The TV names the detector by the name it gave in its hello.
    await expect(tv.getByTestId("device-camera")).toHaveText("Camera: Test rig");
    child.stdin.write("t20\nT20\nT20\ntakeout\n25\n");
    await expect(tv.getByTestId("current-player")).toHaveText("Bob");
    await expect(tv.getByTestId("score-0")).toHaveText("121");
    await expect(tv.getByTestId("score-1")).toHaveText("276");
    // The phone undoes the detector's last dart: a normal state change for the detector too.
    await remote.getByRole("button", { name: "Undo" }).click();
    await expect(tv.getByTestId("score-1")).toHaveText("301");
    // A takeout, then a dart; the CLI leaves once both were applied.
    child.stdin.end("takeout\nMISS\n");
    await expect(tv.getByTestId("current-player")).toHaveText("Ann");
    expect(await exited, out.join("")).toBe(0);
    expect(out.join("")).toContain(`Joined room ${code} as camera`);
    await expect(tv.getByTestId("device-camera")).toHaveText("No camera");
  } finally {
    child.kill();
    await Promise.all([tvCtx.close(), phoneCtx.close()]);
  }
});

test("the reference detector holds darts piped in before it has joined, and fails when nothing was scored", async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const run = (input: string) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const out: string[] = [];
      const child = spawn(process.execPath, [cli, baseURL!, code], { stdio: ["pipe", "pipe", "pipe"] });
      child.stdout.on("data", (d: Buffer) => out.push(d.toString()));
      child.stderr.on("data", (d: Buffer) => out.push(d.toString()));
      child.on("exit", (c) => resolve({ code: c, out: out.join("") }));
      // All of it at once, before the client has even connected: as in `printf … | node cli.mjs`.
      child.stdin.end(input);
    });
  // No game yet: the dart can't be scored, and the exit code says so.
  const none = await run("T20\n");
  expect(none.code, none.out).toBe(1);
  expect(none.out).toContain("No game in the room: T20 not scored");
  expect(none.out).toContain("1 not scored");

  // With a game started, the same pipe scores everything.
  const remote = await ctx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toHaveText("301");
  const piped = await run("T20\nT20\nT20\ntakeout\n");
  expect(piped.code, piped.out).toBe(0);
  await expect(tv.getByTestId("score-0")).toHaveText("121");
  await expect(tv.getByTestId("current-player")).toHaveText("Player 2");

  // A room that doesn't exist: the client gives up, with exit code 1.
  const lost = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [cli, baseURL!, "NOROOM1"], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("exit", resolve);
    child.stdin.end("T20\n");
  });
  expect(lost).toBe(1);
  await ctx.close();
});

test("the TV shows a camera's name after the role, cut short when long", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  // The device labels show during a game; the phone that starts it leaves again.
  const phone = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await phone.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toHaveText("501");
  await phone.close();
  await expect(tv.getByTestId("device-camera")).toHaveText("No camera");
  await expect(tv.getByTestId("device-remote")).toHaveText("No remote");
  const barHeight = () => tv.locator(".tv-bar").evaluate((el) => el.getBoundingClientRect().height);
  const plain = await barHeight();
  // A camera can't pass for a remote by its name, and 40 characters don't crowd the bar.
  for (const name of ["Remote", "A camera with a forty character long name"]) {
    const child = spawn(process.execPath, [cli, baseURL!, code, name.slice(0, 40)], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    try {
      const camera = tv.getByTestId("device-camera");
      await expect(camera).toHaveText(`Camera: ${name.slice(0, 40)}`);
      await expect(tv.getByTestId("device-remote")).toHaveText("No remote");
      const box = await camera.evaluate((el) => [el.scrollWidth > el.clientWidth, el.getBoundingClientRect().width]);
      if (name.length > 20) expect(box[0], "long name is cut short").toBe(true);
      expect(await tv.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
      // The bar keeps its one line: the game label doesn't wrap, the caller button isn't pushed off.
      expect(await barHeight()).toBe(plain);
      const caller = (await tv.getByRole("button", { name: /Caller/ }).boundingBox())!;
      expect(caller.x + caller.width).toBeLessThanOrEqual(1280);
    } finally {
      child.kill();
    }
    await expect(tv.getByTestId("device-camera")).toHaveText("No camera");
  }
  await ctx.close();
});
