import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { FEATURES, type Feature, type Model } from "../../matching/matchFormula.js";
import { fit, mistakes, withinReach, type Lesson } from "../retrainFromUsers.js";
import { loadTrainingJobs } from "../trainingSql.js";

const { DATABASE_URL } = process.env;

const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const lesson = (userId: string, label: "GOOD" | "BAD", roleMatch: number): Lesson => ({
  ...zero,
  roleMatch,
  job_id: randomUUID(),
  userId,
  label,
  weight: 1,
  at: new Date(),
});

describe("learning", () => {
  it("fits a positive weight on a feature that predicts GOOD", () => {
    const lessons = [0.9, 0.8, 0.85, 0.7].map((match) => lesson("u", "GOOD", match));
    lessons.push(...[0.3, 0.4, 0.75, 0.2].map((match) => lesson("u", "BAD", match)));
    assert.ok(fit(lessons).weights.roleMatch > 0);
  });

  it("holds every number within 20% of the one in use, so none changes sign", () => {
    const current: Model = { startingPoint: -10, weights: { roleMatch: 10, resumeFitVsYourAverage: 1, titleMatch: 0, notYourLevel: -2 } };
    const learned: Model = { startingPoint: 0, weights: { roleMatch: 11, resumeFitVsYourAverage: -5, titleMatch: 3, notYourLevel: 2 } };
    assert.deepEqual(withinReach(learned, current), {
      startingPoint: -8,
      weights: { roleMatch: 11, resumeFitVsYourAverage: 0.8, titleMatch: 0, notYourLevel: -1.6 },
    });
  });

  it("counts each user's GOOD-BAD pairs scored the wrong way round, a tie as half, NaN without a pair", () => {
    const byRole: Model = { startingPoint: -50, weights: { ...zero, roleMatch: 100 } };
    const lessons = [lesson("a", "GOOD", 0.9), lesson("a", "BAD", 0.5), lesson("b", "GOOD", 0.5), lesson("b", "BAD", 0.5)];
    assert.equal(mistakes(lessons, byRole), (0 + 0.5) / 2);
    assert.ok(Number.isNaN(mistakes([lesson("a", "GOOD", 0.9)], byRole)));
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
    (await loadTrainingJobs({ userId: user, summaries: [], titles: [], grade: 0, stage: "graduated" }, (text, values) => q(text, values)))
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
