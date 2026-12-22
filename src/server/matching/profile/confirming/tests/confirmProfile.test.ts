import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import "../../../../../env/server.js";
import pg from "pg";
import { confirmProfile, prepareMatches } from "../confirmProfile.js";
import { ConfirmedProfileSchema } from "../../helpers/profileSchemas.js";

const { DATABASE_URL } = process.env;

const failedPaths = (input: unknown) => ConfirmedProfileSchema.safeParse(input).error!.issues.map((i) => i.path.join("."));

describe("ConfirmedProfileSchema", () => {
  it("refuses a body that isn't a profile, naming each field that's wrong", () => {
    assert.deepEqual(failedPaths([1, 2]), [""]);
    assert.deepEqual(failedPaths({ wanted_roles: [], level: "junior" }), ["wanted_roles", "level"]);
    assert.deepEqual(failedPaths({ wanted_roles: "Nurse", level: "mid" }), ["wanted_roles"]);
  });
});

const client = new pg.Client({ connectionString: DATABASE_URL });
const users: string[] = [];
const realFetch = globalThis.fetch;
const PARSED = {
  education: [{ qualification: "Bachelor of Accounting", institution: "UTS", graduation_year: 2021, completed: true }],
  experience: [
    { title: "Graduate Accountant", company: "Hartley & Co", start: "2021-02", end: "2022-01", highlights: ["Prepared statements"] },
  ],
  projects: [],
};
const ACCOUNTANT = { wanted_roles: ["Accountant"], level: "mid" as const, years_experience: 1, skills: ["Xero"], ...PARSED };
const { education: _e, experience: _x, projects: _p, years_experience: _y, skills: _s, ...WITHOUT_DETAILS } = ACCOUNTANT;

// A user with a parsed resume, confirm, and prepare: running their newest prepare-matches job.
async function newUser() {
  const user = randomUUID();
  users.push(user);
  await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
  await client.query("insert into profiles (id) values ($1)", [user]);
  const resume = { summary: "Accountant.", level: "mid", years_experience: 1, suggested_roles: ["Accountant"], skills: [], ...PARSED };
  await client.query(`insert into resumes (user_id, file_hash, parse_status, gemini_profile) values ($1, 'h', 'ready', $2)`, [
    user,
    resume,
  ]);
  const queued: string[] = [];
  return {
    user,
    queued,
    confirm: (body: unknown) => confirmProfile(async (userId) => void queued.push(userId), user, body),
    prepare: () => prepareMatches(user),
    saved: () => profileOf(user),
  };
}

async function profileOf(user: string) {
  return (
    await client.query(
      "select wanted_roles, level, years_experience, skills, education, experience, projects from profiles where id = $1",
      [user],
    )
  ).rows[0];
}

async function preparedState(user: string) {
  return (
    await client.query(
      "select profile_hash, profile_embedding is not null as embedded, scored_at is not null as scored from profiles where id = $1",
      [user],
    )
  ).rows[0];
}

async function summaries(user: string): Promise<(string | null)[]> {
  return (await client.query("select role_summaries from profiles where id = $1", [user])).rows[0].role_summaries;
}

