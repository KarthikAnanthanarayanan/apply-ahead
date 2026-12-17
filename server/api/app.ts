import { type Context, Hono } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { ConfirmResult } from "../matching/profile/confirming/confirmProfile.js";
import type { ResumeStatus } from "../matching/profile/parsing/loadParsedResume.js";
import { type UploadResult, FILE_TOO_LARGE, MAX_FILE_BYTES } from "../matching/profile/parsing/uploadResume.js";
import type { MatchPage } from "../jobBoards/feed/shared.js";
import type { FeedPage } from "../jobBoards/feed/listFeed.js";
import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";
import type { tailorResume } from "../tailor/tailor.js";
import { rateLimit, tokenClaims } from "./middleware.js";

// Everything the routes need, passed in so tests can run the app without Supabase or pg-boss.
export interface SignedInServices {
  userIdFromToken: (token: string) => Promise<string | null>; // null when the token isn't valid
  loadResumeStatus: (userId: string) => Promise<ResumeStatus | null>;
  uploadResume: (userId: string, bytes: Uint8Array) => Promise<UploadResult>;
  confirmProfile: (userId: string, body: unknown) => Promise<ConfirmResult>;
  listYours: (userId: string, query: Record<string, string[] | undefined>) => Promise<MatchPage>;
  listApplied: (userId: string, query: Record<string, string[] | undefined>) => Promise<MatchPage>;
  // The applied_at after the change (null once moved back), or undefined when the job doesn't exist.
  setApplied: (userId: string, jobId: string, applied: boolean) => Promise<string | null | undefined>;
  // Scores the user again, so Yours is back to its size rule after a job leaves or rejoins it.
  topUpYours: (userId: string) => Promise<unknown>;
  // The job's score in Yours, or null when it's in More roles: where a job moved back from Applied has gone.
  yoursScore: (userId: string, jobId: string) => Promise<number | null>;
  // What the user does with the jobs they're shown (job_matches' feedback), for retraining the match model.
  feedback: {
    seen: (userId: string, jobIds: string[]) => Promise<number>; // the number recorded: those in the top 20 of Yours
    applied: (userId: string, jobId: string) => Promise<void>; // the best place the job reached in Yours
  };
  // matches: the jobs in Yours
  loadProfile: (userId: string) => Promise<{ profile: ConfirmedProfile | null; matches: number }>;
  // preparing: the user's prepare-matches job isn't finished; failed: their newest one failed on its last attempt.
  matchesPreparation: (userId: string) => Promise<{ preparing: boolean; failed: boolean }>;
  // Queues the user's failed prepare-matches job again: false when their newest one hasn't failed.
  prepareMatchesAgain: (userId: string) => Promise<boolean>;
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

// userId is set by the auth middleware from the verified token, and is the only user id a route may use.
export type ApiEnv = { Variables: { userId: string } };

export const API_PREFIX = "/api";

// The browser origins allowed to call the API from another origin, from CORS_ORIGINS: a comma-separated list such as
// "https://applyahead.com.au,https://www.applyahead.com.au". None when unset, so only same-origin pages can call it.
export function readCorsOrigins(corsOriginsSetting: string | undefined): string[] {
  const origins = (corsOriginsSetting ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const origin of origins) {
    if (URL.parse(origin)?.origin !== origin) {
      throw new Error(`CORS_ORIGINS must list origins such as https://example.com, got "${origin}"`);
    }
  }
  return origins;
}

export function createApp(
  services: SignedInServices & PublicServices,
  { corsOrigins = [] }: { corsOrigins?: string[] } = {},
): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const signedInRoutes = new Hono<ApiEnv>();

