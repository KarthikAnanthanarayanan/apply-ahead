import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listApplied } from "../../jobBoards/feed/appliedFeed.js";
import { listYours } from "../../jobBoards/feed/matchFeed.js";
import type { ResumeStatus } from "../../matching/profile/parsing/loadParsedResume.js";
import { uploadResume } from "../../matching/profile/parsing/uploadResume.js";
import { createApp, readCorsOrigins, type SignedInServices, type PublicServices } from "../app.js";
import { clientAddressReader } from "../middleware.js";

const TOKENS: Record<string, string> = { "alice-token": "alice", "bob-token": "bob" };
const RESUMES: Record<string, ResumeStatus> = {
  alice: { resumeId: "r-alice", status: "ready", profile: null },
  bob: { resumeId: "r-bob", status: "failed", profile: null },
};

function app(overrides: Partial<SignedInServices & PublicServices> = {}, options: Parameters<typeof createApp>[1] = {}) {
  return createApp(
    {
      userIdFromToken: async (token) => TOKENS[token] ?? null,
      loadResumeStatus: async (userId) => RESUMES[userId] ?? null,
      uploadResume: async () => ({ ok: true, resumeId: "r-new", status: "parsing" }),
      confirmProfile: async () => ({ ok: true }),
      listYours: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
      listApplied: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
      setApplied: async () => undefined,
      topUpYours: async () => {},
      yoursScore: async () => null,
      feedback: { seen: async () => 0, applied: async () => {} },
      loadProfile: async () => ({ profile: null, matches: 0 }),
      matchesPreparation: async () => ({ preparing: false, failed: false }),
      prepareMatchesAgain: async () => false,
      tailor: async () => ({ ok: false, missing: "job" }),
      recordTailored: async () => {},
      listFeed: async () => ({ ok: true, jobs: [], nextCursor: null, total: 0 }),
      loadStats: async () => ({ jobs: 3, employers: 2 }),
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
    ["GET", "/api/tailor/7c9e6679-7425-40de-944b-e07fc1f90ae7"],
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
    assert.deepEqual(await res.json(), { resumeId: "r-alice", status: "ready", profile: null });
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
    assert.deepEqual(await res.json(), { resumeId: "r-bob", status: "failed" });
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
    uploadResume: (userId, bytes) => uploadResume(undefined as never, userId, bytes),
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
    assert.match(((await res.json()) as { error: string }).error, /expected File/);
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
    const { confirmProfile } = await import("../../matching/profile/confirming/confirmProfile.js");
    const res = await app({
      // The real validation runs first and returns before touching the database.
      confirmProfile: (userId, body) => confirmProfile(async () => {}, userId, body),
    }).request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ wanted_roles: ["Nurse"], level: "boss" }),
    });
    assert.equal(res.status, 400);
    const { error } = (await res.json()) as { error: string };
    assert.match(error, /Invalid option: expected one of "entry"\|"mid"\|"senior"/);
  });

  it("returns 400 for a body that isn't JSON", async () => {
    const { confirmProfile } = await import("../../matching/profile/confirming/confirmProfile.js");
    const res = await app({
      confirmProfile: (userId, body) => confirmProfile(async () => {}, userId, body),
    }).request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{not json",
    });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /expected object/);
  });

  it("confirms for the token's user and returns the result", async () => {
    const calls: [string, unknown][] = [];
    const body = { wanted_roles: ["Nurse"], level: "mid", userId: "bob" };
    const res = await app({
      confirmProfile: async (userId, input) => {
        calls.push([userId, input]);
        return { ok: true };
      },
    }).request("/api/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, unmappedRoles: [] });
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
});

describe("POST /api/profile/prepare", () => {
  it("queues the token's user's failed preparation again, and answers 409 when it hasn't failed", async () => {
    const asked: string[] = [];
    const api = app({ prepareMatchesAgain: async (userId) => (asked.push(userId), userId === "alice") });
    const res = await api.request("/api/profile/prepare", { method: "POST", headers: auth("alice-token") });
    assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
    assert.equal((await api.request("/api/profile/prepare", { method: "POST", headers: auth("bob-token") })).status, 409);
    assert.deepEqual(asked, ["alice", "bob"]);
  });
});

const cursor = (value: unknown) => `cursor=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;

describe("GET /api/jobs/yours and /applied", () => {
  it("lists only the token's user's matches, however the request names another", async () => {
    const asked: string[] = [];
    const counts = { yours: 1, more: 2, applied: 3 };
    const page = { ok: true as const, matches: [], nextCursor: null, counts };
    const api = app({
      listYours: async (userId) => (asked.push(userId), page),
      listApplied: async (userId) => (asked.push(userId), page),
    });
    for (const tab of ["yours", "applied"]) {
      const res = await api.request(`/api/jobs/${tab}?userId=bob&user_id=bob`, { headers: { ...auth("alice-token"), "x-user-id": "bob" } });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { matches: [], nextCursor: null, counts, preparing: false, failed: false });
    }
    assert.deepEqual(asked, ["alice", "alice"]);
  });

  it("says on Yours, Applied and More roles whether the user's matches are being prepared or failed", async () => {
    const preparation = { alice: { preparing: true, failed: false }, bob: { preparing: false, failed: true } };
    const api = app({
      matchesPreparation: async (userId) => preparation[userId as "alice" | "bob"],
      listFeed: async () => ({ ok: true, jobs: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
    });
    for (const path of ["yours", "applied", "more"])
      for (const [token, user] of [
        ["alice-token", "alice"],
        ["bob-token", "bob"],
      ] as const) {
        const body = (await (await api.request(`/api/jobs/${path}`, { headers: auth(token) })).json()) as object;
        assert.deepEqual({ ...preparation[user], ...body }, body, `${path} for ${user}`);
      }
    const visitor = (await (await app().request("/api/jobs/more")).json()) as object;
    assert.equal("preparing" in visitor || "failed" in visitor, false, "a visitor has no matches to prepare");
  });

  it("marks the user's own match applied and moves it back on undo, and no one else's", async () => {
    const job = "00000000-0000-4000-8000-000000000003";
    const api = app({
      setApplied: async (userId, jobId, applied) =>
        userId === "alice" && jobId === job ? (applied ? "2026-12-04T00:00:00+00:00" : null) : undefined,
    });
    const res = await api.request(`/api/jobs/${job}/applied`, { method: "POST", headers: auth("alice-token") });
    assert.deepEqual([res.status, await res.json()], [200, { jobId: job, appliedAt: "2026-12-04T00:00:00+00:00" }]);
    const undo = await api.request(`/api/jobs/${job}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.deepEqual([undo.status, await undo.json()], [200, { jobId: job, appliedAt: null, matchScore: null }]);
    for (const method of ["POST", "DELETE"])
      assert.equal((await api.request(`/api/jobs/${job}/applied`, { method, headers: auth("bob-token") })).status, 404);
  });

  it("says where a job moved back has gone, read once Yours is topped up: its score there, or null in More roles", async () => {
    const job = "00000000-0000-4000-8000-000000000003";
    const steps: string[] = [];
    const api = app({
      setApplied: async () => null,
      topUpYours: async () => steps.push("top up"),
      yoursScore: async (userId, jobId) => (steps.push(`score ${userId} ${jobId}`), 41),
    });
    const res = await api.request(`/api/jobs/${job}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.deepEqual(await res.json(), { jobId: job, appliedAt: null, matchScore: 41 });
    assert.deepEqual(steps, ["top up", `score alice ${job}`]);
    const failing = app({ setApplied: async () => null, yoursScore: async () => Promise.reject(new Error("down")) });
    const moved = await failing.request(`/api/jobs/${job}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.deepEqual([moved.status, await moved.json()], [200, { jobId: job, appliedAt: null }]);
  });

  it("needs a job id to mark a match", async () => {
    const bad = await app().request("/api/jobs/not-a-job/applied", { method: "POST", headers: auth("alice-token") });
    assert.equal(bad.status, 400);
  });

  // listYours and listApplied refuse these before reading the database.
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
      const res = await app({ listYours, listApplied }).request(`/api/jobs/${path}`, { headers: auth("alice-token") });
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
      listFeed: async (_userId, query) => {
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
  it("returns the signed-in user's saved profile and match count", async () => {
    const seen: string[] = [];
    const res = await app({
      loadProfile: async (userId) => {
        seen.push(userId);
        return {
          profile: {
            wanted_roles: ["Electrician"],
            level: "mid" as const,
            years_experience: 4,
            skills: ["Wiring"],
            education: [],
            experience: [],
            projects: [],
            contact: {},
            achievements: [],
            certifications: [],
          },
          matches: 4,
        };
      },
    }).request("/api/profile", { headers: auth("bob-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      profile: {
        wanted_roles: ["Electrician"],
        level: "mid",
        years_experience: 4,
        skills: ["Wiring"],
        education: [],
        experience: [],
        projects: [],
        contact: {},
        achievements: [],
        certifications: [],
      },
      matches: 4,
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
      listFeed: async (userId, query) => {
        seen.push([userId, { ...query }]);
        return userId ? { ok: true, jobs: [], nextCursor: "next", counts } : { ok: true, jobs: [], nextCursor: "next", total: 9 };
      },
    });
    assert.deepEqual(await (await api.request("/api/jobs/more?q=nurse")).json(), { jobs: [], nextCursor: "next", total: 9 });
    const res = await api.request("/api/jobs/more?q=nurse", { headers: auth("bob-token") });
    assert.deepEqual(await res.json(), { jobs: [], nextCursor: "next", counts, preparing: false, failed: false });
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

  it("tops Yours up after Apply, Undo and Move back by matching the signed-in user again", async () => {
    const queued: string[] = [];
    const api = app({
      setApplied: async (_, __, applied) => (applied ? "2026-12-05T00:00:00Z" : null),
      topUpYours: async (userId) => void queued.push(userId),
    });
    await api.request(`/api/jobs/${JOB}/applied`, { method: "POST", headers: auth("alice-token") });
    await api.request(`/api/jobs/${JOB}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.deepEqual(queued, ["alice", "alice"]);
  });

  it("tops nothing up and records nothing for a job that isn't open", async () => {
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
    const res = await app({ setApplied: async () => "2026-12-05T00:00:00Z", feedback: failing }).request(`/api/jobs/${JOB}/applied`, {
      method: "POST",
      headers: auth("alice-token"),
    });
    assert.equal(res.status, 200);
  });

  it("takes seen jobs in one batch for the signed-in user, each id once", async () => {
    const { seen, feedback } = recorder();
    const other = "00000000-0000-4000-8000-000000000002";
    const res = await postSeen(feedback, { jobIds: [JOB, other, JOB], userId: "bob" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { recorded: 2 });
    assert.deepEqual(seen, [["alice", [JOB, other]]]);
  });

  it("refuses a seen batch with bad ids, and takes the first 50 of a bigger one", async () => {
    const { seen, feedback } = recorder();
    assert.equal((await postSeen(feedback, { jobIds: ["not-a-job"] })).status, 400);
    assert.equal((await postSeen(feedback, {})).status, 400);
    assert.deepEqual(seen, []);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    assert.deepEqual(await (await postSeen(feedback, { jobIds: many })).json(), { recorded: 50 });
    assert.deepEqual(seen, [["alice", many.slice(0, 50)]]);
  });

  it("takes an empty seen batch, recording nothing", async () => {
    const { feedback } = recorder();
    assert.deepEqual(await (await postSeen(feedback, { jobIds: [] })).json(), { recorded: 0 });
  });
});

describe("GET /api/tailor/:jobId", () => {
  const JOB_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  const claims = { sub: "alice", email: "alice@example.com", user_metadata: { full_name: "Alice Ng" } };
  // A token as the verified one would be: its claims in the middle part (userIdFromToken is stubbed, so unsigned here).
  const token = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
  const tailorApp = (tailor: SignedInServices["tailor"]) =>
    app({ userIdFromToken: async (sent) => (sent === token ? "alice" : null), tailor });

  it("returns the prompt and links for the token's user, with the token's claims", async () => {
    const asked: unknown[] = [];
    const links = { chatgpt: "https://chatgpt.com/?q=p", claude: "https://claude.ai/new?q=p", prefilled: true };
    const res = await tailorApp(async (...args) => {
      asked.push(args);
      return { ok: true, prompt: "p", links };
    }).request(`/api/tailor/${JOB_ID}?userId=bob`, { headers: auth(token) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { prompt: "p", links });
    assert.deepEqual(asked, [["alice", JOB_ID, claims]]);
  });

  it("answers 404 for a job that doesn't exist or has closed", async () => {
    const res = await tailorApp(async () => ({ ok: false, missing: "job" })).request(`/api/tailor/${JOB_ID}`, { headers: auth(token) });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "That job is no longer open." });
  });

  it("answers 409 without a confirmed profile, and 400 for a job id that isn't one", async () => {
    const noProfile = tailorApp(async () => ({ ok: false, missing: "profile" }));
    assert.equal((await noProfile.request(`/api/tailor/${JOB_ID}`, { headers: auth(token) })).status, 409);
    assert.equal((await noProfile.request("/api/tailor/not-a-job", { headers: auth(token) })).status, 400);
  });
});
