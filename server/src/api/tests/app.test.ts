import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { loadMatchRows } from "../../../../database/queries/matches.js";
import { listApplied } from "../../jobBoards/feed/appliedFeed.js";
import { listYours } from "../../jobBoards/feed/matchFeed.js";
import type { ResumeStatus } from "../../resumes/resumes.js";
import { uploadResume } from "../../resumes/uploadResume.js";
import { createApp, readCorsOrigins, type SignedInServices, type PublicServices } from "../app.js";
import { clientAddressReader } from "../middleware.js";

const TOKENS: Record<string, string> = { "alice-token": "alice", "bob-token": "bob" };
const RESUMES: Record<string, ResumeStatus> = {
  alice: { resumeId: "r-alice", status: "ready", profile: null, fileName: "Alice Resume.pdf" },
  bob: { resumeId: "r-bob", status: "failed", profile: null, fileName: null },
};

function app(overrides: Partial<SignedInServices & PublicServices> = {}, options: Parameters<typeof createApp>[1] = {}) {
  return createApp(
    {
      userIdFromToken: async (token) => TOKENS[token] ?? null,
      loadResumeStatus: async (userId) => RESUMES[userId] ?? null,
      uploadResume: async () => ({ ok: true, resumeId: "r-new", status: "parsing" }),
      confirmProfile: async () => ({ ok: true, errors: [] }),
      listYours: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
      listApplied: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
      setApplied: async () => undefined,
      topUpYours: async () => {},
      feedback: { seen: async () => 0, applied: async () => {} },
      loadProfile: async () => ({ profile: null, matches: 0, scoring: false }),
      scoring: {
        runs: { current: () => null, subscribe: () => () => {} },
        isScoring: async () => false,
        lastRunFailed: async () => false,
        matchCards: async () => [],
        countMatchViews: async () => ({ yours: 0, more: 0, applied: 0 }),
      },
      listFeed: async () => ({ ok: true, jobs: [], nextCursor: null, total: 0 }),
      loadStats: async () => ({ jobs: 3, employers: 2, workModes: [], employmentTypes: [] }),
      clientAddress: clientAddressReader(2),
      ...overrides,
    },
    options,
  );
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe("API auth", () => {
  for (const [method, path] of [
    ["GET", "/api/resume"],
    ["POST", "/api/resume"],
    ["POST", "/api/profile/confirm"],
    ["GET", "/api/jobs/yours"],
    ["GET", "/api/jobs/applied"],
  ] as const) {
    it(`rejects ${method} ${path} without a token`, async () => {
      const res = await app().request(path, { method });
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: "Sign in to continue." });
    });

    it(`rejects ${method} ${path} with an invalid token`, async () => {
      const res = await app().request(path, { method, headers: auth("forged") });
      assert.equal(res.status, 401);
    });
  }

  it("serves nothing outside /api", async () => {
    const res = await app().request("/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "Not found." });
  });
});

