import { serve } from "@hono/node-server";
import { listYours } from "../jobBoards/feed/matchFeed.js";
import { toMatch } from "../jobBoards/feed/shared.js";
import { listApplied } from "../jobBoards/feed/appliedFeed.js";
import { listenForScoring } from "../matching/scoring/scoringEvents.js";
import { confirmProfile } from "../matching/profile/confirming/confirmProfile.js";
import { loadResumeStatus } from "../matching/profile/parsing/loadParsedResume.js";
import { uploadResume } from "../matching/profile/parsing/uploadResume.js";
import { API_BOSS_OPTIONS, PARSE_RESUME, SCORE_MATCHES } from "../worker/queues.js";
import { startBoss, stopOnSignals } from "../worker/boss.js";
import { isScoring, queueForUser, scoreIfStale } from "../worker/userJobs.js";
import { API_PREFIX, createApp, readCorsOrigins, type JobStats } from "./app.js";
import { readPublicKeys, userIdFromToken, clientAddressReader } from "./middleware.js";
import { listFeed } from "../jobBoards/feed/listFeed.js";
import { countActiveBoards, countJobs, loadJobKinds } from "../../../database/queries/feed.js";
import { countMatches, countMatchViews, loadMatchCards, setApplied } from "../../../database/queries/matches.js";
import { recordApply, recordJobsSeen } from "../../../database/queries/feedback.js";
import { newestUserJobFailed } from "../../../database/queries/pgboss.js";
import { loadProfile, areMatchesStale } from "../../../database/queries/profiles.js";
import type { ConfirmedProfile } from "../matching/profile/profileSchemas.js";
import { ScoringRelay } from "./scoringStream.js";

const corsOrigins = readCorsOrigins(process.env.CORS_ORIGINS);
// How many proxies in front of the API append to X-Forwarded-For, from TRUSTED_PROXY_HOPS (default 0, none).
const proxyHops = Number(process.env.TRUSTED_PROXY_HOPS?.trim() || 0);
if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 10) {
  throw new Error(`TRUSTED_PROXY_HOPS must be a whole number from 0 to 10, got "${process.env.TRUSTED_PROXY_HOPS}"`);
}
const port = Number(process.env.API_PORT?.trim() || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`API_PORT must be a port number from 1 to 65535, got "${process.env.API_PORT}"`);
}
const boss = await startBoss(API_BOSS_OPTIONS);
// The worker's scoring runs, heard on their own connection, for GET /jobs/stream.
const scoringRuns = new ScoringRelay();
const scoringListener = listenForScoring((event) => scoringRuns.handle(event));

// Read at startup, so a missing or unusable SUPABASE_JWT_KEYS stops the API straight away.
const jwtKeys = readPublicKeys();
// How it works: the open jobs read each night and the employer boards they come from, counted once a day; and the work
// modes and employment types the job filters offer.
let cachedStats: { at: number; stats: Promise<JobStats> } | null = null;
const app = createApp(
  {
    userIdFromToken: (token) => userIdFromToken(token, jwtKeys),
    loadResumeStatus,
    uploadResume: (userId, bytes) => uploadResume((data) => queueForUser(boss, PARSE_RESUME, data), userId, bytes),
    confirmProfile: (userId, body) =>
      confirmProfile(
        {
          queue: (id) => queueForUser(boss, SCORE_MATCHES, { userId: id }),
          lastRunFailed: (id) => newestUserJobFailed(boss.getDb(), SCORE_MATCHES, id),
        },
        userId,
        body,
      ),
    listYours,
    listApplied,
    setApplied: (userId, jobId, applied) => setApplied(userId, jobId, applied ? new Date().toISOString() : null),
    topUpYours: (userId) => queueForUser(boss, SCORE_MATCHES, { userId }),
    feedback: { seen: recordJobsSeen, applied: recordApply },
    // Opening the app: a user whose matches are stale gets a scoring run, which the page follows (GET /jobs/stream).
    loadProfile: async (userId) => {
      const [savedProfile, matches, scoring] = await Promise.all([
        loadProfile(userId),
        countMatches(userId),
        scoreIfStale(boss, userId, areMatchesStale),
      ]);
      // A profile is confirmed once it has a level and roles: uploading a resume first makes it without them.
      const profile = savedProfile as ConfirmedProfile | null;
      return { profile: profile?.level && profile.wanted_roles.length > 0 ? profile : null, matches, scoring };
    },
    scoring: {
      runs: scoringRuns,
      isScoring: (userId) => isScoring(boss, userId),
      lastRunFailed: (userId) => newestUserJobFailed(boss.getDb(), SCORE_MATCHES, userId),
      matchCards: async (userId, jobIds) => (await loadMatchCards(userId, jobIds)).map(toMatch),
      countMatchViews,
    },
    listFeed,
    loadStats: () => {
      if (!cachedStats || Date.now() - cachedStats.at > 24 * 60 * 60 * 1000) {
        const counted = Promise.all([countJobs(), countActiveBoards(), loadJobKinds()]).then(([jobs, employers, kinds]) => ({
          jobs,
          employers,
          ...kinds,
        }));
        counted.catch(() => {
          cachedStats = null;
        });
        cachedStats = { at: Date.now(), stats: counted };
      }
      return cachedStats.stats;
    },
    clientAddress: clientAddressReader(proxyHops),
  },
  { corsOrigins },
);

const server = serve({ fetch: app.fetch, port }, () => console.log(`API listening on http://localhost:${port}${API_PREFIX}`));

stopOnSignals(boss, "the API", {
  before: () => {
    server.close();
    return scoringListener.stop();
  },
});
