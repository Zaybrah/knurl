import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const PRIVATE =
  /\.(jpe?g|png|webp|gif|hei[cf]|avif|bmp|tiff?|dng|mp4|mov|webm|mjpe?g|zip|7z|rar|tar|t?gz|jsonl|pkl|np[yz])$/i;

it("has no picture, recording or archive anywhere in the repository", () => {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0");
  expect(files).toContain("pnpm-workspace.yaml");
  expect(files.filter((f) => PRIVATE.test(f))).toEqual([]);
  expect(["a.JPG", "a/b.jpeg", "x.png", "evening.zip", "log.jsonl"].every((f) => PRIVATE.test(f))).toBe(true);
});
