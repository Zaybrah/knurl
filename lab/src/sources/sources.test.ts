import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Lock, sha256 } from "../lock";
import { deepDarts } from "./deepdarts";
import { markedPhotos } from "./marked-photos";

let root: string;
const LOCK: Lock = { folders: ["kept-apart"], files: new Set([sha256("a locked photo")]) };
const write = (file: string, data: unknown) =>
  writeFileSync(join(root, file), typeof data === "string" ? data : JSON.stringify(data));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "knurl-lab-"));
  mkdirSync(join(root, "photos"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("photos that a person marked", () => {
  const dart = { segment: "S8", x: 317, y: 520 };
  const photos = {
    // A key such as "10" comes before "02" in an object, wherever it was in the file.
    "02": [{ ...dart, sure: false, or: ["S11", "SB"], why: "tip hidden behind the third dart" }],
    "10": [dart, { ...dart, why: "on the wire" }],
  };
  const read = () => markedPhotos(root, "marked", LOCK);

  beforeEach(() => {
    for (const id of ["02", "10"]) write(`photos/${id}.jpeg`, `photo ${id}`);
    write("labels.json", { about: "", photos, apart: { "08": "only part of the board" } });
  });

  it("are turns with one picture", () => {
    const { turns, boardIsKnown } = read();
    expect(boardIsKnown).toBe(false);
    expect(turns.map((t) => t.id)).toEqual(["02", "10"]);
    expect(turns[0]).toEqual({
      id: "02",
      pictures: [{ file: "photos/02.jpeg", sha256: sha256("photo 02"), board: null, shows: 1 }],
      thrown: [{ segment: "S8", or: ["S11", "SB"], place: { px: { x: 317, y: 520 } }, hidden: true }],
    });
    expect(turns[1]!.thrown.map((t) => [t.or, t.hidden])).toEqual([
      [[], false],
      [[], false],
    ]);
  });

  it("have a hidden tip only when the note says that of the tip", () => {
    const hidden = (why: string) => {
      write("labels.json", { photos: { "02": [{ ...dart, why }] } });
      return read().turns[0]!.thrown[0]!.hidden;
    };
    for (const why of [
      "tip hidden",
      "seen along the dart, tip hidden",
      "Tip is hidden",
      "hidden behind another dart, near two wires",
    ])
      expect(hidden(why), why).toBe(true);
    for (const why of [
      "flight hidden, tip clear",
      "tip not hidden",
      "barrel hidden behind a flight",
      "on the wire",
      "",
    ])
      expect(hidden(why), why).toBe(false);
  });

  it("have another fingerprint when a photo or a mark changes, and not for a new order", () => {
    const { fingerprint } = read();
    write("labels.json", { photos: { "10": photos["10"], "02": photos["02"] } });
    expect(read().fingerprint).toBe(fingerprint);
    write("photos/02.jpeg", "another photo");
    const changed = read().fingerprint;
    expect(changed).not.toBe(fingerprint);
    write("labels.json", { photos: { ...photos, "02": [{ ...dart, x: 318 }] } });
    expect(read().fingerprint).not.toBe(changed);
  });

  it("don't open when one of them is locked", () => {
    write("photos/10.jpeg", "a locked photo");
    expect(read).toThrow("locked");
  });

  it("don't open with a segment that doesn't exist", () => {
    write("labels.json", { photos: { "02": [{ ...dart, segment: "S21" }] } });
    expect(read).toThrow("not a segment");
  });
});

describe("the DeepDarts photos", () => {
  const board = [
    [350, 160],
    [450, 640],
    [160, 450],
    [640, 350],
  ];
  const photo = {
    file: "b.JPG",
    set: "d1",
    darts: ["T20", "S5"],
    points: [
      [400, 260],
      [350, 300],
    ],
    board,
  };

  beforeEach(() => {
    for (const file of ["a.JPG", "b.JPG", "c.JPG"]) write(file, file);
  });

  it("are two sources, on boards that the models know", () => {
    write("labels.json", [photo, { ...photo, file: "a.JPG" }, { ...photo, file: "c.JPG", set: "d2" }]);
    const d1 = deepDarts(root, "From the front", "d1", LOCK);
    expect(d1.name).toBe("From the front");
    expect(d1.boardIsKnown).toBe(true);
    expect(d1.turns.map((t) => t.id)).toEqual(["a.JPG", "b.JPG"]);
    expect(d1.turns[1]!.thrown[1]).toEqual({ segment: "S5", or: [], place: { px: { x: 350, y: 300 } }, hidden: false });
    expect(d1.turns[1]!.pictures[0]).toMatchObject({
      shows: 2,
      board: [{ x: 350, y: 160 }, {}, {}, { x: 640, y: 350 }],
    });
    expect(deepDarts(root, "", "d2", LOCK).turns.map((t) => t.id)).toEqual(["c.JPG"]);
  });

  it("need a point for each dart", () => {
    write("labels.json", [{ ...photo, points: [[400, 260]] }]);
    expect(() => deepDarts(root, "", "d1", LOCK)).toThrow("each dart needs a point");
  });

  it("don't open when one of them is locked", () => {
    write("labels.json", [photo]);
    write("b.JPG", "a locked photo");
    expect(() => deepDarts(root, "", "d1", LOCK)).toThrow("locked");
  });
});
