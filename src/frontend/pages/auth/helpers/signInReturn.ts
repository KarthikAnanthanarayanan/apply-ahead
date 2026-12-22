import { readStored, withStore, writeStored } from "./storage";
import type { ConfirmedProfile } from "../../../api/profile";

// What user was doing before google sign in: upload resume | fill out basics | login
export type PendingWork = { kind: "file"; file: File } | { kind: "basics"; draft: ConfirmedProfile } | null;

// What they were doing is stored in session storage and file if exsits is stored in indexedDb
type SignInReturn = { kind: "file"; file: File | null } | { kind: "basics"; draft: ConfirmedProfile } | { kind: "login" }; // like an enum pointer to PendingWork

const KEY = "applyahead:signInReturn:2"; // sessionStorage key that SignInReturn is saved under (each user's browser has sep storage so only 1 flag req)
const RESUME = "resume"; // key of the resume in that store; only one is kept at a time for a user (same as sessStorage above)

// save draft (basics) OR resume
export async function saveSignInReturn(work: PendingWork): Promise<void> {
  if (work?.kind === "file") await withStore("readwrite", (store) => store.put(work.file, RESUME)).catch(() => {});
  writeStored("session", KEY, JSON.stringify(work?.kind === "file" ? { kind: "file" } : (work ?? { kind: "login" })));
}

// Get stored then delete data
export async function takeSignInReturn(): Promise<SignInReturn | null> {
  const saved = JSON.parse(readStored("session", KEY) ?? "null") as SignInReturn | null;
  writeStored("session", KEY, null);
  if (saved?.kind !== "file") return saved; // we can just return it as it isn't json

  const file = await withStore<File | undefined>("readonly", (store) => store.get(RESUME)).catch(() => undefined);
  await withStore("readwrite", (store) => store.delete(RESUME)).catch(() => {});
  return { kind: "file", file: file ?? null };
}
