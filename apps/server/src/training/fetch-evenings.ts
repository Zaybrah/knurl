/**
 * Fetches the evenings with training pictures and camera logs that are new or changed on a Knurl server, for whoever has
 * its private code. Nothing is deleted there. A copy here is only deleted when someone deleted it there on purpose, and
 * never because the server lost it: this may be the only one left. On its own, without a build:
 *
 *   node apps/server/src/training/fetch-evenings.ts --server https://… --code-file … --to …
 *
 * It prints one line per evening, and keeps those in summary.txt: how much there is of what, and nothing about who played.
 *
 * What visitors sent goes to a folder of its own until the owner has looked at it. After that it may be used for training
 * for as long as it's in visitors-allowed.txt, or for testing for as long as it's in visitors-test.txt: those are for
 * whoever trains or tests, see the README of a download.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { crc32 } from "node:zlib";

/** What is used of the list at /api/training. */
interface Listed {
  id: string;
  version: number;
  from: number;
  to: number;
  /** Pictures and parts of logs: how many there are, and how many were deleted on purpose. */
  files: number;
  removed: number;
  takenBack: TakenBack[];
  pictures: number;
  /** In the order in which the download calls them A, B and so on. */
  phones: number[];
  testOnly: boolean;
  /** Of these phones nothing is for training, whatever `testOnly` says. */
  testPhones: number[];
  going: boolean;
  /** Not from the owner's phones. Then `testOnly` is true until the owner has looked at it. */
  visitors?: boolean;
  /** Of visitors only: what the owner chose, after looking at it. */
  use?: "not-yet" | "training" | "testing";
}
/** How often all of a phone was deleted from an evening, or with 0 as the phone a single picture. */
interface TakenBack {
  phone: number;
  times: number;
}
interface Gone {
  id: string;
  copies: boolean;
  /** Nobody deleted it: the server lost it. */
  lost: boolean;
  takenBack: TakenBack[];
}
/** What an evening was like when it was fetched. `line`: for summary.txt. */
interface Fetched extends Pick<Listed, (typeof KEYS)[number] | "takenBack" | "phones" | "visitors"> {
  line: string;
  /**
   * Its lines say what an AI service may see. Absent for one from before that, which is fetched once more, and false when
   * that couldn't be done.
   */
  ai?: boolean;
  /** Single pictures were deleted on the server since, and nobody can say here which ones. */
  single?: true;
}

export interface Options {
  server: string;
  code: string;
  /** The folder for all evenings. Never one in a repository: people can be in the pictures. */
  to: string;
  /** Also an evening that can still get more. */
  going?: boolean;
  /** Also delete the copies of evenings that the owner deleted as a whole. By itself it only says so: perhaps he made room. */
  deleteCopies?: boolean;
  /**
   * Evenings to leave on the server, by their id or the name of their folder. Nothing of one is downloaded, so its phones don't
   * count as trained on. What is here of one already stays, without what was deleted, and where it may be by now.
   */
  skip?: string[];
  say?: (line: string) => void;
}