describe("GET /api/resume", () => {
  it("returns the signed-in user's resume", async () => {
    const res = await app().request("/api/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { resumeId: "r-alice", status: "ready", profile: null, fileName: "Alice Resume.pdf" });
  });

  it("can't read another user's resume", async () => {
    // Alice names Bob every way a client could; only her token decides whose resume is read.
    const asked: string[] = [];
    const res = await app({
      loadResumeStatus: async (userId) => {
        asked.push(userId);
        return RESUMES[userId] ?? null;
      },
    }).request("/api/resume?userId=bob&user_id=bob", {
      headers: { ...auth("alice-token"), "x-user-id": "bob" },
    });
    assert.deepEqual(asked, ["alice"]);
    assert.equal(((await res.json()) as { resumeId: string }).resumeId, "r-alice");
  });

  it("says a parse failed without saying why", async () => {
    const res = await app().request("/api/resume", { headers: auth("bob-token") });
    assert.deepEqual(await res.json(), { resumeId: "r-bob", status: "failed", fileName: null });
  });

  it("returns 404 when the user has no resume", async () => {
    const res = await app({ loadResumeStatus: async () => null }).request("/api/resume", {
      headers: auth("alice-token"),
    });
    assert.equal(res.status, 404);
  });

  it("hides internal errors", async () => {
    const res = await app({
      loadResumeStatus: async () => {
        throw new Error("connection string postgres://secret");
      },
    }).request("/api/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), /secret|at /);
  });
});

function upload(deps: Partial<SignedInServices>, bytes: Uint8Array | string, name = "resume.pdf") {
  const form = new FormData();
  form.set("file", new File([bytes as BlobPart], name));
  return app(deps).request("/api/resume", { method: "POST", headers: auth("alice-token"), body: form });
}

describe("POST /api/resume", () => {
  // The real uploadResume: an unusable file is rejected before it touches storage, the database or pg-boss.
  const realUpload: Partial<SignedInServices> = {
    uploadResume: (userId, bytes, fileName) => uploadResume(undefined as never, userId, bytes, fileName),
  };

  it("rejects a file that isn't a PDF or .docx, whatever its name says", async () => {
    const res = await upload(realUpload, "just some text", "resume.pdf");
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "Please upload a PDF or Word (.docx) file." });
  });

  it("rejects an oversized file", async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(new TextEncoder().encode("%PDF-1.7"));
    const res = await upload(realUpload, big);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "The file is larger than 10 MB." });
  });

  it("rejects a body far over the limit before reading it all", async () => {
    let called = false;
    const res = await upload(
      {
        uploadResume: async () => {
          called = true;
          return { ok: true, resumeId: "r", status: "parsing" };
        },
      },
      new Uint8Array(11 * 1024 * 1024),
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "The file is larger than 10 MB." });
    assert.equal(called, false);
  });

  it("rejects a request without a file", async () => {
    const res = await app().request("/api/resume", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /"file" field/);
  });

  it("uploads for the token's user and returns the resume's status", async () => {
    const calls: [string, number][] = [];
    const res = await upload(
      {
        uploadResume: async (userId, bytes) => {
          calls.push([userId, bytes.byteLength]);
          return { ok: true, resumeId: "r-1", status: "ready" };
        },
      },
      "%PDF-1.7 resume",
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { resumeId: "r-1", status: "ready" });
    assert.deepEqual(calls, [["alice", 15]]);
  });
});

describe("POST /api/profile/confirm", () => {
  it("returns 400 with the validation message for invalid input", async () => {
    const { confirmProfile } = await import("../../resumes/confirmProfile.js");
    const res = await app({
      // The real validation runs first and returns before touching the database.
      confirmProfile: (userId, body) => confirmProfile(undefined as never, userId, body),
    }).request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ wanted_roles: ["Nurse"], level: "boss" }),
    });
    assert.equal(res.status, 400);
    const { error } = (await res.json()) as { error: string };
    assert.match(error, /level must be one of/);
  });

  it("returns 400 for a body that isn't JSON", async () => {
    const res = await app().request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{not json",
    });
    assert.equal(res.status, 400);
  });

  it("confirms for the token's user and returns the result", async () => {
    const calls: [string, unknown][] = [];
    const body = { wanted_roles: ["Nurse"], level: "mid", userId: "bob" };
    const res = await app({
      confirmProfile: async (userId, input) => {
        calls.push([userId, input]);
        return { ok: true, errors: [] };
      },
    }).request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, unmappedRoles: [], errors: [] });
    assert.equal(calls[0]![0], "alice");
  });

  it("rejects an oversized body", async () => {
    const res = await app().request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ wanted_roles: ["x".repeat(70_000)] }),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "The request body is too large." });
  });

  it("doesn't pass on internal error details", async () => {
    const res = await app({
      confirmProfile: async () => ({
        ok: true,
        errors: ['Gemini batch 1: Gemini returned HTTP 503: {"error":"internal"}', "saving Gemini titles failed: relation x"],
      }),
    }).request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{}",
    });
    const body = (await res.json()) as { errors: string[] };
    assert.equal(body.errors.length, 1);
    assert.doesNotMatch(body.errors[0]!, /Gemini|HTTP|relation/);
  });
});

