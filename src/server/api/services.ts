import type { Context } from "hono";
import type { ConfirmResult } from "../matching/profile/confirming/confirmProfile.js";
import type { ResumeStatus } from "../matching/profile/parsing/loadParsedResume.js";
import type { UploadResult } from "../matching/profile/parsing/uploadResume.js";
import type { MatchPage } from "../jobBoards/feed/shared.js";
import type { FeedPage } from "../jobBoards/feed/listFeed.js";
import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";
import type { tailorResume } from "../tailor/tailor.js";

// Everything the routes need, passed in so tests can run the app without Supabase or pg-boss.
export interface SignedInServices {
  userIdFromToken: (token: string) => Promise<string | null>; // null when the token isn't valid
  loadResumeStatus: (userId: string) => Promise<ResumeStatus | null>;
  uploadResume: (userId: string, bytes: Uint8Array) => Promise<UploadResult>;
  confirmProfile: (userId: string, body: unknown) => Promise<ConfirmResult>;
  listYours: (userId: string, query: Record<string, string[] | undefined>) => Promise<MatchPage>;
  listApplied: (userId: string, query: Record<string, string[] | undefined>) => Promise<MatchPage>;
  // Applies or moves back; throws jobNotFound when the job doesn't exist.
  setApplied: (userId: string, jobId: string, applied: boolean) => Promise<void>;
  // Scores the user again, so Yours is back to its size rule after a job leaves or rejoins it.
  topUpYours: (userId: string) => Promise<unknown>;
  // The job's score in Yours, or null when it's in More roles: where a job moved back from Applied has gone.
  yoursScore: (userId: string, jobId: string) => Promise<number | null>;
  // What the user does with the jobs they're shown (job_matches' feedback), for retraining the match model.
  feedback: {
    seen: (userId: string, jobIds: string[]) => Promise<void>; // records those in the top 20 of Yours
  };
  // matches: the jobs in Yours
  loadProfile: (userId: string) => Promise<{ profile: ConfirmedProfile | null; matches: number }>;
  // preparing: the user's prepare-matches job isn't finished; failed: their newest one failed on its last attempt.
  matchesPreparation: (userId: string) => Promise<{ preparing: boolean; failed: boolean }>;
  // The Tailor resume dialog's prompt, links and scores; claims: the request's verified token's, for the name and email.
  tailor: (userId: string, jobId: string, claims: Record<string, unknown>) => ReturnType<typeof tailorResume>;
  recordTailored: (userId: string, jobId: string, ai: "claude" | "chatgpt") => Promise<void>;
}

export interface JobStats {
  jobs: number;
  employers: number;
}

export interface PublicServices {
  listFeed: (userId: string | null, query: Record<string, string[] | undefined>) => Promise<FeedPage>; // userId's jobs left out
  loadStats: () => Promise<JobStats>;
  clientAddress: (c: Context<ApiEnv>) => string;
}

export type Services = SignedInServices & PublicServices;

// userId is set by the auth middleware from the verified token, and is the only user id a route may use.
export type ApiEnv = { Variables: { userId: string } };