const KINDS = ["training", "test-only", "visitors"] as const;
/** One line for each picture of a visitor that may be used for that now, as `sha256sum` writes it. */
const ALLOWED = { training: "visitors-allowed.txt", "test-only": "visitors-test.txt" } as const;
/** With a line for each file, and the phone that it is from. */
const LISTS = ["pictures.jsonl", "logs.jsonl"] as const;
/** Only of a board session: one phone, so they go where that one goes. */
const SESSION_LISTS = ["session.jsonl", "marks.jsonl"] as const;
/** In both folders of an evening that is partly only for testing: which phone is where. */
const SPLIT_FILE = "split.jsonl";
const letter = (i: number): string =>
  (i < 26 ? "" : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
// The server isn't trusted to choose what is written or deleted here: it can be another one than someone thinks.
/** An evening, as the server names it. It becomes part of a path. */
const ID = /^[0-9a-f]{12}$/;
const SKIPPED = /^(?:\d{4}-\d\d-\d\d-)?([0-9a-f]{12})$/;
/** What a download has. */
const NAME = /^(training|test-only|visitors)\/(\d{4}-\d\d-\d\d-[0-9a-f]{12})\/([\w-]+\.(?:jpg|jsonl))$/;
/** What a run that was stopped can leave here. Nothing else: the folder can have files of someone else. */
const LEFT = /^(\.part-[0-9a-f]{12}|(README\.txt|fetched\.json|summary\.txt|visitors-(?:allowed|test)\.txt)\.part)$/;

export async function fetchEvenings(o: Options): Promise<void> {
  const { server, code, to, going = false, deleteCopies = false, skip = [], say = console.log } = o;
  const skipped = skip.map((name) => {
    const [, id] = SKIPPED.exec(name) ?? [];
    // Otherwise a mistake in it would fetch what somebody wanted to hold back.
    if (id === undefined)
      throw new Error(`"${name}" isn't an evening: --skip takes the name of its folder, or its last 12 signs`);
    return id;
  });
  const api = new URL("/api/training/", server);
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname);
  if (api.protocol !== "https:" && !isLocal) throw new Error("The server's address has to start with https://");
  // The server's own rule. Otherwise `fetch` refuses it, and says so with all of it in the message.
  if (!/^[\x21-\x7e]{20,200}$/.test(code))
    throw new Error("That isn't a private code: the file must have only the code in it, and nothing below or above it");
  const folder = resolve(to);
  for (let up = folder; ; up = dirname(up)) {
    if (existsSync(join(up, ".git"))) throw new Error(`${folder} is in a git repository: choose another folder`);
    if (up === dirname(up)) break;
  }
  const ask = async (path: string) => {
    // Not followed: the code is for this server only.
    const o = { headers: { authorization: `Code ${code}` }, redirect: "manual" } as const;
    const res = await fetch(new URL(path, api), o).catch((e: unknown) => {
      const { code: why } = ((e as Error).cause ?? {}) as { code?: unknown };
      throw new Error(`${api.host} doesn't answer${typeof why === "string" ? ` (${why})` : ""}`);
    });
    if (res.status >= 300 && res.status < 400)
      throw new Error(`${api.host} sends this on to another address: use that one`);
    if (res.status === 401) throw new Error("The server says that this isn't its code");
    if (res.status === 429) throw new Error("Too many wrong codes from here: try again in a minute");
    if (!res.ok) throw new Error(`The server answered ${res.status} to ${path || "the list"}`);
    return res;
  };

  const list = (await (await ask("")).json()) as {
    /** Absent from a server that doesn't say what an AI service may see. */
    ai?: string | null;
    evenings: Listed[];
    gone: Gone[];
    /** Of the owner. */
    phones: { id: number; testOnly: boolean; tests?: boolean }[];
    visitors?: { evenings: Listed[]; phones: { id: number; tests?: boolean }[] };
  };
  const { gone, phones } = list;
  const evenings = [...list.evenings, ...(list.visitors?.evenings ?? [])].sort((a, b) => b.from - a.from);
  if (![...evenings, ...gone].every(({ id }) => typeof id === "string" && ID.test(id)))
    throw new Error("The server's list isn't right");
  // Also after someone went back a version. Then everything would go to the folder for training.
  if (!evenings.every(({ testPhones }) => Array.isArray(testPhones)) || !Array.isArray(phones))
    throw new Error("The server's version is too old: it doesn't say what is only for testing. Nothing was fetched");
  /** Of these nothing is for training, also not what is only here any more. */
  const tests = phones.filter((p) => p.testOnly).map((p) => p.id);
  /** Whether what visitors sent with a phone is for testing, for all phones that the server knows. */
  const isForTests = new Map([...phones, ...(list.visitors?.phones ?? [])].map((p) => [p.id, p.tests === true]));
  await mkdir(folder, { recursive: true });
  for (const left of (await readdir(folder)).filter((name) => LEFT.test(name)))
    await rm(join(folder, left), { recursive: true });
  const statePath = join(folder, "fetched.json");
  const state = existsSync(statePath)
    ? (JSON.parse(await readFile(statePath, "utf8")) as Record<string, Fetched>)
    : ({} as Record<string, Fetched>);
  // Perhaps one of its signs is wrong, and then the evening that somebody wants to hold back would be fetched.
  for (const id of skipped)
    if (!state[id] && ![...evenings, ...gone].some((e) => e.id === id))
      throw new Error(`There is no evening ${id} on the server to skip, so nothing was fetched`);
  const save = () => writeWhole(statePath, `${JSON.stringify(state, null, 2)}\n`);
  let fetched = 0;
  // What went wrong at one evening is said at the end, and stops nothing at the others. Visitors decide what is in theirs.
  const failed: string[] = [];
  const each = async (about: string, work: () => Promise<void>) => {
    await work().catch((e: unknown) => {
      failed.push(`${about}: ${e instanceof Error ? e.message : String(e)}`);
    });
  };
  const follow = async (id: string) => {
    const had = state[id]!;
    const { line } = had;
    const deleted = gone.find((g) => g.id === id);
    if (!deleted) say(`${LOST}: ${line}`);
    else if (deleted.copies || (deleteCopies && !deleted.lost)) {
      await removeCopy(folder, id);
      delete state[id];
      await save();
      say(`Deleted on the server, and now here too: ${line}`);
    } else {
      const rest = await takeBack(folder, id, had, deleted.takenBack, say);
      let left = rest && (await toTestOnly(folder, id, rest, tests, say));
      // By now another evening of its phone can be for the other of the two.
      if (left?.visitors && folderOf(left) !== "visitors") {
        const forTests = folderOf(left) === "test-only";
        if (left.phones.some((p) => isForTests.has(p) && isForTests.get(p) !== forTests))
          left = await toVisitors(folder, id, left, say);
      }
      if (left) state[id] = left;
      else delete state[id];
      await save();
      if (left)
        say(
          deleted.lost
            ? `${LOST}: ${left.line}`
            : `The owner deleted this evening on the server. The copy is still here (--delete-copies): ${left.line}`,
        );
    }
  };
  // Before anything is fetched: that takes long, and can fail.
  for (const id of Object.keys(state).filter((id) => !evenings.some((e) => e.id === id)))
    await each(state[id]!.line, () => follow(id));
  // The owner has to look again, or chose something else. That holds for a copy too, also when no new one can be fetched
  // now. For all of them first: a copy that isn't for training any more shouldn't wait for what others still have to fetch.
  const setAside = async (e: Listed) => {
    const had = state[e.id];
    if (!had?.visitors || folderOf(had) === "visitors" || folderOf(had) === folderOf(e)) return;
    state[e.id] = await toVisitors(folder, e.id, had, say);
    await save();
  };
  for (const e of evenings) await each(when(e), () => setAside(e));
  const update = async (e: Listed) => {
    const had = state[e.id];
    if (!had && skipped.includes(e.id)) {
      say(`${when(e)} · skipped, and still on the server: ${e.id}`);
      return;
    }
    const saysAi = had?.ai !== undefined || list.ai === undefined;
    if (had && saysAi && KEYS.every((key) => String(had[key]) === String(e[key]))) return;
    /** What was deleted and what is only for testing now, in the copy that is here. */
    const without = async (had: Fetched) => {
      const rest = await takeBack(folder, e.id, had, e.takenBack, say);
      return rest && (await toTestOnly(folder, e.id, rest, e.testOnly ? rest.phones : tests, say));
    };
    if (had && skipped.includes(e.id)) {
      const left = await without(had);
      // As it was fetched, so that the next run that doesn't skip it sees what is new.
      if (left) state[e.id] = { ...left, files: had.files, removed: had.removed, version: had.version };
      else delete state[e.id];
      await save();
      say(
        `${when(e)} · changed on the server and skipped: ${e.id}${left ? `. This is from before that: ${left.line}` : ""}`,
      );
      // The first time `takeBack` said so itself.
      if (left?.single && had.single) say(singleStays(left));
      return;
    }
    // Fewer than there should be: the server lost something, and what is here is worth more.
    const keep = async (had: Fetched) => {
      const [files, removed] = [had.files - (e.removed - had.removed), e.removed];
      const left = await without(had);
      if (left) state[e.id] = { ...left, files, removed, ai: left.ai ?? false };
      else delete state[e.id];
      await save();
      if (!left) return;
      say(`The server has lost something of this evening, so the copy here stays: ${left.line}`);
      if (left.phones.some((p) => isTest(left, p) && !e.testOnly && !tests.includes(p)))
        say("Some of it may be used for training now, but not here: it stays in the folder for testing");
    };
    if (had && e.files < had.files - (e.removed - had.removed)) {
      await keep(had);
      return;
    }
    // What someone deleted goes at once.
    if (e.going && !going && !(had && e.removed > had.removed)) {
      say(`${when(e)} · can still get more, so not fetched yet`);
      return;
    }
    const res = await ask(`evenings/${e.id}/file`);
    // It can have changed since the list.
    const version = Number(res.headers.get("knurl-version"));
    const files = unzip(Buffer.from(await res.arrayBuffer()));
    checkNames(files, e.id);
    if (had && !hasAll(e, files)) {
      await keep(had);
      return;
    }
    await put(folder, e.id, files);
    const line = lineOf(when(e), files);
    const { testOnly, testPhones, files: count, removed, takenBack, phones, visitors, use } = e;
    state[e.id] = { version, testOnly, testPhones, files: count, removed, takenBack, phones, line };
    if (list.ai !== undefined) state[e.id]!.ai = true;
    if (visitors) Object.assign(state[e.id]!, { visitors: true, use });
    // After each one: the next can fail.
    await save();
    say(line);
    fetched++;
  };
  for (const e of [...evenings].reverse()) await each(when(e), () => update(e));
  // Also without any: when it isn't there, nobody knows what is allowed.
  for (const kind of ["training", "test-only"] as const)
    await writeWhole(join(folder, ALLOWED[kind]), await allowed(folder, state, kind));
  await writeWhole(
    join(folder, "summary.txt"),
    `${Object.values(state)
      .map((f) => (f.ai ? f.line : `${f.line} · ${FOR_AI.no}: from before that was kept`))
      .sort()
      .join("\n")}\n`,
  );
  if (fetched > 0 || failed.length === 0)
    say(fetched === 0 ? "Nothing new." : `${fetched} new or changed, in ${folder}`);
  if (failed.length > 0) throw new Error(`${many(failed.length, "evening")} went wrong:\n${failed.join("\n")}`);
}

