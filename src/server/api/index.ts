import { serve } from "@hono/node-server";
import { clearApplied, setApplied } from "../../database/queries/jobBoards/feed/apply.js";
import { loadStats } from "../../database/queries/jobBoards/feed/feed.js";
import { countMatches } from "../../database/queries/jobBoards/feed/matches.js";
import { areMatchesStale, loadProfile } from "../../database/queries/matching/profile/profiles.js";
import { recordJobsSeen } from "../../database/queries/matching/training/feedback.js";
import { recordTailored } from "../../database/queries/tailor/tailor.js";
import { listApplied } from "../jobBoards/feed/appliedFeed.js";
import { listFeed } from "../jobBoards/feed/listFeed.js";
import { listYours } from "../jobBoards/feed/matchFeed.js";
import { scoreMatches } from "../matching/matching/scoreMatches.js";
import { confirmProfile } from "../matching/profile/confirming/confirmProfile.js";
import { loadResumeStatus } from "../matching/profile/parsing/loadParsedResume.js";
import { uploadResume } from "../matching/profile/parsing/uploadResume.js";
import { tailorResume } from "../tailor/tailor.js";
import { startBoss, stopOnSignals } from "../worker/boss.js";
import { API_BOSS_OPTIONS, PARSE_RESUME, PREPARE_MATCHES } from "../worker/queues.js";
import { queueForUser } from "../worker/userJobs.js";
import { createApp, readCorsOrigins } from "./app.js";
import { clientAddressReader, readPublicKeys, userIdFromToken } from "./middleware.js";

// 1. SETTINGS
const port = Number(process.env.API_PORT || 3001);
// just becuasre the platform i host prod on uses that unified proxy, i need to enforce per user rate limits by backtracking using proxy hops
const proxyHops = Number(process.env.TRUSTED_PROXY_HOPS || 0); // how many proxies sit in front of the API
const corsOrigins = readCorsOrigins(process.env.CORS_ORIGINS); // https://applyahead.com.au
const jwtKeys = readPublicKeys(); // for checking sign-in tokens to see if they were stamped with supabase's private key

// 2. QUEUES & WORKER FUNCTIONS: slow work is handed to the worker
const boss = await startBoss(API_BOSS_OPTIONS);
const queueParseResume = (userId: string) => queueForUser(boss, PARSE_RESUME, userId);
const queuePrepareMatches = (userId: string) => queueForUser(boss, PREPARE_MATCHES, userId);

// 3. THE API: the functions its routes call | CALLS CREATEAPP() from app.ts where it was defiend
const app = createApp(
  {
    // Every request
    userIdFromToken: (token) => userIdFromToken(token, jwtKeys),
    clientAddress: clientAddressReader(proxyHops),

    // Public
    listFeed,
    loadStats,

    // Resume
    loadResumeStatus,
    uploadResume: (userId, bytes) => uploadResume(queueParseResume, userId, bytes),

    // Profile
    loadProfile: async (userId) => {
      if (await areMatchesStale(userId)) await scoreMatches(userId);
      const [profile, matches] = await Promise.all([loadProfile(userId), countMatches(userId)]);
      return { profile, matches };
    },
    confirmProfile: (userId, body) => confirmProfile(queuePrepareMatches, userId, body),

    // Jobs
    listYours,
    listApplied,
    setApplied: (userId, jobId, applied) => (applied ? setApplied(userId, jobId) : clearApplied(userId, jobId)),
    countYours: countMatches,
    topUpYours: scoreMatches,
    recordJobsSeen,
    areMatchesLoading: async (userId) => {
      const jobs = await boss.findJobs(PREPARE_MATCHES, { key: `user:${userId}` });
      return ["created", "retry", "active"].includes(jobs.at(-1)?.state ?? "");
    },

    // Tailor
    tailor: tailorResume,
    recordTailored,
  },
  corsOrigins,
);

// 4. START, and stop cleanly on Ctrl+C or a deploy
const server = serve({ fetch: app.fetch, port });
stopOnSignals(boss, { before: () => server.close() });
