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
export async function takeSignInReturn(): Promise<{ kind: SignInReturn; file: File | null } | null> {
  const kind = readStored("session", KEY) as SignInReturn | null;
  writeStored("session", KEY, null);
  const stashed = await withStore<{ file: File; at: number } | undefined>("readonly", (store) => store.get(RESUME)).catch(() => undefined);
  if (stashed && (kind === "file" || Date.now() - stashed.at > MAX_AGE_MS))
    await withStore("readwrite", (store) => store.delete(RESUME)).catch(() => {});
  return kind ? { kind, file: kind === "file" ? (stashed?.file ?? null) : null } : null;
}