// Both users' matches in one table, as in job_matches; the fakes filter by user as loadMatchRows and appliedRoute do.
const row = (user: string, job: string, score: number, appliedAt: string | null = null) => ({
  user,
  job_id: `00000000-0000-4000-8000-00000000000${job}`,
  title: `${user} job ${job}`,
  company: "Acme",
  city: "Sydney",
  state: "New South Wales",
  apply_url: null,
  match_score: score,
  applied_at: appliedAt,
  work_mode: "hybrid",
  employment_type: "graduate",
  posted_at: "2026-11-28T00:00:00+00:00",
  pay: job === "1" ? "$40/hr" : null,
});
const fresh = () => [
  row("alice", "1", 90),
  row("bob", "2", 99),
  row("alice", "3", 80),
  row("bob", "4", 70),
  row("alice", "5", 60),
  row("alice", "6", 95, "2026-12-01T00:00:00+00:00"),
  row("alice", "7", 50, "2026-12-02T00:00:00+00:00"),
];
let table = fresh();
const asked: string[] = [];
const load: typeof loadMatchRows = async ({ userId, view, limit, after }) => {
  asked.push(userId);
  const mine = table.filter((r) => r.user === userId && (view === "applied") === (r.applied_at !== null));
  if (view === "applied")
    return mine
      .filter((r) => !after || r.applied_at! < after[0])
      .sort((x, y) => y.applied_at!.localeCompare(x.applied_at!))
      .slice(0, limit);
  return mine
    .filter((r) => !after || r.match_score < Number(after[0]))
    .sort((x, y) => y.match_score - x.match_score)
    .slice(0, limit);
};
const counts = async (userId: string) => ({
  yours: table.filter((r) => r.user === userId && r.applied_at === null).length,
  more: 0, // the feed's jobs not graded for the user, which this table doesn't hold
  applied: table.filter((r) => r.user === userId && r.applied_at !== null).length,
});
const setApplied = async (userId: string, jobId: string, applied: boolean) => {
  const match = table.find((r) => r.user === userId && r.job_id === jobId);
  if (!match) return undefined;
  match.applied_at = applied ? "2026-12-04T00:00:00+00:00" : null;
  return match.applied_at;
};
const matchesApp = () =>
  app({
    listYours: (userId, query) => listYours(userId, query, load, counts),
    listApplied: (userId, query) => listApplied(userId, query, load, counts),
    setApplied,
  });
type Page = {
  matches: { title: string; appliedAt: string | null }[];
  nextCursor: string | null;
  counts: { yours: number; more: number; applied: number };
};
const get = async (path: string, token = "alice-token") =>
  (await (await matchesApp().request(path, { headers: auth(token) })).json()) as Page;

