import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { FEATURES, type Feature, type Model } from "../../matching/matchFormula.js";
import { retrainFromUsers } from "../retrainFromUsers.js";
import { loadTrainingJobs, type TrainingJob } from "../trainingSql.js";

const { DATABASE_URL } = process.env;

const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const IN_USE = {
  version: 3,
  trainedAt: new Date(0),
  startingPoint: -13.5,
  weights: { roleMatch: 10, resumeFitVsYourAverage: 1, titleMatch: 10, notYourLevel: -2 },
};
const PROFILE = {
  level: "entry" as const,
  years_experience: 0,
  wanted_roles: ["Nurse"],
  role_summaries: ["Role: nurse."],
  profile_hash: "hash",
  skills: [],
  education: [],
  experience: [],
  projects: [],
};
type Lesson = ["GOOD" | "BAD", number, number]; // label, roleMatch, titleMatch

// 50 users' jobs: users 0-39 have the learn lessons, users 40-49 (the newest 20%) the check ones, each a minute apart
// after the user before's, and every user one job without a lesson.
function fiftyUsers(learn: Lesson[], check: Lesson[]) {
  const jobs: Record<string, TrainingJob[]> = {};
  for (let user = 0; user < 50; user++) {
    jobs[`u${user}`] = [{ ...zero, job_id: randomUUID(), label: null, weight: null, at: null }];
    for (const [i, [label, roleMatch, titleMatch]] of (user < 40 ? learn : check).entries())
      jobs[`u${user}`].push({
        ...zero,
        roleMatch,
        titleMatch,
        job_id: randomUUID(),
        label,
        weight: 1,
        at: new Date((user * 10 + i) * 60_000),
      });
  }
  return jobs;
}

// Runs retraining on these jobs, each user a teacher with this many applies since the model in use.
async function retrain(jobs: Record<string, TrainingJob[]>, newApplies = 6) {
  const saved: { version: number; model: Model }[] = [];
  const teachers = Object.keys(jobs).map((user_id) => ({ user_id, new_applies: newApplies }));
  const result = await retrainFromUsers({
    modelInUse: async () => IN_USE,
    loadProfileForMatching: async () => PROFILE,
    loadTrainingJobs: async (params) => jobs[params[0] as string],
    saveMatchModel: async (version, _trainedAt, model) => void saved.push({ version, model }),
    pool: { query: async () => ({ rows: teachers }) } as unknown as pg.Pool,
  });
  return { result, saved };
}

// Role match predicts GOOD; title match is the same everywhere.
const BY_ROLE: Lesson[] = [
  ["GOOD", 0.9, 0.5],
  ["GOOD", 0.8, 0.5],
  ["BAD", 0.5, 0.5],
  ["BAD", 0.3, 0.5],
  ["BAD", 0.2, 0.5],
];