  // JSON shrinks about five times gzipped: the feed's first page is 14 KB, 3 KB sent.
  app.use(`${API_PREFIX}/*`, compress());
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      xFrameOptions: "DENY",
    }),
  );
  if (corsOrigins.length > 0) {
    app.use(
      `${API_PREFIX}/*`,
      cors({
        origin: corsOrigins,
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        allowHeaders: ["Authorization", "Content-Type"],
        exposeHeaders: ["Retry-After"],
        maxAge: 600,
      }),
    );
  }

  app.route(API_PREFIX, publicRoutes(services));

  // Every signed-in route checks its token with Supabase, so cap requests per address before that, valid token or not.
  signedInRoutes.use("*", rateLimit({ name: "API", limit: 600, windowMs: 60_000, key: (c) => services.clientAddress(c) }));
  signedInRoutes.use("*", async (c, next) => {
    const userId = await tokenUserId(c, services.userIdFromToken);
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    await next();
  });

  for (const routes of [resumeRoutes, profileRoutes, jobsRoutes, tailorRoutes]) signedInRoutes.route("/", routes(services));
  app.route(API_PREFIX, signedInRoutes);

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((_err, c) => {
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}

// Routes a visitor can call, registered before the signed-in ones so the token check doesn't run for them.
function publicRoutes(services: PublicServices & Pick<SignedInServices, "userIdFromToken" | "matchesPreparation">): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const feedRate = rateLimit({ name: "job list", limit: 120, windowMs: 60_000, key: (c) => services.clientAddress(c) });
  const statsRate = rateLimit({ name: "stats", limit: 60, windowMs: 60_000, key: (c) => services.clientAddress(c) });

  // More roles, newest posted first: every job for a visitor, the jobs not matched to them for a signed-in user.
  routes.get("/jobs/more", feedRate, async (c) => {
    const signedIn = c.req.header("authorization") !== undefined;
    const userId = signedIn ? await tokenUserId(c, services.userIdFromToken) : null;
    if (signedIn && !userId) return c.json({ error: "Sign in to continue." }, 401);
    const [page, preparation] = await Promise.all([
      services.listFeed(userId, c.req.queries()),
      userId ? services.matchesPreparation(userId) : {},
    ]);
    if (!page.ok) return c.json({ error: page.reason }, 400);
    const counted = "total" in page ? { total: page.total } : { counts: page.counts };
    return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, ...counted, ...preparation });
  });

  routes.get("/stats", statsRate, async (c) => c.json(await services.loadStats()));

  return routes;
}

// The user id of the request's bearer token, or null without a valid one.
async function tokenUserId(c: Context<ApiEnv>, userIdFromToken: SignedInServices["userIdFromToken"]): Promise<string | null> {
  const [scheme, token] = (c.req.header("authorization") ?? "").split(" ");
  return scheme.toLowerCase() === "bearer" && token ? await userIdFromToken(token) : null;
}

const UploadSchema = z.object({ file: z.instanceof(File) });

function resumeRoutes(services: SignedInServices): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  // gets the user's latest resume and how far its parsing has got; the frontend polls it while parsing. A failed parse
  // carries no reason: the page asks for the resume again, whatever went wrong.
  const statusRate = rateLimit({ name: "resume status", limit: 120, windowMs: 60_000 });
  routes.get("/resume", statusRate, async (c) => {
    const resume = await services.loadResumeStatus(c.get("userId"));
    if (!resume) return c.json({ error: "No resume uploaded yet." }, 404);
    return c.json({
      resumeId: resume.resumeId,
      status: resume.status,
      ...(resume.status === "ready" ? { profile: resume.profile } : {}),
    });
  });

  // Stops reading a body far past the size limit; uploadResume checks the file's own size and type.
  const uploadSizeLimit = bodyLimit({
    maxSize: MAX_FILE_BYTES + 64 * 1024, // and the form's boundaries and headers around the file
    onError: (c) => c.json({ error: FILE_TOO_LARGE }, 400),
  });

  // Each upload is stored and parsed by Gemini.
  const uploadRate = rateLimit({ name: "upload", limit: 10, windowMs: 60 * 60_000 });

  routes.post("/resume", uploadRate, uploadSizeLimit, async (c) => {
    const upload = UploadSchema.safeParse(await c.req.parseBody().catch(() => ({})));
    if (!upload.success) return c.json({ error: z.prettifyError(upload.error) }, 400);
    const bytes = new Uint8Array(await upload.data.file.arrayBuffer());
    const result = await services.uploadResume(c.get("userId"), bytes);
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json({ resumeId: result.resumeId, status: result.status });
  });

  return routes;
}

function profileRoutes(services: SignedInServices): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  const bodySizeLimit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "The request body is too large." }, 400) });
  // Each confirmation can embed new role summaries and the profile, and scores every open job.
  const confirmRate = rateLimit({ name: "confirm", limit: 20, windowMs: 60 * 60_000 });

  const readRate = rateLimit({ name: "profile", limit: 120, windowMs: 60_000 });
  routes.get("/profile", readRate, async (c) => c.json(await services.loadProfile(c.get("userId"))));

  routes.post("/profile/confirm", confirmRate, bodySizeLimit, async (c) => {
    const result = await services.confirmProfile(c.get("userId"), await c.req.json().catch(() => null));
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json({
      ok: true,
      unmappedRoles: [], // always empty: every role is matched by its summary
    });
  });

  // The feed's retry once preparing the user's matches has failed.
  routes.post("/profile/prepare", confirmRate, async (c) => {
    const queued = await services.prepareMatchesAgain(c.get("userId"));
    if (!queued) return c.json({ error: "Your matches aren't waiting to be prepared again." }, 409);
    return c.json({ ok: true });
  });

  return routes;
}

