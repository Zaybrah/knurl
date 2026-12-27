import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { NOTHING, sees, source, thrown, tip, turn } from "./made-up";
import { resultOf } from "./result";
import { SeenSchema, Store } from "./store";

let root: string;
let store: Store;
const V = { detector: "d1", rules: "r1" };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "knurl-lab-"));
  store = new Store(root, V);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const saw = sees(tip("T20"), tip("S5", 0.2));

it("keeps what each model saw in each picture", () => {
  expect(store.add("a", "1", saw)).toBe("new");
  expect(store.add("b", "1", NOTHING)).toBe("new");
  expect(store.seen("a", ["1", "2"])).toEqual(new Map([["1", saw]]));
  expect(new Store(root, { ...V, rules: "r2" }).seen("b", ["1"])).toEqual(new Map([["1", NOTHING]]));
});

it("lets a model look again after a change in the detector", () => {
  store.add("a", "1", saw);
  const later = new Store(root, { ...V, detector: "d2" });
  expect(later.seen("a", ["1"]).size).toBe(0);
  expect(later.add("a", "1", NOTHING)).toBe("new");
  expect(store.seen("a", ["1"]).get("1")).toEqual(saw);
});

it("never replaces the first look, and says whether a later one is the same", () => {
  store.add("a", "1", saw);
  expect(store.add("a", "1", structuredClone(saw))).toBe("same");
  expect(store.add("a", "1", sees(tip("T20", 0.9000001), tip("S5", 0.2)))).toBe("different");
  expect(store.seen("a", ["1"]).get("1")).toEqual(saw);
});

it("doesn't take what can't be a look", () => {
  expect(SeenSchema.safeParse(saw).success).toBe(true);
  for (const wrong of [
    { ...saw, backend: "elsewhere" },
    { ...saw, calibration: saw.calibration.slice(1) },
    { ...saw, tips: [{ ...tip("T20"), segment: "T21" }] },
    { ...saw, tips: [{ ...tip("T20"), x: null }] },
  ])
    expect(SeenSchema.safeParse(wrong).success).toBe(false);
});

it("keeps a result once, and another one about the same photos beside it", () => {
  const photos = source(turn("1", thrown("T20")));
  const right = resultOf(photos, "a", new Map([["hash of 1", saw]]), V);
  const file = store.keep(right);
  expect(store.keep(structuredClone(right))).toBe(file);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(right);
  const other = store.keep(resultOf(photos, "a", new Map([["hash of 1", NOTHING]]), V));
  expect(readdirSync(join(root, "results")).sort()).toEqual([basename(file), basename(other)].sort());
  // A name from the settings can't lead out of the folder.
  const named = store.keep({ ...right, source: { ...right.source, name: "../../May: évening" } });
  expect(basename(named)).toMatch(/^-may-vening-/);
});
