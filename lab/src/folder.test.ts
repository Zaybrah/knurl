import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PictureFolder } from "./folder";
import { type Lock, sha256 } from "./lock";

let root: string;
const at = (...parts: string[]) => join(root, ...parts);
const make = (folder: string) => {
  mkdirSync(at(folder), { recursive: true });
  writeFileSync(at(folder, "1.jpeg"), "a photo");
};
const LOCK: Lock = { folders: ["kept-apart"], files: new Set([sha256("a locked photo")]) };
const open = (path: string) => new PictureFolder(path, LOCK);
const REFUSED = "These photos are locked";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "knurl-lab-"));
  make("photos");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("reads a file in the folder, and nothing outside it", () => {
  writeFileSync(at("other.json"), "1");
  const folder = open(at("photos"));
  expect(folder.read("1.jpeg").toString()).toBe("a photo");
  expect(() => folder.read("../other.json")).toThrow("isn't in");
  expect(() => folder.read(at("other.json"))).toThrow("isn't in");
});

it("refuses a folder in a repository, also in a worktree", () => {
  make("repository/deep/photos");
  mkdirSync(at("repository/.git"));
  expect(() => open(at("repository/deep/photos"))).toThrow("Git repository");
  make("worktree/photos");
  writeFileSync(at("worktree/.git"), "gitdir: elsewhere");
  expect(() => open(at("worktree/photos"))).toThrow("Git repository");
});

it("refuses the locked photos by hand, in any spelling and any folder inside it", () => {
  make("kept-apart/photos");
  make("KEPT-APART-2");
  for (const path of ["kept-apart", "kept-apart/photos", "photos/../kept-apart", "kept-apart/."])
    expect(() => open(at(path)), path).toThrow(REFUSED);
  // It says so before it looks whether the folder is there.
  expect(() => open(at("elsewhere/Kept-Apart"))).toThrow(REFUSED);
  expect(open(at("KEPT-APART-2")).read("1.jpeg").toString()).toBe("a photo");
});

it("refuses them from the folder above, and through a link", () => {
  make("kept-apart");
  expect(() => open(root).read("kept-apart/1.jpeg")).toThrow(REFUSED);
  symlinkSync(at("kept-apart"), at("link"), "junction");
  expect(() => open(at("link"))).toThrow(REFUSED);
  expect(() => open(root).read("link/1.jpeg")).toThrow(REFUSED);
});

it("refuses a copy under another name", () => {
  writeFileSync(at("photos", "holiday.jpeg"), "a locked photo");
  expect(() => open(at("photos")).read("holiday.jpeg")).toThrow(REFUSED);
});