const singleStays = ({ line }: Fetched) =>
  `One or more single pictures of this evening were deleted on the server, and are still here: ${line}`;
const LOST = "Not on the server any more, but nobody deleted it there, so the copy stays";

const isTest = (e: Pick<Listed, "testOnly" | "testPhones">, phone: number) =>
  e.testOnly || e.testPhones.includes(phone);

/** Where an evening of visitors is. Without `use` it's from a server, or a run of this script, from before that. */
const folderOf = ({ use, testOnly }: Pick<Listed, "use" | "testOnly">): (typeof KINDS)[number] =>
  use === "testing"
    ? "test-only"
    : (use ?? (testOnly ? "not-yet" : "training")) === "training"
      ? "training"
      : "visitors";

/** When one of these is another, there is something new. A delete doesn't give an evening another version. */
const KEYS = ["version", "testOnly", "testPhones", "files", "removed", "use"] as const;

/** Whether all that is in the lists is in the download: a file can be gone from the server's disk. */
function hasAll(e: Listed, files: Map<string, Buffer>): boolean {
  if ([...files.keys()].filter((name) => name.endsWith(".jpg")).length < e.pictures) return false;
  return listed(files, "logs.jsonl").every(({ folder, file, lines }) => {
    const log = files.get(`${folder}/${file}`);
    return log !== undefined && log.toString("latin1").split("\n").length - 1 >= lines!;
  });
}

