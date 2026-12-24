/** The TV's lobby with more devices than there is room for below each other. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { apiRoom } from "./helpers";

const SIZES = [
  [1920, 1080],
  [1280, 720],
  [1024, 576],
] as const;

interface Device {
  role: "remote" | "camera" | "scoreboard";
  name?: string;
  status?: "watching" | "no-board" | "starting" | "error";
  pictures?: true;
}

const REMOTE: Device = { role: "remote" };
const TAPPING: Device = { role: "camera" };
const camera = (more: Partial<Device> = {}): Device => ({ role: "camera", status: "watching", ...more });

/** A TV in a new room, with these devices. */
async function lobby(tv: Page, devices: Device[]) {
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  await expect(tv.getByRole("heading", { name: "Scan to join" })).toBeVisible();
  await tv.evaluate(
    async ([room, list]) => {
      for (const { role, name, status, pictures } of list) {
        const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
        await new Promise((r) => (ws.onopen = r));
        const joined = new Promise((r) => (ws.onmessage = r));
        ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role, ...(name && { name }) }));
        await joined;
        if (status) ws.send(JSON.stringify({ type: "camera.status", status, ...(pictures && { pictures }) }));
      }
    },
    [code, devices] as const,
  );
  const list = tv.getByRole("list", { name: "In this room" });
  return {
    entries: list.getByRole("listitem"),
    /** Each entry as "name: line". */
    texts: () =>
      list
        .getByRole("listitem")
        .evaluateAll((all) =>
          all.map(
            (e) =>
              [...e.querySelectorAll(".tv-device__about > *")].map((x) => x.textContent).join(": ") || e.textContent,
          ),
        ),
  };
}

/** Everything is on the screen without scrolling, on every size of TV, and nothing lies over anything else. */
async function fits(tv: Page, name: string) {
  for (const [width, height] of SIZES) {
    await tv.setViewportSize({ width, height });
    const parts = [
      tv.getByRole("button", { name: "or set one up here" }),
      tv.getByRole("link", { name: "Past games" }),
      ...(await tv.locator(".tv-device").all()),
    ];
    const boxes = [];
    for (const part of parts) {
      const b = (await part.boundingBox())!;
      expect(b.y + b.height, `${name} at ${width}×${height}`).toBeLessThanOrEqual(height);
      expect(b.x + b.width, `${name} at ${width}×${height}`).toBeLessThanOrEqual(width);
      boxes.push(b);
    }
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          a.x + a.width <= b.x + 0.5 ||
            b.x + b.width <= a.x + 0.5 ||
            a.y + a.height <= b.y + 0.5 ||
            b.y + b.height <= a.y + 0.5,
          `${name} at ${width}×${height}: ${JSON.stringify([a, b])}`,
        ).toBe(true);
    const lobby = await tv
      .locator(".tv-lobby")
      .evaluate((e) => [e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth]);
    expect(lobby, `${name} at ${width}×${height}`).toEqual([0, 0]);
    if (process.env.SHOTS && width !== 1024)
      await tv.screenshot({ path: `${process.env.SHOTS}/lobby-${name}-${width}.png` });
  }
  const { violations } = await new AxeBuilder({ page: tv })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
}
/** None of the lines is cut short. */
const whole = (tv: Page) =>
  tv.locator(".tv-device .tv-label").evaluateAll((all) => all.every((e) => e.scrollWidth <= e.clientWidth));

test("starting a game stays on the screen with four devices", async ({ page: tv }) => {
  const { texts, entries } = await lobby(tv, [REMOTE, camera(), TAPPING]);
  await expect(entries).toHaveCount(4);
  await expect
    .poll(texts)
    .toEqual([
      "This screen: Shows the score",
      "Camera: Counts darts once a game starts",
      "Camera: Doesn't count darts by itself",
      "Remote: Enters the darts",
    ]);
  await fits(tv, "four");
  expect(await whole(tv)).toBe(true);
  await tv.getByRole("button", { name: "or set one up here" }).click();
  await expect(tv.getByRole("button", { name: "Start game" })).toBeVisible();
});

test("six kinds of devices take two columns, and one that saves pictures the whole width", async ({ page: tv }) => {
  const { texts, entries } = await lobby(tv, [
    ...[REMOTE, REMOTE, camera(), camera({ pictures: true }), camera({ status: "error" })],
    ...[TAPPING, TAPPING, { role: "scoreboard" } as const],
  ]);
  await expect(entries).toHaveCount(7);
  await expect
    .poll(texts)
    .toEqual([
      "This screen: Shows the score",
      "Camera: Counts darts once a game starts",
      "Camera: Not working. Check the phone.",
      "2 cameras: Don't count darts by themselves",
      "Camera: Saves pictures of the board. You can get in them.",
      "2 remotes: Enter the darts",
      "Scoreboard: Shows the score",
    ]);
  await fits(tv, "six");
  for (const [width, height] of SIZES) {
    await tv.setViewportSize({ width, height });
    expect(await whole(tv), `${width}`).toBe(true);
  }
  const boxes = await entries.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
  expect(boxes[1]!.y).toBe(boxes[0]!.y);
  expect(boxes[4]!.width).toBeGreaterThan(1.9 * boxes[0]!.width);
});

test("more devices with names than fit: the last place says how many", async ({ page: tv }) => {
  const name = "Camera to the left of the dartboard";
  const rigs = Array.from({ length: 9 }, (_, i) => ({ role: "camera", name: `${i} ${name}` }) as const);
  const { texts, entries } = await lobby(tv, [REMOTE, camera({ pictures: true }), ...rigs]);
  await expect(entries).toHaveCount(8);
  await expect.poll(async () => (await texts()).at(-1)).toBe("and 5 more");
  await fits(tv, "full");
});
