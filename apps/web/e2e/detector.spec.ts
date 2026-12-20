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
    await expect(tv.getByTestId("device-camera")).toHaveText("Test rig");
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
