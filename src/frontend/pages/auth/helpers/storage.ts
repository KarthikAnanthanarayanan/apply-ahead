type Kind = "local" | "session";

const STORE = "pending"; // IndexedDB store (like a table) that holds the resume

export function readStored(kind: Kind, key: string): string | null {
  return storageFor(kind)?.getItem(key) ?? null;
}

export function writeStored(kind: Kind, key: string, value: string | null): void {
  try {
    const storage = storageFor(kind);
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {}
}

function storageFor(kind: Kind): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("applyahead", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = use(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.transaction?.addEventListener("complete", () => db.close());
    };
  });
}
