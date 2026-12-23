/** What an IndexedDB request gives. */
export const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB failed"));
  });

/** Does something with the one store of a database in this browser. Opened at the first use. */
export type UseStore = <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => Promise<T>) => Promise<T>;

export function browserStore(name: string, store: string, before?: () => void): UseStore {
  let db: Promise<IDBDatabase> | null = null;
  const open = () => {
    db ??= new Promise<IDBDatabase>((resolve) => {
      before?.();
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(store);
      resolve(done(r));
    });
    // Let the next use try again.
    db.catch(() => (db = null));
    return db;
  };
  const once: UseStore = async (mode, work) => {
    const tx = (await open()).transaction(store, mode);
    const finished = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      // A full disk shows up here, after the request itself went well.
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("IndexedDB failed"));
    });
    const [result] = await Promise.all([work(tx.objectStore(store)), finished]);
    return result;
  };
  /** Safari can close the connection while the page is in the background. A second try gets a new one. */
  return async (mode, work) => {
    const used = db;
    try {
      return await once(mode, work);
    } catch {
      if (db === used) db = null;
      used?.then((d) => d.close()).catch(() => undefined);
      return once(mode, work);
    }
  };
}