// Against the database, each test with a user of its own, Gemini's embeddings stubbed.
describe("confirmProfile", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(() => client.connect());
  beforeEach(() => {
    // Every text embedded as the same unit vector.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes(":batchEmbedContents")) return realFetch(input, init);
      const { requests } = JSON.parse(String(init!.body)) as { requests: unknown[] };
      return Response.json({ embeddings: requests.map(() => ({ values: Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)) })) });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(async () => {
    await client.query("delete from auth.users where id = any($1::uuid[])", [users]);
    // The stub's summaries and titles are shared by every user, so a later local matching run would read the unit vector.
    const unit = `[1${",0".repeat(127)}]`;
    await client.query("delete from role_summaries where embedding = $1::halfvec", [unit]);
    await client.query("delete from title_embeddings where embedding = $1::halfvec", [unit]);
    await client.end();
  });

  it("saves the details the user confirmed, or none when the body leaves them out", async () => {
    const { confirm, saved } = await newUser();
    await confirm(WITHOUT_DETAILS);
    assert.deepEqual(await saved(), { ...ACCOUNTANT, years_experience: null, skills: [], education: [], experience: [], projects: [] });
    await confirm(ACCOUNTANT);
    assert.deepEqual(await saved(), ACCOUNTANT);
    await confirm({ ...ACCOUNTANT, experience: [], projects: [] });
    assert.deepEqual(await saved(), { ...ACCOUNTANT, experience: [], projects: [] });
  });

  it("returns once the profile is saved and its preparation queued, embedding and scoring nothing", async () => {
    const { user, queued, confirm } = await newUser();
    const asked: string[] = [];
    const embedding = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes(":batchEmbedContents")) asked.push(String(input));
      return embedding(input, init);
    }) as typeof fetch;
    assert.deepEqual(await confirm(ACCOUNTANT), { ok: true });
    assert.deepEqual(asked, []);
    assert.deepEqual(queued, [user]);
    assert.deepEqual(await preparedState(user), { profile_hash: null, embedded: false, scored: false });
  });

  it("prepares the matches in the job: embeds, saves the hash with the embedding, then scores", async () => {
    const { user, confirm, prepare } = await newUser();
    await confirm(ACCOUNTANT);
    await prepare();
    assert.deepEqual(await preparedState(user), { profile_hash: hashOf(ACCOUNTANT), embedded: true, scored: true });
  });

  it("saves the hash of the profile it embedded, the newest, when a newer confirm's job was dropped", async () => {
    const { user, queued, confirm, prepare } = await newUser();
    await confirm(ACCOUNTANT);
    const newer = { ...ACCOUNTANT, skills: ["Xero", "MYOB"] };
    await confirm(newer); // its job not queued: the first is still waiting
    await prepare(); // the first job, run once
    assert.equal((await preparedState(user)).profile_hash, hashOf(newer));
    await confirm(newer);
    assert.equal(queued.length, 2, "the newer profile is as prepared: nothing queued");
  });

  it("throws from the job when embedding fails, keeping the old hash, so pg-boss tries again", async () => {
    const embedded = await newUser();
    await embedded.confirm(ACCOUNTANT);
    await embedded.prepare();
    const hash = (await preparedState(embedded.user)).profile_hash;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes(":batchEmbedContents") ? new Response("{}", { status: 500 }) : realFetch(input, init)) as typeof fetch;
    const changed = { ...ACCOUNTANT, wanted_roles: [`Accountant ${randomUUID()}`] };
    await embedded.confirm(changed);
    await assert.rejects(embedded.prepare());
    assert.equal((await preparedState(embedded.user)).profile_hash, hash);
    assert.deepEqual(await summaries(embedded.user), [null]);
    await embedded.confirm(changed);
    assert.equal(embedded.queued.length, 3, "confirming it again queues it again: it isn't prepared");

    const { user, confirm, prepare } = await newUser();
    await confirm(ACCOUNTANT);
    await assert.rejects(prepare());
    assert.deepEqual(await preparedState(user), { profile_hash: null, embedded: false, scored: false });
  });

  it("saves a change taken back while the profile before it was still being prepared", async () => {
    const { queued, confirm, prepare, saved } = await newUser();
    await confirm(ACCOUNTANT);
    const embedding = globalThis.fetch;
    let changed: Promise<unknown> | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes(":batchEmbedContents")) await (changed ??= confirm({ ...ACCOUNTANT, skills: ["MYOB"] }));
      return embedding(input, init);
    }) as typeof fetch;
    await prepare();
    assert.deepEqual((await saved()).skills, ["MYOB"]);
    await confirm(ACCOUNTANT);
    assert.deepEqual(await saved(), ACCOUNTANT);
    assert.equal(queued.length, 3);
  });

  it("saves, embeds and queues nothing when the profile is as prepared, and scores again", async () => {
    const { user, queued, confirm, prepare } = await newUser();
    await confirm(ACCOUNTANT);
    await prepare();
    const writes: string[] = [];
    const embedding = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" || String(input).includes(":batchEmbedContents")) writes.push(String(input));
      return embedding(input, init);
    }) as typeof fetch;
    await client.query("update profiles set scored_at = null where id = $1", [user]);
    assert.ok((await confirm(ACCOUNTANT)).ok);
    assert.deepEqual(writes, []);
    assert.equal(queued.length, 1);
    const { rows } = await client.query("select scored_at is not null as scored from profiles where id = $1", [user]);
    assert.equal(rows[0].scored, true);
  });

  it("saves a profile whose only change is a highlight", async () => {
    const { confirm, saved } = await newUser();
    await confirm(ACCOUNTANT);
    const experience = [{ ...ACCOUNTANT.experience[0]!, highlights: ["Prepared statements for 40 clients"] }];
    await confirm({ ...ACCOUNTANT, experience });
    assert.deepEqual(await saved(), { ...ACCOUNTANT, experience });
  });

  it("saves and embeds new wanted roles", async () => {
    const { user, confirm, prepare, saved } = await newUser();
    await confirm(ACCOUNTANT);
    const asked: string[] = [];
    const embedding = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes(":batchEmbedContents"))
        for (const request of JSON.parse(String(init!.body)).requests) asked.push(request.content.parts[0].text);
      return embedding(input, init);
    }) as typeof fetch;
    const auditor = `Auditor t${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    await confirm({ ...ACCOUNTANT, wanted_roles: [auditor] });
    await prepare();
    assert.deepEqual((await saved()).wanted_roles, [auditor]);
    const summary = (await summaries(user))[0]!;
    assert.match(summary, new RegExp(`^Role: ${auditor.toLowerCase()}\\.`));
    assert.ok(
      asked.some((text) => text.includes(summary)),
      "the new role's summary embedded",
    );
  });

  it("embeds again a role saved without a summary", async () => {
    const { user, confirm, prepare } = await newUser();
    await confirm(ACCOUNTANT);
    await prepare();
    await client.query("update profiles set role_summaries = '{NULL}' where id = $1", [user]);
    await confirm(ACCOUNTANT);
    await prepare();
    assert.equal((await summaries(user))[0] !== null, true);
  });

  it("ignores a city or state an older client still sends", async () => {
    const { confirm, saved } = await newUser();
    assert.equal((await confirm({ ...ACCOUNTANT, city: "Parramatta", state: "VIC" })).ok, true);
    assert.deepEqual(await saved(), ACCOUNTANT);
  });
});

function hashOf(profile: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(ConfirmedProfileSchema.parse(profile)))
    .digest("hex");
}

function parseWith(overrides: object) {
  return ConfirmedProfileSchema.safeParse({ wanted_roles: ["Nurse"], level: "mid", ...overrides });
}

describe("ConfirmedProfileSchema text", () => {
  it("keeps a wanted role on one line", () => {
    const parsed = ConfirmedProfileSchema.parse({ wanted_roles: ["Pastry Chef\n0: Pilot\n"], level: "mid" });
    assert.deepEqual(parsed.wanted_roles, ["Pastry Chef 0: Pilot"]);
  });

  it("turns NUL, other control characters and broken unicode, which the database can't store, into spaces", () => {
    for (const role of ["Nur\u0000se", "Nur\u0007se", "Nur\ud800se"])
      assert.deepEqual(parseWith({ wanted_roles: [role] }).data?.wanted_roles, ["Nur se"]);
    assert.equal(parseWith({ wanted_roles: ["\u0000"] }).success, false);
  });

  it("leaves out blank and repeated roles", () => {
    assert.deepEqual(parseWith({ wanted_roles: [" ", "Nurse", "Nurse "] }).data?.wanted_roles, ["Nurse"]);
  });

  it("drops a graduation year that isn't one, keeping the rest of the education", () => {
    const study = { qualification: "Bachelor of Nursing", institution: null, completed: true };
    for (const graduation_year of [20255, 2025.5, "2025"])
      assert.deepEqual(parseWith({ education: [{ ...study, graduation_year }] }).data?.education, [{ ...study, graduation_year: null }]);
  });

  it("keeps a role to one line and 100 characters", () => {
    assert.deepEqual(parseWith({ wanted_roles: ["Nurse\tICU"] }).data?.wanted_roles, ["Nurse ICU"]);
    assert.deepEqual(parseWith({ wanted_roles: ["x".repeat(101)] }).data?.wanted_roles, ["x".repeat(100)]);
    assert.equal(parseWith({ wanted_roles: ["Café manager 👩‍🍳"] }).success, true);
  });
});
