import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sees, source, thrown, tip, turn } from "./made-up";
import { resultOf, textOf } from "./result";

const PRIVATE_NAME = new RegExp(
  "\\.(jpe?g|png|webp|gif|hei[cf]|avif|bmp|tiff?|dng|mp4|mov|webm|mjpe?g|zip|7z|rar|tar|t?gz|jsonl|pkl|np[yz]|sha256)$" +
    "|(^|/)(labels|settings)\\.json$",
  "i",
);

/** Nobody saves data under such a name, and reading all of it takes long. */
const CODE = /\.(tsx?|m?js|py|css|md|woff2)$/;

/** What the Lab reads or saves, also under another name. */
function isPrivate(text: string): boolean {
  if (/^[0-9a-f]{64}\r?$/im.test(text)) return true;
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return false;
  }
  const one: unknown = Array.isArray(data) ? data[0] : data;
  if (typeof one !== "object" || one === null) return false;
  // Labels of marked photos and of DeepDarts, a look, a result, and the settings.
  return [["photos"], ["file", "darts"], ["boardFound", "tips"], ["source", "turns"], ["locked"]].some((keys) =>
    keys.every((k) => k in one),
  );
}

it("has no picture, recording, mark or result anywhere in the repository", () => {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  expect(files).toContain("pnpm-workspace.yaml");
  const inside = (f: string) =>
    !CODE.test(f) && existsSync(join(root, f)) && isPrivate(readFileSync(join(root, f), "utf8"));
  expect(files.filter((f) => PRIVATE_NAME.test(f) || inside(f))).toEqual([]);
});

it("knows them by their name, and by what is in them", () => {
  for (const name of [
    "a.JPG",
    "a/b.jpeg",
    "x.png",
    "evening.zip",
    "log.jsonl",
    "locked.sha256",
    "may/labels.json",
    "settings.json",
  ])
    expect(PRIVATE_NAME.test(name), name).toBe(true);
  const seen = sees(tip("T20"));
  const photos = source(turn("1", thrown("T20")));
  const texts = [
    textOf(resultOf(photos, "a", new Map([["hash of 1", seen]]), { detector: "", rules: "" })),
    JSON.stringify(seen),
    JSON.stringify({ about: "", photos: {} }),
    JSON.stringify([{ file: "a.jpg", darts: [] }]),
    `\uFEFF${JSON.stringify({ locked: {} })}`,
    `one\r\n${"0a".repeat(32)}\r\n`,
  ];
  for (const text of texts) expect(isPrivate(text), text.slice(0, 40)).toBe(true);
  for (const text of ["{}", "[]", "1", "text", `sha256 ${"0a".repeat(32)}`]) expect(isPrivate(text), text).toBe(false);
});
