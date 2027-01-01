import type { Job } from "../../../api/jobs";

type Kind = "local" | "session";

const STORE = "pending"; // the IndexedDB store holding a resume that's waiting for them to sign in

// What's saved under the key, or null when there's nothing there or it's damaged.
export function readStored<T>(kind: Kind, key: string): T | null {
  try {
    return JSON.parse(storageFor(kind)?.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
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

// await withStore("readwrite", (store) => store.put(file, "resume"));
export function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("applyahead", 1); // create browser db called applyahead v1
    open.onupgradeneeded = () => open.result.createObjectStore(STORE); // tableName in postgres for pending resumes

    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = use(db.transaction(STORE, mode).objectStore(STORE)); // supplies connection for parameter request to be executed
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.transaction?.addEventListener("complete", () => db.close());
    };
  });
}

const KEY = "applyahead:clicked"; // localStorage key for a signed-out user's applied jobs

type Click = { job: Job; at: string; by?: string | null }; // the job, and when they applied

export function readClicks(): Click[] {
  const clicks = readStored<Click[]>("local", KEY);
  return Array.isArray(clicks) ? clicks.filter((click) => click?.job?.jobId) : [];
}

export function shownClicks(userId: string | null): Click[] {
  return readClicks().filter((click) => !click.by || click.by === userId);
}

export function saveClicks(clicks: Click[]): void {
  writeStored("local", KEY, JSON.stringify(clicks));
}

// Adds the job to a visitor's Applied, or takes it out. false when the browser didn't save it.
export function saveClick(job: Job, applied: boolean, by?: string | null): boolean {
  const others = readClicks().filter((click) => click.job.jobId !== job.jobId);
  saveClicks(applied ? [{ job, at: new Date().toISOString(), by }, ...others] : others);
  return readClicks().some((click) => click.job.jobId === job.jobId) === applied;
}