/** The lines of a list in the download, with the folder that it is in. */
function listed(files: Map<string, Buffer>, list: (typeof LISTS)[number]) {
  return [...files]
    .filter(([name]) => name.endsWith(`/${list}`))
    .flatMap(([name, data]) =>
      data
        .toString()
        .split("\n")
        .filter(Boolean)
        .map((text) => ({
          ...(JSON.parse(text) as {
            phone: string;
            game: number;
            file: string;
            lines?: number;
            visitor?: true;
            ai?: string;
          }),
          folder: name.slice(0, -list.length - 1),
        })),
    );
}

/** What is in that folder from visitors, by the lists beside it: reading all pictures again takes too long. */
async function allowed(folder: string, state: Record<string, Fetched>, kind: keyof typeof ALLOWED): Promise<string> {
  const lines: string[] = [];
  for (const [id, { visitors, use }] of Object.entries(state)) {
    if (!visitors) continue;
    // What is for training is there too when its phone's user doesn't allow that. A model can know that board.
    if (kind === "test-only" && use !== "testing") continue;
    for (const path of (await copyOf(folder, id)).filter((p) => p.startsWith(`${kind}/`))) {
      const there = new Set(await readdir(join(folder, path)));
      if (!there.has("pictures.jsonl")) continue;
      for (const line of (await readFile(join(folder, path, "pictures.jsonl"), "utf8")).split("\n").filter(Boolean)) {
        const { file, sha256 } = JSON.parse(line) as { file: string; sha256: string };
        if (there.has(file)) lines.push(`${sha256}  ${path}/${file}\n`);
      }
    }
  }
  return lines.sort().join("");
}

