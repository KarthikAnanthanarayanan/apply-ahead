import { readStored, withStore, writeStored } from "../../lib/storage";
import type { Draft } from "../profile/draft";

// What user was doing before google sign in: upload resume | fill out basics | login
export type PendingWork = { kind: "file"; file: File } | { kind: "basics"; draft: Draft } | null;

// What they were doing is stored in session storage and file if exsits is stored in indexedDb
type SignInReturn = { kind: "file"; file: File | null } | { kind: "basics"; draft: Draft } | { kind: "login" }; // like an enum pointer to PendingWork

const KEY = "applyahead:signInReturn"; // sessionStorage key that SignInReturn is saved under (each user's browser has sep storage so only 1 flag req)
const RESUME = "resume"; // key of the resume in that store; only one is kept at a time for a user (same as sessStorage above)
const MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes; a resume left longer than this is deleted

// save draft (basics) OR resume
export async function saveSignInReturn(work: PendingWork): Promise<void> {
  if (work?.kind === "file")
    await withStore("readwrite", (store) => store.put({ file: work.file, at: Date.now() }, RESUME)).catch(() => {});
  writeStored("session", KEY, JSON.stringify(work?.kind === "file" ? { kind: "file" } : (work ?? { kind: "login" })));
}

// Get stored then delete data
export async function takeSignInReturn(): Promise<SignInReturn | null> {
  const saved = JSON.parse(readStored("session", KEY) ?? "null") as SignInReturn | null;
  writeStored("session", KEY, null);
  if (saved && saved.kind !== "file") return saved;

  const stashed = await withStore<{ file: File; at: number } | undefined>("readonly", (store) => store.get(RESUME)).catch(() => undefined);
  if (stashed && (saved?.kind === "file" || Date.now() - stashed.at > MAX_AGE_MS))
    await withStore("readwrite", (store) => store.delete(RESUME)).catch(() => {});

  return saved && { kind: "file", file: stashed?.file ?? null };
}