const cursor = (value: unknown) => `cursor=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
// Alice's 31 matches, one more than a page: job 0 scores 90 and was applied to first (when applied), job 30 last.
const pageAndOne = (applied: boolean) =>
  Array.from({ length: 31 }, (_, i) => ({
    ...row("alice", "1", 90 - i, applied ? new Date(Date.UTC(2026, 11, 1, i)).toISOString() : null),
    job_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: `alice job ${i}`,
  }));

describe("GET /api/jobs/yours and /applied", () => {
  it("never returns another user's matches, however the request names them", async () => {
    table = fresh();
    asked.length = 0;
    const res = await matchesApp().request("/api/jobs/yours?userId=bob&user_id=bob", {
      headers: { ...auth("alice-token"), "x-user-id": "bob" },
    });
    assert.equal(res.status, 200);
    const page = (await res.json()) as Page;
    assert.deepEqual(
      page.matches.map((m) => m.title),
      ["alice job 1", "alice job 3", "alice job 5"],
    );
    assert.deepEqual(asked, ["alice"]);
  });

  it("lists Yours best score first, with both views' counts", async () => {
    table = fresh();
    const page = await get("/api/jobs/yours");
    assert.deepEqual(
      page.matches.map((m) => [m.title, m.appliedAt]),
      [
        ["alice job 1", null],
        ["alice job 3", null],
        ["alice job 5", null],
      ],
    );
    assert.deepEqual(page.counts, { yours: 3, more: 0, applied: 2 });
  });

  it("lists every graded match in Yours whatever its score", async () => {
    table = [...fresh(), row("alice", "8", 59), row("alice", "9", 30)];
    const yours = await get("/api/jobs/yours");
    assert.deepEqual(
      yours.matches.map((m) => m.title),
      ["alice job 1", "alice job 3", "alice job 5", "alice job 8", "alice job 9"],
    );
    assert.deepEqual(yours.counts, { yours: 5, more: 0, applied: 2 });
  });

  it("lists applied matches most recently applied first, and pages them", async () => {
    table = fresh();
    assert.deepEqual(
      (await get("/api/jobs/applied")).matches.map((m) => [m.title, m.appliedAt]),
      [
        ["alice job 7", "2026-12-02T00:00:00+00:00"],
        ["alice job 6", "2026-12-01T00:00:00+00:00"],
      ],
    );
    table = pageAndOne(true);
    const first = await get("/api/jobs/applied");
    assert.equal(first.matches.length, 30);
    assert.equal(first.matches[0]!.title, "alice job 30");
    assert.deepEqual(first.counts, { yours: 0, more: 0, applied: 31 });
    const second = await get(`/api/jobs/applied?cursor=${first.nextCursor}`);
    assert.deepEqual(
      second.matches.map((m) => m.title),
      ["alice job 0"],
    );
    assert.equal(second.nextCursor, null);
  });

  it("pages with the cursor, still only the user's own", async () => {
    table = [...pageAndOne(false), row("bob", "2", 99)];
    const first = await get("/api/jobs/yours");
    assert.equal(first.matches.length, 30);
    assert.equal(first.matches[0]!.title, "alice job 0");
    assert.ok(first.nextCursor);
    const second = await get(`/api/jobs/yours?cursor=${first.nextCursor}`);
    assert.deepEqual(
      second.matches.map((m) => m.title),
      ["alice job 30"],
    );
    assert.equal(second.nextCursor, null);
  });

  it("marks a match applied, moving it to the applied view, and moves it back on undo", async () => {
    table = fresh();
    const job = "00000000-0000-4000-8000-000000000003";
    const res = await matchesApp().request(`/api/jobs/${job}/applied`, { method: "POST", headers: auth("alice-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { jobId: job, appliedAt: "2026-12-04T00:00:00+00:00" });
    let open = await get("/api/jobs/yours");
    assert.deepEqual(
      open.matches.map((m) => m.title),
      ["alice job 1", "alice job 5"],
    );
    assert.deepEqual(open.counts, { yours: 2, more: 0, applied: 3 });
    assert.equal((await get("/api/jobs/applied")).matches[0]!.title, "alice job 3");

    const undo = await matchesApp().request(`/api/jobs/${job}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.equal(undo.status, 200);
    assert.deepEqual(await undo.json(), { jobId: job, appliedAt: null });
    open = await get("/api/jobs/yours");
    assert.deepEqual(open.counts, { yours: 3, more: 0, applied: 2 });
  });

  it("won't let another user mark or unmark your match", async () => {
    table = fresh();
    const alices = "00000000-0000-4000-8000-000000000001";
    for (const method of ["POST", "DELETE"]) {
      const res = await matchesApp().request(`/api/jobs/${alices}/applied`, { method, headers: auth("bob-token") });
      assert.equal(res.status, 404);
    }
    assert.equal(table.find((r) => r.job_id === alices)!.applied_at, null);
    const applied = "00000000-0000-4000-8000-000000000006";
    await matchesApp().request(`/api/jobs/${applied}/applied`, { method: "DELETE", headers: auth("bob-token") });
    assert.notEqual(table.find((r) => r.job_id === applied)!.applied_at, null);
  });

  it("needs a job id to mark a match", async () => {
    const bad = await matchesApp().request("/api/jobs/not-a-job/applied", { method: "POST", headers: auth("alice-token") });
    assert.equal(bad.status, 400);
  });

  it("returns camelCase fields", async () => {
    table = fresh();
    const page = (await (await matchesApp().request("/api/jobs/yours", { headers: auth("bob-token") })).json()) as {
      matches: Record<string, unknown>[];
    };
    assert.deepEqual(Object.keys(page.matches[0]!).sort(), [
      "appliedAt",
      "applyUrl",
      "company",
      "employmentType",
      "jobId",
      "location",
      "matchScore",
      "pay",
      "postedAt",
      "title",
      "workMode",
    ]);
  });

  it("gives each match one location to show, null when the job has none", async () => {
    const placed = { ...row("carol", "1", 90), city: "Cairns", state: "Queensland" };
    const unplaced = { ...row("carol", "2", 80), city: null, state: null };
    const blank = { ...row("carol", "3", 70), city: " ", state: "" };
    const res = await app({
      listYours: (userId, query) => listYours(userId, query, async () => [placed, unplaced, blank], counts),
    }).request("/api/jobs/yours", { headers: auth("alice-token") });
    const page = (await res.json()) as { matches: { location: string | null }[] };
    assert.deepEqual(
      page.matches.map((m) => m.location),
      ["Cairns QLD", null, null],
    );
  });

  const job = "00000000-0000-4000-8000-000000000001";
  for (const path of [
    "yours?cursor=nope",
    "applied?cursor=nope",
    // Forged cursors: a score past 100, a job that isn't a uuid, a row with a field too many.
    `yours?${cursor([999999, job])}`,
    `yours?${cursor([50, "1"])}`,
    `yours?${cursor([50, "2026-11-30T00:00:00+00:00", job])}`,
    // A cursor from the other tab.
    `yours?${cursor(["2026-11-30T00:00:00+00:00", job])}`,
    `applied?${cursor([50, job])}`,
    // Applied cursors' dates that aren't ISO 8601.
    `applied?${cursor(["1", job])}`,
    `applied?${cursor(["Tue Dec 01 2026", job])}`,
  ]) {
    it(`returns 400 for ${path}`, async () => {
      const res = await matchesApp().request(`/api/jobs/${path}`, { headers: auth("alice-token") });
      assert.equal(res.status, 400);
      assert.ok(((await res.json()) as { error: string }).error);
    });
  }
});