describe("retrainFromUsers", () => {
  it("stops without 300 applies since the model in use, from 50 users", async () => {
    const jobs = fiftyUsers(BY_ROLE, BY_ROLE);
    assert.deepEqual(await retrain(jobs, 5), { result: "not enough feedback: 250 applies from 50 users since version 3", saved: [] });
    delete jobs.u0;
    assert.deepEqual(await retrain(jobs, 7), { result: "not enough feedback: 343 applies from 49 users since version 3", saved: [] });
  });

  it("learns from the oldest 80%, holds every number within 20% of the one in use, and saves it when it makes fewer mistakes", async () => {
    // The model in use puts these BAD jobs, high on title match, above the GOOD ones; the learned one leans on role match.
    const roleOverTitle: Lesson[] = [
      ["GOOD", 0.9, 0.5],
      ["GOOD", 0.9, 0.5],
      ["BAD", 0.5, 0.95],
      ["BAD", 0.5, 0.95],
      ["BAD", 0.5, 0.95],
    ];
    const { result, saved } = await retrain(fiftyUsers(BY_ROLE, roleOverTitle));
    assert.equal(
      result,
      "saved version 4: 300 applies from 50 users since version 3; mistakes on the newest 50 lessons: 0.0000 new, 1.0000 in use",
    );
    assert.equal(saved[0].version, 4);
    assert.equal(saved[0].model.weights.roleMatch, 12); // role match predicts GOOD: up as far as it may go
    for (const [learned, inUse] of [
      [saved[0].model.startingPoint, IN_USE.startingPoint],
      ...FEATURES.map((f) => [saved[0].model.weights[f], IN_USE.weights[f]]),
    ])
      assert.ok(Math.abs(learned - inUse) <= Math.abs(inUse) * 0.2 + 1e-9, `${learned} within 20% of ${inUse}`);
  });

  it("counts a tie as half a mistake, and keeps the model in use when the learned one makes as many", async () => {
    const ties: Lesson[] = [
      ["GOOD", 0.9, 0.5],
      ["GOOD", 0.9, 0.5],
      ["BAD", 0.9, 0.5],
      ["BAD", 0.9, 0.5],
      ["BAD", 0.9, 0.5],
    ];
    const { result, saved } = await retrain(fiftyUsers(BY_ROLE, ties));
    assert.match(result, /^kept version 3: .*: 0\.5000 new, 0\.5000 in use$/);
    assert.deepEqual(saved, []);
  });

  it("keeps the model in use when the learned one puts more GOOD jobs below BAD ones", async () => {
    const byTitle: Lesson[] = [
      ["GOOD", 0.3, 0.9],
      ["GOOD", 0.4, 0.8],
      ["BAD", 0.9, 0.3],
      ["BAD", 0.8, 0.4],
      ["BAD", 0.7, 0.2],
    ];
    const roleOverTitle: Lesson[] = [
      ["GOOD", 0.9, 0.5],
      ["GOOD", 0.9, 0.5],
      ["BAD", 0.5, 0.85],
      ["BAD", 0.5, 0.85],
      ["BAD", 0.5, 0.85],
    ];
    const { result, saved } = await retrain(fiftyUsers(byTitle, roleOverTitle));
    assert.match(result, /^kept version 3: .*: 1\.0000 new, 0\.0000 in use$/);
    assert.deepEqual(saved, []);
  });

  it("keeps the model in use when no user in the newest 20% has both a GOOD and a BAD", async () => {
    const goods: Lesson[] = [
      ["GOOD", 0.9, 0.5],
      ["GOOD", 0.8, 0.5],
      ["GOOD", 0.7, 0.5],
      ["GOOD", 0.6, 0.5],
      ["GOOD", 0.5, 0.5],
    ];
    assert.deepEqual(await retrain(fiftyUsers(BY_ROLE, goods)), {
      result: "kept version 3: not enough GOOD/BAD pairs to compare",
      saved: [],
    });
  });
});

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
const embedding = `[1${",0".repeat(127)}]`;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
// A job, with this feedback from the user.
const job = async (feedback: { applied?: Date; at: Date; place?: number | null; seen?: number }) => {
  const id = randomUUID();
  await q("insert into jobs (id, summary_embedding) values ($1, $2)", [id, embedding]);
  await q("insert into job_matches (user_id, job_id, applied_at, feedback_at, best_pos, seen_count) values ($1, $2, $3, $4, $5, $6)", [
    user,
    id,
    feedback.applied ?? null,
    feedback.at,
    feedback.place ?? null,
    feedback.seen ?? 0,
  ]);
  return id;
};
const lessons = async () =>
  new Map(
    (await loadTrainingJobs([user, 0, "graduated", [], []], (text, values) => q(text, values)))
      .filter((row) => row.label)
      .map((row) => [row.job_id, { label: row.label, weight: row.weight }]),
  );

// Against temporary tables of the same names, so the database's own jobs and feedback don't count; nothing is kept.
describe("training SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await q("begin");
    await q(`create temporary table jobs (id uuid primary key, summary_embedding halfvec(128), content_embedding vector(768),
             level text, clean_title text, employment_type text) on commit drop`);
    await q("create temporary table title_embeddings (title text primary key, embedding halfvec(128)) on commit drop");
    await q("create temporary table role_summaries (summary text primary key, embedding halfvec(128)) on commit drop");
    await q("create temporary table profiles (id uuid primary key, profile_embedding vector(768)) on commit drop");
    await q(`create temporary table job_matches (user_id uuid, job_id uuid, match_score smallint, applied_at timestamptz,
             best_pos smallint, seen_count smallint not null default 0, feedback_at timestamptz, primary key (user_id, job_id)) on commit drop`);
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  beforeEach(() => q("truncate jobs, job_matches"));

  it("makes an apply GOOD, weighted log2(place + 1) up to 3, and a job seen twice in the top 20 never applied to a quarter BAD", async () => {
    const top = await job({ applied: minutesAgo(30), at: minutesAgo(30), place: 1 });
    const deep = await job({ applied: minutesAgo(20), at: minutesAgo(20), place: 40 });
    const seen = await job({ at: minutesAgo(10), place: 5, seen: 2 });
    await job({ at: minutesAgo(5), place: 5, seen: 1 });
    await job({ at: minutesAgo(4), place: 25, seen: 3 });
    assert.deepEqual(
      await lessons(),
      new Map([
        [top, { label: "GOOD", weight: 1 }],
        [deep, { label: "GOOD", weight: 3 }],
        [seen, { label: "BAD", weight: 0.25 }],
      ]),
    );
  });

  it("drops applies made in a burst (more than 3 within a minute), and keeps only the 25 newest lessons", async () => {
    for (let i = 0; i < 4; i++) await job({ applied: minutesAgo(100 + i * 0.1), at: minutesAgo(100 + i * 0.1), place: 1 });
    assert.equal((await lessons()).size, 0);
    for (let i = 0; i < 30; i++) await job({ applied: minutesAgo(i * 2), at: minutesAgo(i * 2), place: 1 });
    assert.equal((await lessons()).size, 25);
  });
});
