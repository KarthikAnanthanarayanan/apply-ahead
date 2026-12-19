import type { Context } from "hono";
import type { ConfirmResult } from "../matching/profile/confirming/confirmProfile.js";
import type { ResumeStatus } from "../matching/profile/parsing/loadParsedResume.js";
import type { UploadResult } from "../matching/profile/parsing/uploadResume.js";
import type { MatchPage, Query } from "../jobBoards/feed/shared.js";
import type { FeedPage } from "../jobBoards/feed/listFeed.js";
import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";
import type { tailorResume } from "../tailor/tailor.js";

// Passed in so tests can run the app without Supabase or pg-boss.
export interface Services {
  userIdFromToken: (token: string) => Promise<string | null>; // null when the token isn't valid
  loadResumeStatus: (userId: string) => Promise<ResumeStatus | null>;
  uploadResume: (userId: string, bytes: Uint8Array) => Promise<UploadResult>;
  confirmProfile: (userId: string, body: unknown) => Promise<ConfirmResult>;
  listYours: (userId: string, query: Query) => Promise<MatchPage>;
  listApplied: (userId: string, query: Query) => Promise<MatchPage>;
  // Applies or moves back; throws jobNotFound when the job doesn't exist.
  setApplied: (userId: string, jobId: string, applied: boolean) => Promise<void>;
  // Scores the user again, so Yours is back to its size rule after a job leaves or rejoins it.
  topUpYours: (userId: string) => Promise<unknown>;
  // The job's score in Yours, or null when it's in More roles: where a job moved back from Applied has gone.
  yoursScore: (userId: string, jobId: string) => Promise<number | null>;
  recordJobsSeen: (userId: string, jobIds: string[]) => Promise<void>; // only those in the top 20 of Yours count
  loadProfile: (userId: string) => Promise<{ profile: ConfirmedProfile | null; matches: number }>; // matches: the jobs in Yours
  // preparing: the user's prepare-matches job isn't finished; failed: their newest one failed on its last attempt.
  matchesPreparation: (userId: string) => Promise<{ preparing: boolean; failed: boolean }>;
  tailor: typeof tailorResume;
  recordTailored: (userId: string, jobId: string, ai: "claude" | "chatgpt") => Promise<void>;
  listFeed: (userId: string | null, query: Query) => Promise<FeedPage>; // without userId's matches
  loadStats: () => Promise<{ jobs: number; employers: number }>;
  clientAddress: (c: Context<ApiEnv>) => string;
}

// userId comes from the verified token, and is the only user id a route may use.
export type ApiEnv = { Variables: { userId: string } };