function listJobs(api: ReturnType<typeof app>, address: string) {
  return api.request("/api/jobs/more", { headers: { "x-forwarded-for": `${address}, 10.0.0.1` } });
}

describe("public routes", () => {
  it("serve the job list and stats without a token", async () => {
    const api = app();
    assert.equal((await api.request("/api/jobs/more")).status, 200);
    assert.equal((await api.request("/api/stats")).status, 200);
  });

  it("passes the query to the job list and returns its page", async () => {
    let seen: Record<string, string[] | undefined> = {};
    const res = await app({
      listFeed: async (query) => {
        seen = { ...query };
        return { ok: true as const, jobs: [], nextCursor: "next", total: 9 };
      },
    }).request("/api/jobs/more?q=react&limit=5");
    assert.deepEqual(await res.json(), { jobs: [], nextCursor: "next", total: 9 });
    assert.deepEqual(seen, { q: ["react"], limit: ["5"] });
  });

  it("gzips a large answer for a browser that takes gzip", async () => {
    const jobs = Array.from({ length: 30 }, (_, i) => ({ jobId: String(i), title: "Graduate Software Engineer" }));
    const api = app({ listFeed: async () => ({ ok: true, jobs, nextCursor: null, total: 30 }) as never });
    const zipped = await api.request("/api/jobs/more", { headers: { "accept-encoding": "gzip" } });
    assert.equal(zipped.headers.get("content-encoding"), "gzip");
    assert.match(zipped.headers.get("vary") ?? "", /accept-encoding/i);
    const text = await new Response(zipped.body!.pipeThrough(new DecompressionStream("gzip"))).text();
    assert.equal(JSON.parse(text).jobs.length, 30);
    assert.equal((await api.request("/api/jobs/more")).headers.get("content-encoding"), null);
  });

  it("answers a bad job list query with 400", async () => {
    const res = await app({ listFeed: async () => ({ ok: false, reason: "limit must be at most 100." }) }).request(
      "/api/jobs/more?limit=101",
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "limit must be at most 100." });
  });

  it("limits job list requests per address, so one address can't use up another's", async () => {
    const api = app();
    for (let i = 0; i < 120; i++) assert.equal((await listJobs(api, "1.1.1.1")).status, 200);
    const limited = await listJobs(api, "1.1.1.1");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.equal((await listJobs(api, "2.2.2.2")).status, 200);
  });
});

