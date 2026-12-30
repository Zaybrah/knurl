/**
 * The page keeps the models itself. A browser's own cache can leave out files this large, whatever the server says: an
 * iPhone downloaded the model that checks the 20 forty times in half an hour, 12.5 MB each.
 */
const NAME = "knurl-models";
/** After this long without an answer from the browser's storage it goes on without. */
const STORE_MS = 3000;

/** The server doesn't have it. */
export class NoSuchModel extends Error {}

/** What is being read or stored now, and what the browser can't keep: then that stays here until the page closes. */
const here = new Map<string, Promise<ArrayBuffer>>();

const within = <T>(work: Promise<T>): Promise<T | null> =>
  Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), STORE_MS))]).catch(() => null);
/** Null where there is none, such as over http, or when it doesn't answer. */
const store = (): Promise<Cache | null> =>
  "caches" in globalThis ? within(Promise.resolve().then(() => caches.open(NAME))) : Promise.resolve(null);

/** The bytes of a model: downloaded once, and after that from this phone. */
export function modelFile(url: string): Promise<ArrayBuffer> {
  const before = here.get(url);
  if (before) return before;
  const file = read(url);
  here.set(url, file);
  file.catch(() => here.delete(url));
  return file;
}

async function read(url: string): Promise<ArrayBuffer> {
  const kept = await store();
  const saved = kept && (await within(kept.match(url).then((file) => file?.arrayBuffer() ?? null)));
  if (saved) {
    here.delete(url);
    return saved;
  }
  const res = await fetch(url);
  // The app shell answers unknown paths in some setups.
  const isPage = (res.headers.get("content-type") ?? "").includes("text/html");
  if (res.status === 404 || (res.ok && isPage)) throw new NoSuchModel(`the server has no ${url}`);
  if (!res.ok) throw new Error(`could not load the model from ${url}: HTTP ${res.status}`);
  const bytes = await res.arrayBuffer();
  // Nobody has to wait for this.
  kept?.put(url, new Response(bytes)).then(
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

/** Frees what the models of earlier versions take. */
export async function keepOnly(urls: readonly string[]): Promise<void> {
  const kept = await store();
  const all = (kept && (await within(kept.keys()))) ?? [];
  for (const { url } of all) if (!urls.includes(new URL(url).pathname)) await within(kept!.delete(url));
}