const MAX_SEEN_JOB_IDS = 50; // job ids in one POST /jobs/seen

const SeenSchema = z.object({ jobIds: z.array(z.uuid()).transform((ids) => ids.slice(0, MAX_SEEN_JOB_IDS)) });

// Marks the user's own match applied (POST) or moves it back to their open matches (DELETE).
const appliedRoute = (services: SignedInServices, applied: boolean) => async (c: Context<ApiEnv>) => {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  const userId = c.get("userId");
  const appliedAt = await services.setApplied(userId, parsedJobId.data, applied);
  if (appliedAt === undefined) return c.json({ error: "That job is no longer open." }, 404);
  // None of these failures fails the move.
  await services.topUpYours(userId).catch(() => {});
  if (applied) await services.feedback.applied(userId, parsedJobId.data).catch(() => {});
  // Moved back: its score in Yours once scored again, or null in More roles. Scoring again while it was in Applied can
  // give it a place in Yours or take it away, so the client can't tell where it went.
  const matchScore = applied ? undefined : await services.yoursScore(userId, parsedJobId.data).catch(() => undefined);
  return c.json({ jobId: parsedJobId.data, appliedAt, matchScore });
};

function jobsRoutes(services: SignedInServices): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  const listRate = rateLimit({ name: "match list", limit: 120, windowMs: 60_000 });
  // Yours: every match not applied to, best score first.
  routes.get("/jobs/yours", listRate, async (c) => {
    const userId = c.get("userId");
    const [page, preparation] = await Promise.all([services.listYours(userId, c.req.queries()), services.matchesPreparation(userId)]);
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts, ...preparation });
  });

  // Applied: the matches the user has applied to, most recently applied first.
  routes.get("/jobs/applied", listRate, async (c) => {
    const userId = c.get("userId");
    const [page, preparation] = await Promise.all([services.listApplied(userId, c.req.queries()), services.matchesPreparation(userId)]);
    if (!page.ok) return c.json({ error: page.reason }, 400);
    return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts, ...preparation });
  });

  const appliedRate = rateLimit({ name: "applied", limit: 120, windowMs: 60_000 });
  routes.post("/jobs/:jobId/applied", appliedRate, appliedRoute(services, true));
  routes.delete("/jobs/:jobId/applied", appliedRate, appliedRoute(services, false));

  // The jobs of Yours the user has just seen (in its top 20, at least half on screen for 800ms, each once a session),
  // sent in batches by the page.
  const seenRate = rateLimit({ name: "seen", limit: 30, windowMs: 60_000 });
  const seenSizeLimit = bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "The request body is too large." }, 400) });
  routes.post("/jobs/seen", seenRate, seenSizeLimit, async (c) => {
    const parsedBody = SeenSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsedBody.success) return c.json({ error: z.prettifyError(parsedBody.error) }, 400);
    const recorded = await services.feedback.seen(c.get("userId"), [...new Set(parsedBody.data.jobIds)]);
    return c.json({ recorded });
  });

  return routes;
}

function tailorRoutes(services: SignedInServices): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  // The prompt for the user's resume tailored to the job, ready to open in ChatGPT or Claude.
  const readRate = rateLimit({ name: "tailor", limit: 120, windowMs: 60_000 });
  routes.get("/tailor/:jobId", readRate, async (c) => {
    const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
    if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
    // The signed-in middleware has verified this token.
    const claims = tokenClaims((c.req.header("authorization") ?? "").split(" ")[1] ?? "");
    const tailored = await services.tailor(c.get("userId"), parsedJobId.data, claims);
    if (!tailored.ok && tailored.missing === "job") return c.json({ error: "That job is no longer open." }, 404);
    if (!tailored.ok) return c.json({ error: "Add your profile to tailor your resume." }, 409);
    return c.json({ prompt: tailored.prompt, links: tailored.links });
  });

  // The AI the user opened the job's prompt in: their lists show the job Tailored.
  routes.post("/tailor/:jobId/:ai", readRate, async (c) => {
    const parsed = z.object({ jobId: z.uuid(), ai: z.enum(["claude", "chatgpt"]) }).safeParse(c.req.param());
    if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400);
    await services.recordTailored(c.get("userId"), parsed.data.jobId, parsed.data.ai);
    return c.body(null, 204);
  });

  return routes;
}
