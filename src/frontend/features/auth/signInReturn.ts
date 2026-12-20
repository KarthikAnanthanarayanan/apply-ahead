import type { View } from "../../lib/router";
import { readStored, writeStored } from "../../lib/storage";
import type { Draft } from "../profile/draft";

// Where someone was when they left for Google, and what they were doing, so the page can carry on when
// they come back. It's kept for the tab (sessionStorage); a resume they chose waits in the browser's IndexedDB,
// which holds files too big for sessionStorage.
interface SignInReturn {
  view: View;
  draft: Draft;
  pending: "file" | "basics" | null; // a resume to upload, or the basics to save as their profile
  returning: boolean; // opened from the header's Log in
}

const KEY = "applyahead:signInReturn";
const STORE = "pending";
const RESUME = "resume";
const MAX_AGE_MS = 30 * 60 * 1000;

export async function saveSignInReturn(signInReturn: SignInReturn, file: File | null): Promise<void> {
  let stashed = !!file;
  try {
    if (file) await withStore("readwrite", (store) => store.put({ file, at: Date.now() }, RESUME));
  } catch {
    stashed = false;
  }
  const pending = signInReturn.pending === "file" && !stashed ? null : signInReturn.pending;
  writeStored("session", KEY, JSON.stringify({ ...signInReturn, pending, at: Date.now() }));
}

// The saved return, once: it's removed as it's read. A resume is fetched by takeStashedResume.
export function takeSignInReturn(now = Date.now()): SignInReturn | null {
  const text = readStored("session", KEY);
  if (text === null) return null;
  writeStored("session", KEY, null);
  const { at, ...signInReturn } = JSON.parse(text) as SignInReturn & { at: number };
  return now - at > MAX_AGE_MS ? null : signInReturn;
}

export function forgetSignInReturn(): void {
  writeStored("session", KEY, null);
  void takeStashedResume();
}

// The resume chosen before signing in, removed from the browser as it's read; null if there isn't one.
export async function takeStashedResume(): Promise<File | null> {
  try {
    const stashed = await withStore<{ file?: unknown } | undefined>("readonly", (store) => store.get(RESUME));
    await withStore("readwrite", (store) => store.delete(RESUME));
    return stashed?.file instanceof File ? stashed.file : null;
  } catch {
    return null;
  }
}

export async function forgetOldResume(now = Date.now()): Promise<void> {
  const stashed = await withStore<{ at?: number } | undefined>("readonly", (store) => store.get(RESUME)).catch(() => undefined);
  if (stashed && now - (stashed.at ?? 0) > MAX_AGE_MS) await takeStashedResume();
}

function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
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
