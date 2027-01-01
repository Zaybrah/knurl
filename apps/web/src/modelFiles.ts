/**
 * The page keeps the models itself, because not every browser does, whatever the server says: an iPhone downloaded the
 * model that checks the 20 forty times in half an hour, 12.5 MB each. ONNX Runtime is kept by public/sw-files.js.
 */
const NAME = "knurl-models";
const SUM = "x-knurl-sha256";
/**
 * After this long without an answer from the browser's storage it goes on without. Long, because it also runs while a slow
 * phone is busy with a look.
 */
const STORE_MS = 20_000;

/** The server doesn't have it. */
export class NoSuchModel extends Error {}

/** What is being read or stored now, and what the browser can't keep: then that stays here until the page closes. */
const here = new Map<string, Promise<ArrayBuffer>>();

const within = <T>(work: Promise<T>): Promise<T | null> =>
  Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), STORE_MS))]).catch(() => null);
/** Null where there is none, such as over http, or when it doesn't answer. */
const store = (): Promise<Cache | null> =>
  "caches" in globalThis ? within(Promise.resolve().then(() => caches.open(NAME))) : Promise.resolve(null);

const sumOf = async (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
/** Null when it isn't there, or isn't what was downloaded any more. */
async function keptIn(kept: Cache, url: string): Promise<ArrayBuffer | null> {
  const file = await kept.match(url);
  if (!file) return null;
  const bytes = await file.arrayBuffer();
  return (await sumOf(bytes)) === file.headers.get(SUM) ? bytes : null;
}
async function keepIn(kept: Cache, url: string, bytes: ArrayBuffer): Promise<void> {
  await kept.put(url, new Response(bytes, { headers: { [SUM]: await sumOf(bytes) } }));
}

/** The bytes of a model: downloaded once, and after that from this phone. `sum`: what its SHA-256 has to be, if it is known. */
export function modelFile(url: string, sum?: string): Promise<ArrayBuffer> {
  const before = here.get(url);
  if (before) return before;
  const file = read(url, sum);
  here.set(url, file);
  file.catch(() => here.delete(url));
  return file;
}

async function read(url: string, sum?: string): Promise<ArrayBuffer> {
  const kept = await store();
  const saved = kept && (await within(keptIn(kept, url)));
  if (saved) {
    here.delete(url);
    return saved;
  }
  // One with a sum isn't kept by the browser too: another file there would stay for a year.
  const res = await (sum === undefined ? fetch(url) : fetch(url, { cache: "no-store" }));
  // The app shell answers unknown paths in some setups.
  const isPage = (res.headers.get("content-type") ?? "").includes("text/html");
  if (res.status === 404 || (res.ok && isPage)) throw new NoSuchModel(`the server has no ${url}`);
  if (!res.ok) throw new Error(`could not load the model from ${url}: HTTP ${res.status}`);
  const bytes = await res.arrayBuffer();
  if (sum !== undefined && (await sumOf(bytes)) !== sum) throw new Error(`the file at ${url} is another one`);
  // Nobody has to wait for this.
  if (kept)
    keepIn(kept, url, bytes).then(
      () => here.delete(url),
      () => undefined,
    );
  return bytes;
}

const doubted = new Set<string>();
/**
 * It couldn't be started. What is kept can be broken, so the next time it is downloaded again. Only once: mostly it is
 * something else, such as a phone that is short of memory.
 */
export async function doubtModel(url: string): Promise<void> {
  if (doubted.has(url)) return;
  doubted.add(url);
  here.delete(url);
  await within((await store())?.delete(url) ?? Promise.resolve(false));
}

/** The newest other model that counts darts and that this phone still has, or null. */
export async function modelBefore(usual: string): Promise<string | null> {
  const kept = await store();
  const all = ((kept && (await within(kept.keys()))) ?? []).map(({ url }) => new URL(url).pathname);
  const darts = all.filter((url) => /^\/models\/knurl-darts-[\d.]+\.onnx$/.test(url) && url !== usual);
  return darts.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1) ?? null;
}

/** Frees what the models of earlier versions take. */
export async function keepOnly(urls: readonly string[]): Promise<void> {
  const kept = await store();
  const all = (kept && (await within(kept.keys()))) ?? [];
  for (const { url } of all) if (!urls.includes(new URL(url).pathname)) await within(kept!.delete(url));
}