/** So that a file is never half written when this is stopped. */
async function writeWhole(path: string, text: string): Promise<void> {
  await writeFile(`${path}.part`, text);
  await rename(`${path}.part`, path);
}

/** Before anything is written: they become paths here. */
function checkNames(files: Map<string, Buffer>, id: string): void {
  for (const name of files.keys())
    if (name !== "README.txt" && !NAME.exec(name)?.[2]!.endsWith(`-${id}`))
      throw new Error("The download has a file that isn't expected");
}

/** Puts an evening in its folder, in the place of what was there of it. */
async function put(folder: string, id: string, files: Map<string, Buffer>): Promise<void> {
  const part = join(folder, `.part-${id}`);
  await rm(part, { recursive: true, force: true });
  const made = new Set<string>();
  for (const [name, data] of files) {
    if (name === "README.txt") {
      await writeWhole(join(folder, name), data.toString());
      continue;
    }
    const [, kind, evening, file] = NAME.exec(name) as unknown as [string, string, string, string];
    await mkdir(join(part, kind, evening), { recursive: true });
    await writeFile(join(part, kind, evening, file), data);
    made.add(`${kind}/${evening}`);
  }
  await removeCopy(folder, id);
  for (const path of made) await rename(join(part, path), join(folder, path));
  await rm(part, { recursive: true, force: true });
}

/**
 * Removes from the copy what people took back since it was made, when no new copy can take its place. Returns how it is
 * then, or null when nothing is left.
 */
async function takeBack(
  folder: string,
  id: string,
  had: Fetched,
  now: TakenBack[],
  say: (line: string) => void,
): Promise<Fetched | null> {
  const since = now.filter(({ phone, times }) => times > (had.takenBack.find((t) => t.phone === phone)?.times ?? 0));
  if (since.length === 0) return had;
  const gone = since
    .map(({ phone }) => had.phones.indexOf(phone))
    .filter((i) => i >= 0)
    .map(letter);
  // Files don't have the server's number of a picture, so this one can't be found here.
  const isSingle = since.some(({ phone }) => phone === 0);
  if (isSingle) say(singleStays(had));
  const isGone = (name: string) => gone.some((l) => isOf(name, l));
  const left = new Map<string, Buffer>();
  for (const path of await copyOf(folder, id)) {
    for (const name of await readdir(join(folder, path))) {
      const file = join(folder, path, name);
      if (isGone(name)) await rm(file);
      else if (name === SPLIT_FILE || LISTS.some((list) => list === name)) {
        const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean);
        const others = lines.filter((l) => !gone.includes((JSON.parse(l) as { phone: string }).phone));
        await writeWhole(file, others.map((l) => `${l}\n`).join(""));
        left.set(`${path}/${name}`, await readFile(file));
      } else left.set(`${path}/${name}`, await readFile(file));
    }
  }
  // A folder or a split of which nothing is left.
  const isKept = (name: string) => /\.jpg$|\/log-/.test(name);
  const paths = await copyOf(folder, id);
  const full = paths.filter((path) => [...left.keys()].some((name) => name.startsWith(`${path}/`) && isKept(name)));
  for (const path of paths) if (!full.includes(path)) await rm(join(folder, path), { recursive: true });
  if (full.length < 2) for (const path of full) await rm(join(folder, path, SPLIT_FILE), { force: true });
  for (const name of [...left.keys()])
    if (!full.some((path) => name.startsWith(`${path}/`)) || (full.length < 2 && name.endsWith(SPLIT_FILE)))
      left.delete(name);
  if (gone.length > 0) say(`Phone ${gone.join(" and ")} was deleted on the server, and now here too: ${had.line}`);
  if (full.length === 0) return null;
  const line = lineOf(had.line.split(" · ")[0]!, left);
  const rest: Fetched = { ...had, takenBack: now, line, ...(isSingle && !had.visitors && { single: true }) };
  // Perhaps because there is a person in it. Then none of it may be used, as long as nobody can say which one it is.
  return isSingle && had.visitors ? toVisitors(folder, id, rest, say) : rest;
}

