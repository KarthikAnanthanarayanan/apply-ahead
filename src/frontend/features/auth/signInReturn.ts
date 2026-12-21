import { readStored, withStore, writeStored } from "../../lib/storage";

// What user was doing before google sign in: upload resume | fill out basics | login
export type PendingWork = { kind: "file"; file: File } | { kind: "basics" } | null;

// What they were doing is stored in session storage and file if exsits is stored in indexedDb
type SignInReturn = "file" | "basics" | "login"; // like an enum pointer to PendingWork

const KEY = "applyahead:signInReturn"; // sessionStorage key that SignInReturn is saved under (each user's browser has sep storage so only 1 flag req)
const RESUME = "resume"; // key of the resume in that store; only one is kept at a time for a user (same as sessStorage above)
const MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes; a resume left longer than this is deleted

// save draft (basics) OR resume
export async function saveSignInReturn(work: PendingWork): Promise<void> {
  if (work?.kind === "file")
    await withStore("readwrite", (store) => store.put({ file: work.file, at: Date.now() }, RESUME)).catch(() => {});
  writeStored("session", KEY, work?.kind ?? "login");
}

// Get the stored resume from above and reset it to null to delete it
export function takeSignInReturn(): SignInReturn | null {
  const kind = readStored("session", KEY);
  writeStored("session", KEY, null);
  return kind as SignInReturn | null;
}

export function forgetSignInReturn(): void {
  writeStored("session", KEY, null);
  void takeStashedResume();
}

// The resume chosen before signing in, removed from the browser as it's read; null if there isn't one.
export async function takeStashedResume(): Promise<File | null> {
  try {
    const stashed = await withStore<{ file: File } | undefined>("readonly", (store) => store.get(RESUME));
    await withStore("readwrite", (store) => store.delete(RESUME));
    return stashed?.file ?? null;
  } catch {
    return null;
  }
}

export async function forgetOldResume(now = Date.now()): Promise<void> {
  const stashed = await withStore<{ at: number } | undefined>("readonly", (store) => store.get(RESUME)).catch(() => undefined);
  if (stashed && now - stashed.at > MAX_AGE_MS) await takeStashedResume();
}