describe("GET /profile", () => {
  it("returns the signed-in user's saved profile, match count and whether scoring is running", async () => {
    const seen: string[] = [];
    const res = await app({
      loadProfile: async (userId) => {
        seen.push(userId);
        return {
          profile: { wanted_roles: ["Electrician"], level: "mid" as const },
          matches: 4,
          scoring: true,
        };
      },
    }).request("/api/profile", { headers: auth("bob-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      profile: { wanted_roles: ["Electrician"], level: "mid" },
      matches: 4,
      scoring: true,
    });
    assert.deepEqual(seen, ["bob"]);
  });
});

describe("GET /jobs/applied filters", () => {
  it("passes the filters in the query on with the user's id", async () => {
    let seen: unknown[] = [];
    await app({
      listApplied: async (userId, query) => {
        seen = [userId, { ...query }];
        return { ok: true as const, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } };
      },
    }).request("/api/jobs/applied?q=react", { headers: auth("alice-token") });
    assert.deepEqual(seen, ["alice", { q: ["react"] }]);
  });
});

function preflight(api: ReturnType<typeof app>, origin: string) {
  return api.request("/api/jobs/yours", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
  });
}

describe("hardening", () => {
  it("sends security headers on every response", async () => {
    for (const path of ["/api/jobs/more", "/api/profile", "/nowhere"]) {
      const res = await app().request(path);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
      assert.ok(res.headers.get("strict-transport-security"));
      assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    }
  });

  it("allows only the configured origins to call it from another origin", async () => {
    const api = app({}, { corsOrigins: ["https://applyahead.example"] });
    const allowed = await preflight(api, "https://applyahead.example");
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://applyahead.example");
    assert.match(allowed.headers.get("access-control-allow-headers") ?? "", /Authorization/i);
    assert.equal((await preflight(api, "https://evil.example")).headers.get("access-control-allow-origin"), null);
    const list = await api.request("/api/jobs/more", { headers: { origin: "https://applyahead.example" } });
    assert.equal(list.headers.get("access-control-allow-origin"), "https://applyahead.example");
  });

  it("sends no CORS headers when no origins are configured", async () => {
    const res = await app().request("/api/jobs/more", { headers: { origin: "https://applyahead.example" } });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  });

  it("reads CORS_ORIGINS and rejects anything that isn't an origin", () => {
    assert.deepEqual(readCorsOrigins(undefined), []);
    assert.deepEqual(readCorsOrigins(" https://a.example/, https://b.example "), ["https://a.example", "https://b.example"]);
    assert.throws(() => readCorsOrigins("a.example"), /CORS_ORIGINS/);
    assert.throws(() => readCorsOrigins("https://a.example/app"), /CORS_ORIGINS/);
  });

  it("limits the signed-in reads that the app polls", async () => {
    for (const path of ["/api/jobs/yours", "/api/profile", "/api/resume"]) {
      const api = app();
      for (let i = 0; i < 120; i++) assert.equal((await api.request(path, { headers: auth("alice-token") })).status, 200, path);
      const limited = await api.request(path, { headers: auth("alice-token") });
      assert.equal(limited.status, 429, path);
      assert.ok(Number(limited.headers.get("retry-after")) > 0);
    }
  });

  it("limits requests per address before checking tokens", async () => {
    let checked = 0;
    const api = app({
      userIdFromToken: async () => {
        checked++;
        return null;
      },
    });
    const junk = { authorization: "Bearer junk", "x-forwarded-for": "6.6.6.6, 10.0.0.1" };
    for (let i = 0; i < 600; i++) assert.equal((await api.request("/api/profile", { headers: junk })).status, 401);
    assert.equal((await api.request("/api/profile", { headers: junk })).status, 429);
    assert.equal(checked, 600);
  });
});

describe("GET /api/jobs/more", () => {
  it("lists every job and its total for a visitor, and for a signed-in user the jobs not matched to them and every tab's counts", async () => {
    const seen: [string | null, Record<string, string[] | undefined>][] = [];
    const counts = { yours: 1, more: 2, applied: 3 };
    const api = app({
      listFeed: async (query, userId) => {
        seen.push([userId, { ...query }]);
        return userId ? { ok: true, jobs: [], nextCursor: "next", counts } : { ok: true, jobs: [], nextCursor: "next", total: 9 };
      },
    });
    assert.deepEqual(await (await api.request("/api/jobs/more?q=nurse")).json(), { jobs: [], nextCursor: "next", total: 9 });
    const res = await api.request("/api/jobs/more?q=nurse", { headers: auth("bob-token") });
    assert.deepEqual(await res.json(), { jobs: [], nextCursor: "next", counts });
    assert.deepEqual(seen, [
      [null, { q: ["nurse"] }],
      ["bob", { q: ["nurse"] }],
    ]);
  });

  it("refuses a token that isn't valid rather than treating its user as a visitor", async () => {
    const res = await app().request("/api/jobs/more", { headers: auth("junk") });
    assert.equal(res.status, 401);
  });
});