/** The lines of a list, for where no AI service may see them until the owner has chosen again. */
const asNotYet = (lines: string): string =>
  lines
    .split("\n")
    .filter(Boolean)
    .map((text) => {
      const line = JSON.parse(text) as { ai?: string };
      return `${JSON.stringify(line.ai === "yes" ? { ...line, ai: "not-yet" } : line)}\n`;
    })
    .join("");

/** The copy of an evening of visitors goes back to where nothing may be used: for training nor for testing. */
async function toVisitors(folder: string, id: string, had: Fetched, say: (line: string) => void): Promise<Fetched> {
  // What is for training goes phone by phone, because the other folder can have one of them already.
  let left = await toTestOnly(folder, id, had, had.phones, say);
  const from = (await copyOf(folder, id)).find((path) => path.startsWith("test-only/"));
  if (from) {
    const to = `visitors/${from.slice("test-only/".length)}`;
    if (existsSync(join(folder, to))) {
      // A part of it is there. That one has all the lists too, so only the lines and the files are added.
      for (const name of await readdir(join(folder, from))) {
        const [here, there] = [join(folder, from, name), join(folder, to, name)];
        if (LISTS.some((list) => list === name) && existsSync(there)) {
          const lines = (await Promise.all([here, there].map((path) => readFile(path, "utf8")))).map(asNotYet).join("");
          await writeWhole(there, [...new Set(lines.split(/(?<=\n)/))].sort().join(""));
          await rm(here);
        } else await rename(here, there);
      }
      await rm(join(folder, to, SPLIT_FILE), { force: true });
      await rm(join(folder, from), { recursive: true });
    } else await rename(join(folder, from), join(folder, to));
    for (const file of LISTS.map((list) => join(folder, to, list)))
      if (existsSync(file)) await writeWhole(file, asNotYet(await readFile(file, "utf8")));
    left = { ...left, line: lineOf(left.line.split(" · ")[0]!, await filesOf(folder, id)) };
    say(`The copy here isn't for testing now: ${left.line}`);
  }
  return { ...left, testOnly: true, use: "not-yet" };
}

/**
 * Moves what is only for testing by now out of the folder for training, when no new copy can take its place, or back to
 * the one for visitors. `tests`: the phones for which that is so. Never the other way: that a copy may be trained on, only the server's own copy says.
 */
