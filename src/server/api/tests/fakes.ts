import { generateKeyPairSync, sign } from "node:crypto";
import { mock } from "node:test";
import type { PgBoss } from "pg-boss";

// Runs the API without Supabase or pg-boss: the functions its routes import are swapped for the fakes below, and tokens
// are signed with a key made here. Import this before anything that imports the API.

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
process.env.SUPABASE_JWT_KEYS = JSON.stringify({ keys: [publicKey.export({ format: "jwk" })] });
process.env.TRUSTED_PROXY_HOPS = "2";

const tokenPart = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
export function signToken(claims: object, key = privateKey): string {
  const signed = `${tokenPart({ alg: "ES256", typ: "JWT" })}.${tokenPart(claims)}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
export const claimsOf = (userId: string) => ({ sub: userId, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 });

// The real modules, loaded before they're swapped.
const modules = {
  "../../../database/queries/jobBoards/feed/apply.js": await import("../../../database/queries/jobBoards/feed/apply.js"),
  "../../../database/queries/jobBoards/feed/feed.js": await import("../../../database/queries/jobBoards/feed/feed.js"),
  "../../../database/queries/jobBoards/feed/matches.js": await import("../../../database/queries/jobBoards/feed/matches.js"),
  "../../../database/queries/matching/profile/profiles.js": await import("../../../database/queries/matching/profile/profiles.js"),
  "../../../database/queries/matching/training/feedback.js": await import("../../../database/queries/matching/training/feedback.js"),
  "../../../database/queries/tailor/tailor.js": await import("../../../database/queries/tailor/tailor.js"),
  "../../jobBoards/feed/appliedFeed.js": await import("../../jobBoards/feed/appliedFeed.js"),
  "../../jobBoards/feed/listFeed.js": await import("../../jobBoards/feed/listFeed.js"),
  "../../jobBoards/feed/matchFeed.js": await import("../../jobBoards/feed/matchFeed.js"),
  "../../matching/matching/scoreMatches.js": await import("../../matching/matching/scoreMatches.js"),
  "../../matching/profile/confirming/confirmProfile.js": await import("../../matching/profile/confirming/confirmProfile.js"),
  "../../matching/profile/parsing/loadParsedResume.js": await import("../../matching/profile/parsing/loadParsedResume.js"),
  "../../matching/profile/parsing/uploadResume.js": await import("../../matching/profile/parsing/uploadResume.js"),
  "../../tailor/tailor.js": await import("../../tailor/tailor.js"),
};

export const { jobNotFound } = modules["../../../database/queries/jobBoards/feed/apply.js"];
export const { listApplied } = modules["../../jobBoards/feed/appliedFeed.js"];
export const { listYours } = modules["../../jobBoards/feed/matchFeed.js"];
export const { confirmProfile } = modules["../../matching/profile/confirming/confirmProfile.js"];
export const { uploadResume } = modules["../../matching/profile/parsing/uploadResume.js"];
type ResumeStatus = Awaited<ReturnType<(typeof modules)["../../matching/profile/parsing/loadParsedResume.js"]["loadResumeStatus"]>>;

export const RESUMES: Record<string, ResumeStatus> = {
  alice: { resumeId: "r-alice", status: "ready", profile: null },
  bob: { resumeId: "r-bob", status: "failed", profile: null },
};

type Modules = typeof modules;
type Real<Path extends keyof Modules, Name extends keyof Modules[Path]> = Pick<Modules[Path], Name>;
export type Fakes = Real<"../../../database/queries/jobBoards/feed/apply.js", "setApplied" | "clearApplied"> &
  Real<"../../../database/queries/jobBoards/feed/feed.js", "loadStats"> &
  Real<"../../../database/queries/jobBoards/feed/matches.js", "countMatches"> &
  Real<"../../../database/queries/matching/profile/profiles.js", "areMatchesStale" | "loadProfile" | "loadProfileForMatching"> &
  Real<"../../../database/queries/matching/training/feedback.js", "recordJobsSeen"> &
  Real<"../../../database/queries/tailor/tailor.js", "recordTailored" | "clearTailored"> &
  Real<"../../jobBoards/feed/appliedFeed.js", "listApplied"> &
  Real<"../../jobBoards/feed/listFeed.js", "listFeed"> &
  Real<"../../jobBoards/feed/matchFeed.js", "listYours"> & { scoreMatches: (userId: string) => Promise<unknown> } & Real<
    "../../matching/profile/confirming/confirmProfile.js",
    "confirmProfile"
  > &
  Real<"../../matching/profile/parsing/loadParsedResume.js", "loadResumeStatus"> &
  Real<"../../matching/profile/parsing/uploadResume.js", "uploadResume"> &
  Real<"../../tailor/tailor.js", "tailorResume"> & { findJobs: (queue: string, options: { key: string }) => Promise<{ state: string }[]> };

export const matchingProfile = (role_summaries: (string | null)[]) => ({
  wanted_roles: ["Electrician"],
  level: "mid" as const,
  years_experience: 4,
  skills: [],
  education: [],
  experience: [],
  projects: [],
  profile_hash: "h",
  role_summaries,
});

const DEFAULTS: Fakes = {
  loadResumeStatus: async (userId) => RESUMES[userId] ?? null,
  uploadResume: async () => ({ ok: true }),
  confirmProfile: async () => ({ ok: true }),
  listYours: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
  listApplied: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
  setApplied: async () => {},
  clearApplied: async () => {},
  countMatches: async () => 0,
  scoreMatches: async () => {},
  recordJobsSeen: async () => {},
  areMatchesStale: async () => false,
  loadProfile: async () => null,
  loadProfileForMatching: async () => matchingProfile(["Role: electrician. Level: mid."]),
  tailorResume: async () => ({ ok: false, missing: "job" }),
  recordTailored: async () => {},
  clearTailored: async () => {},
  listFeed: async () => ({ ok: true, jobs: [], nextCursor: null, total: 0 }),
  loadStats: async () => ({ jobs: 3, employers: 2 }),
  findJobs: async () => [],
};
let current = DEFAULTS;

// Each swapped function calls the current app's fake; a module's other exports stay real.
const callsFake =
  (name: string) =>
  (...args: unknown[]) =>
    (current as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!(...args);
for (const [path, real] of Object.entries(modules)) {
  const exports = Object.entries(real).map(([name, value]) => [name, name in DEFAULTS ? callsFake(name) : value]);
  mock.module(path, { exports: Object.fromEntries(exports) });
}
const { createApp } = await import("../app.js");

// The API with these fakes over the defaults. Only the newest app's fakes are in use.
export function app(fakes: Partial<Fakes> = {}, corsOrigins: string[] = []) {
  current = { ...DEFAULTS, ...fakes };
  return createApp({ findJobs: callsFake("findJobs") } as unknown as PgBoss, corsOrigins);
}