function recorder() {
  const outcomes: [string, string][] = [];
  const seen: [string, string[]][] = [];
  const feedback = {
    seen: async (userId: string, jobIds: string[]) => (seen.push([userId, jobIds]), jobIds.length),
    applied: async (userId: string, jobId: string) => void outcomes.push([userId, jobId]),
  };
  return { outcomes, seen, feedback };
}

function postSeen(feedback: SignedInServices["feedback"], body: unknown) {
  return app({ feedback }).request("/api/jobs/seen", {
    method: "POST",
    headers: { ...auth("alice-token"), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("feedback for retraining", () => {
  const JOB = "00000000-0000-4000-8000-000000000001";

  it("records an Apply for the signed-in user, and nothing for Undo or Move back", async () => {
    const { outcomes, feedback } = recorder();
    const api = app({ setApplied: async (_, __, applied) => (applied ? "2026-12-05T00:00:00Z" : null), feedback });
    await api.request(`/api/jobs/${JOB}/applied`, { method: "POST", headers: auth("alice-token") });
    await api.request(`/api/jobs/${JOB}/applied`, { method: "DELETE", headers: { ...auth("alice-token"), "x-user-id": "bob" } });
    assert.deepEqual(outcomes, [["alice", JOB]]);
  });

  it("tops Yours up after Apply, Undo and Move back by queueing a scoring run for the signed-in user", async () => {
    const queued: string[] = [];
    const api = app({
      setApplied: async (_, __, applied) => (applied ? "2026-12-05T00:00:00Z" : null),
      topUpYours: async (userId) => void queued.push(userId),
    });
    await api.request(`/api/jobs/${JOB}/applied`, { method: "POST", headers: auth("alice-token") });
    await api.request(`/api/jobs/${JOB}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.deepEqual(queued, ["alice", "alice"]);
  });

  it("queues no top-up and records nothing for a job that isn't open", async () => {
    const queued: string[] = [];
    const { outcomes, feedback } = recorder();
    await app({ setApplied: async () => undefined, topUpYours: async (userId) => void queued.push(userId), feedback }).request(
      `/api/jobs/${JOB}/applied`,
      { method: "POST", headers: auth("alice-token") },
    );
    assert.deepEqual([queued, outcomes], [[], []]);
  });

  it("never fails the move when recording the apply fails", async () => {
    const failing = {
      seen: async () => 0,
      applied: async () => {
        throw new Error("db down");
      },
    };
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const res = await app({ setApplied: async () => "2026-12-05T00:00:00Z", feedback: failing }).request(`/api/jobs/${JOB}/applied`, {
        method: "POST",
        headers: auth("alice-token"),
      });
      assert.equal(res.status, 200);
      assert.equal(errors.length, 1);
    } finally {
      console.error = log;
    }
  });

  it("takes seen jobs in one batch for the signed-in user, each id once", async () => {
    const { seen, feedback } = recorder();
    const other = "00000000-0000-4000-8000-000000000002";
    const res = await postSeen(feedback, { jobIds: [JOB, other, JOB], userId: "bob" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { recorded: 2 });
    assert.deepEqual(seen, [["alice", [JOB, other]]]);
  });

  it("refuses a seen batch with bad ids, or of more than 50", async () => {
    const { seen, feedback } = recorder();
    assert.equal((await postSeen(feedback, { jobIds: [] })).status, 400);
    assert.equal((await postSeen(feedback, { jobIds: ["not-a-job"] })).status, 400);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    assert.equal((await postSeen(feedback, { jobIds: many })).status, 400);
    assert.deepEqual(seen, []);
  });
});