async function toTestOnly(
  folder: string,
  id: string,
  had: Fetched,
  tests: number[],
  say: (line: string) => void,
): Promise<Fetched> {
  const now = had.phones.filter((p) => tests.includes(p) && !isTest(had, p));
  if (now.length === 0) return had;
  const from = (await copyOf(folder, id)).find((path) => path.startsWith("training/"));
  if (from) {
    const letters = now.map((p) => letter(had.phones.indexOf(p)));
    const to = `${had.visitors ? "visitors" : "test-only"}/${from.slice("training/".length)}`;
    await mkdir(join(folder, to), { recursive: true });
    const phoneIn = (line: string) => (JSON.parse(line) as { phone: string }).phone;
    const read = async (path: string) =>
      existsSync(join(folder, path)) ? (await readFile(join(folder, path), "utf8")).split("\n").filter(Boolean) : [];
    const write = (path: string, lines: string[]) =>
      writeWhole(join(folder, path), lines.map((l) => `${l}\n`).join(""));
    // The files go first, and twice does no harm: this can be stopped halfway.
    for (const name of await readdir(join(folder, from)))
      if (letters.some((l) => isOf(name, l))) await rename(join(folder, from, name), join(folder, to, name));
    for (const list of LISTS) {
      const [here, there] = [await read(`${from}/${list}`), await read(`${to}/${list}`)];
      const asThere = (line: string) => (had.visitors ? asNotYet(line).trimEnd() : line);
      const moved = here.filter((line) => letters.includes(phoneIn(line)));
      if (here.length + there.length === 0) continue;
      await write(`${to}/${list}`, [...new Set([...there, ...moved].map(asThere))].sort());
      await write(
        `${from}/${list}`,
        here.filter((line) => !letters.includes(phoneIn(line))),
      );
    }
    await write(`${to}/visits.jsonl`, await read(`${from}/visits.jsonl`));
    for (const list of SESSION_LISTS)
      if (existsSync(join(folder, from, list))) await write(`${to}/${list}`, await read(`${from}/${list}`));
    const rest = (await readdir(join(folder, from))).filter((name) => /\.jpg$|^log-/.test(name));
    if (rest.length === 0) {
      await rm(join(folder, from), { recursive: true });
      await rm(join(folder, to, SPLIT_FILE), { force: true });
    } else {
      const where = [];
      for (const path of [from, to])
        for (const phone of new Set((await Promise.all(LISTS.map((l) => read(`${path}/${l}`)))).flat().map(phoneIn)))
          where.push(JSON.stringify({ phone, folder: path.split("/")[0] }));
      for (const path of [from, to]) await write(`${path}/${SPLIT_FILE}`, where.sort());
    }
    say(
      had.visitors
        ? `The copy here isn't for training now: ${lineOf(had.line.split(" · ")[0]!, await filesOf(folder, id))}`
        : `Phone ${letters.join(" and ")} is only for testing now, and so is the copy here: ${had.line}`,
    );
  }
  return {
    ...had,
    testPhones: had.phones.filter((p) => isTest(had, p) || now.includes(p)),
    line: lineOf(had.line.split(" · ")[0]!, await filesOf(folder, id)),
  };
}

/** Whether this picture or log is from the phone with that letter. */
const isOf = (name: string, l: string) => new RegExp(`^(\\d+-game\\d+-turn\\d+-${l}-|log-game\\d+-${l}\\.)`).test(name);

/** The folders of an evening here. */
async function copyOf(folder: string, id: string): Promise<string[]> {
  const all: string[] = [];
  for (const kind of KINDS) {
    await mkdir(join(folder, kind), { recursive: true });
    for (const name of await readdir(join(folder, kind))) if (name.endsWith(`-${id}`)) all.push(`${kind}/${name}`);
  }
  return all;
}

/** All that is in them. */
async function filesOf(folder: string, id: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const path of await copyOf(folder, id))
    for (const name of await readdir(join(folder, path)))
      files.set(`${path}/${name}`, await readFile(join(folder, path, name)));
  return files;
}

async function removeCopy(folder: string, id: string): Promise<void> {
  for (const path of await copyOf(folder, id)) await rm(join(folder, path), { recursive: true });
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (t: Date) => `${two(t.getHours())}:${two(t.getMinutes())}`;
function when({ from, to }: Listed): string {
  const [a, b] = [new Date(from), new Date(to)];
  return `${a.getFullYear()}-${two(a.getMonth() + 1)}-${two(a.getDate())} ${clock(a)}-${clock(b)}`;
}
const FOR = { training: "for training", "test-only": "only for testing", visitors: "not looked at yet" };
const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** As in the README of a download. The strictest of a phone counts. */
const FOR_AI = {
  no: "not for an AI service",
  "not-yet": "not for an AI service yet",
  ask: "for an AI service only if the owner says so",
  yes: "may be seen by an AI service",
} as const;

/** With phones of both kinds: see split.jsonl in the README of a download. */
const SPLIT = "training and testing with the same board, so no fair test";
/** For example: 2026-12-23 20:02-23:10 · 4 games · phone A: 184 pictures, 4 logs (3.1 MB), for training */
function lineOf(when: string, files: Map<string, Buffer>): string {
  const games = new Set<number>();
  const phones = new Map<
    string,
    { pictures: number; logs: number; bytes: number; kinds: Set<string>; ai: Set<string> }
  >();
  for (const list of LISTS)
    for (const { phone, game, file, folder, visitor, ai } of listed(files, list)) {
      const p = phones.get(phone) ?? {
        pictures: 0,
        logs: 0,
        bytes: 0,
        kinds: new Set<string>(),
        ai: new Set<string>(),
      };
      phones.set(phone, p);
      games.add(game);
      const kind = folder.split("/")[0] as (typeof KINDS)[number];
      p.kinds.add(`${visitor ? "from a visitor, " : ""}${FOR[kind]}`);
      if (ai) p.ai.add(ai);
      if (list === "pictures.jsonl") p.pictures++;
      else {
        p.logs++;
        p.bytes += files.get(`${folder}/${file}`)?.length ?? 0;
      }
    }
  const each = [...phones]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, p]) => {
      const logs = p.logs > 0 ? `${many(p.logs, "log")} (${(p.bytes / 1e6).toFixed(1)} MB)` : "no log";
      const ai = (Object.keys(FOR_AI) as (keyof typeof FOR_AI)[]).find((is) => p.ai.has(is));
      const what = [many(p.pictures, "picture"), logs, [...p.kinds].join(" and "), ...(ai ? [FOR_AI[ai]] : [])];
      return `phone ${name}: ${what.join(", ")}`;
    });
  const isSplit = [...files.keys()].some((name) => name.endsWith(`/${SPLIT_FILE}`));
  const isSession = [...files.keys()].some((name) => name.endsWith("/session.jsonl"));
  return [when, isSession ? "board session" : many(games.size, "game"), ...each, ...(isSplit ? [SPLIT] : [])].join(
    " · ",
  );
}

/** Reads a ZIP of this server, in which nothing is compressed. Fails when it isn't whole. */
export function unzip(file: Buffer): Map<string, Buffer> {
  const end = file.length - 22;
  const is = (at: number, what: string) => at >= 0 && file.toString("latin1", at, at + 4) === what;
  const whole = (ok: boolean) => {
    if (!ok) throw new Error("The download isn't whole: try again");
  };
  whole(is(end, "PK\x05\x06"));
  const out = new Map<string, Buffer>();
  let at = file.readUInt32LE(end + 16);
  for (let i = file.readUInt16LE(end + 10); i > 0; i--) {
    whole(is(at, "PK\x01\x02"));
    const length = file.readUInt16LE(at + 28);
    const name = file.toString("utf8", at + 46, at + 46 + length);
    const local = file.readUInt32LE(at + 42);
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const data = file.subarray(from, from + file.readUInt32LE(at + 24));
    whole(crc32(data) === file.readUInt32LE(at + 16));
    out.set(name, data);
    at += 46 + length;
  }
  return out;
}

// Node 24.0 and 24.1 don't have `main` yet, and would do nothing without a word.
if (import.meta.main ?? process.argv[1]?.endsWith("fetch-evenings.ts")) {
  const { values } = parseArgs({
    options: {
      server: { type: "string" },
      "code-file": { type: "string" },
      to: { type: "string" },
      going: { type: "boolean" },
      "delete-copies": { type: "boolean" },
      skip: { type: "string", multiple: true },
    },
  });
  const { server, "code-file": codeFile, to, going = false, "delete-copies": deleteCopies = false, skip = [] } = values;
  try {
    if (!server || !codeFile || !to)
      throw new Error("It takes --server https://…, --code-file with the private code in it, and --to a folder");
    // Not as an argument: those stay in the history of the shell, and other programs can see them.
    const code = (await readFile(codeFile, "utf8")).trim();
    await fetchEvenings({ server, code, to, going, deleteCopies, skip });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
