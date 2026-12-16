import { createHash } from "node:crypto";
import { queryInParallel } from "../../../../database/client.js";
import { SCORE_CURVE, SCORE_PIECES, type Feature, type Model } from "./matchFormula.js";
import type { PersonStage } from "../profile/helpers/personStageAndGrade.js";
import { baseTitle } from "../../jobBoards/ingest/parse/levelAndPay.js";

// What one user's matching statement scores by.
export interface MatchingArgs {
  userId: string;
  roles: { title: string; summary: string | null }[]; // title normalised; summary null while it has no embedding
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: every resumeFitVsYourAverage is 0
  grade: number; // personGrade, 0 to 3
  stage: PersonStage;
  model: Model;
}

// What a full run leaves in profiles for the incremental runs after it.
export interface ScoredState {
  key: string;
  at: string;
  resumeMean: number | null;
  resumeSd: number | null;
}

const BATCH_SIZE = 100;

// Saves these [job id, score, in Yours] matches, writing a row only when its score changes. Returns the rows written.
const SAVE_SQL = `insert into job_matches as m (user_id, job_id, match_score)
  select $1::uuid, k.id, k.score from unnest($2::uuid[], $3::smallint[]) as k (id, score)
  on conflict (user_id, job_id) do update
    set match_score = excluded.match_score
    where m.match_score is distinct from excluded.match_score`;

// Takes every match not applied to and not in $2 out of Yours: deleted, or unscored when it holds feedback.
const REMOVE_SQL = `with gone as (
    delete from job_matches where user_id = $1::uuid and applied_at is null and feedback_at is null and not (job_id = any ($2::uuid[]))
    returning 1
  ), unscored as (
    update job_matches set match_score = null
    where user_id = $1::uuid and applied_at is null and feedback_at is not null and match_score is not null
      and not (job_id = any ($2::uuid[]))
    returning 1
  )
  select ((select count(*) from gone) + (select count(*) from unscored))::int as removed`;

// When a run read the jobs: now(), or just before the oldest other transaction that has written or is running a
// statement, so a job it commits after the run still counts as changed since.
export const RUN_AT = `least(now(), (select min(xact_start) - interval '1 millisecond' from pg_stat_activity
  where backend_type = 'client backend' and pid <> pg_backend_pid() and (backend_xid is not null or state = 'active')))`;

// Scores every open job for the user, saves Yours and the jobs applied to in batches (up to concurrency at once) and
// removes the matches no longer kept. Returns e.g. { best: [0.97, null], ads: 17143, resumeMean: 0.63, resumeSd: 0.036,
// at: "2026-12-16T01:02:03.456+00:00", overCutoff: 240, yours: 250, applied: 1, saved: 12, removed: 3 }.
export async function scoreAndSave(args: MatchingArgs, concurrency = 1, query = queryInParallel) {
  const { rows } = await query<{
    stats: { best: (number | null)[]; ads: number; resumeMean: number | null; resumeSd: number | null; at: string; overCutoff: number };
    kept: [string, number, boolean][];
  }>(
    `${scoredCtes(args.roles.length, false)},
-- Every job not applied to, best first.
ranked as (
  select g.id, g.score, row_number() over (order by g.score desc, g.evidence desc, g.id desc) as rank
  from graded g
  where g.id not in (select id from applied)
),
-- Yours (scoring the cutoff or more, or among the min_yours best), then the jobs applied to.
kept as (
  select r.id, r.score, true as in_yours from ranked r, params
  where r.score >= params.cutoff or r.rank <= params.min_yours
  union all
  select g.id, g.score, false from graded g where g.id in (select id from applied)
)
select json_build_object(
         'best', json_build_array(${args.roles.map((_, i) => `o.best${i}`).join(", ")}),
         'ads', o.ads,
         'resumeMean', o.resume_mean,
         'resumeSd', o.resume_sd,
         'at', ${RUN_AT},
         'overCutoff', (select count(*) from ranked, params where ranked.score >= params.cutoff)::int
       ) as stats,
       (select coalesce(json_agg(json_build_array(k.id, k.score, k.in_yours)
                                 order by k.in_yours desc, k.score desc, k.id desc), '[]')
        from kept k) as kept
from own o`,
    statementParams(args),
  );
  const { stats, kept } = rows[0]!;
  const yours = kept.filter(([, , inYours]) => inYours).length;
  let saved = 0;
  let removed = 0;
  const tasks = [
    async () => {
      removed = (await query<{ removed: number }>(REMOVE_SQL, [args.userId, kept.map(([id]) => id)])).rows[0]!.removed;
    },
  ];
  for (let start = 0; start < kept.length; start += BATCH_SIZE) {
    const batch = kept.slice(start, start + BATCH_SIZE);
    tasks.push(async () => {
      const written = await saveMatches(query, args.userId, batch); // not saved += await: the batches run at once
      saved += written;
    });
  }
  await inParallel(tasks, concurrency);
  return { ...stats, yours, applied: kept.length - yours, saved, removed };
}

// Runs the tasks in order, up to limit at once. After a failure no more start, and the first failure is thrown once the
// running ones have ended.
export async function inParallel(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  let failed = false;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (next < tasks.length && !failed) {
      await tasks[next++]!().catch((err: unknown) => {
        failed = true;
        throw err;
      });
    }
  });
  const rejected = (await Promise.allSettled(workers)).find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
}

// A hash of the statement's parameters: an incremental run grades like the full run that saved the same key.
export const matchingKey = (args: MatchingArgs) =>
  createHash("sha256")
    .update(JSON.stringify(statementParams(args)))
    .digest("hex");

// Grades only the jobs changed since the state's full run, against its resume mean and sd, and saves those scoring the
// cutoff or more, applied to, or already a match. Removes nothing: the next full run does.
export async function scoreChanged(args: MatchingArgs, state: ScoredState, query = queryInParallel) {
  const { rows } = await query<{ at: Date; kept: [string, number, boolean][] }>(
    `${scoredCtes(args.roles.length, true)}
select ${RUN_AT} as at,
       (select coalesce(json_agg(json_build_array(g.id, g.score, g.id not in (select id from applied))
                                 order by g.score desc, g.id desc), '[]')
        from graded g, params
        where g.score >= params.cutoff
           or exists (select 1 from job_matches m where m.user_id = params.user_id and m.job_id = g.id
                        and (m.match_score is not null or m.applied_at is not null))) as kept`,
    [...statementParams(args), state.at, state.resumeMean, state.resumeSd],
  );
  const { at, kept } = rows[0]!;
  const yours = kept.filter(([, , inYours]) => inYours).length;
  return { at: at.toISOString(), yours, applied: kept.length - yours, saved: await saveMatches(query, args.userId, kept) };
}

async function saveMatches(query: typeof queryInParallel, userId: string, batch: [string, number, boolean][]): Promise<number> {
  const result = await query(SAVE_SQL, [userId, batch.map(([id]) => id), batch.map(([, score]) => score)]);
  return result.rowCount ?? 0;
}

// Every open job's features and evidence for the user, saving nothing: what retraining learns from. Returns e.g.
// [{ job_id, evidence: 1.2, level_gap: 0, roleMatch: 0.93, titleMatch: 0.88, resumeFitVsYourAverage: 0.4, notYourLevel: 0 }].
export async function loadJobFeatures(args: MatchingArgs, query = queryInParallel) {
  const { rows } = await query<{ job_id: string; evidence: number; level_gap: number | null } & Record<Feature, number>>(
    `${scoredCtes(args.roles.length, false)}
select g.id as job_id, g.evidence, g.level_gap, g.role_match as "roleMatch", g.title_match as "titleMatch",
       g.resume_fit_vs_your_average as "resumeFitVsYourAverage", g.not_your_level::int as "notYourLevel"
from graded g`,
    statementParams(args),
  );
  return rows;
}

// $1 to $11 as scoredCtes' params names them, then each role's summary, then each role's title.
function statementParams(args: MatchingArgs): unknown[] {
  const { model } = args;
  return [
    args.userId,
    args.useProfile,
    model.minYours,
    args.grade,
    args.stage,
    model.cutoff,
    model.startingPoint,
    model.weights.roleMatch,
    model.weights.resumeFitVsYourAverage,
    model.weights.titleMatch,
    model.weights.notYourLevel,
    ...args.roles.map((role) => role.summary),
    ...args.roles.map((role) => baseTitle(role.title)),
  ];
}

// The statement's common part, ending in graded: every open job with its features, evidence total and score. Role i's
// summary is $12+i and its title $12+roleCount+i. incremental: only the jobs changed since $since, against the
// resume mean and sd that full run left ($since+1, $since+2).
function scoredCtes(roleCount: number, incremental: boolean): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const since = 12 + 2 * roleCount;
  const pieces = SCORE_PIECES.toReversed().map(
    ({ from, a, b, c, d }) =>
      `when c.evidence >= ${from} then ${a} + (c.evidence - ${from}) * (${b} + (c.evidence - ${from}) * (${c} + (c.evidence - ${from}) * ${d}))`,
  );
  const [first, last] = [SCORE_CURVE[0], SCORE_CURVE.at(-1)!];
  return `
-- The statement's parameters by name.
with params as (
  select $1::uuid as user_id, $2::boolean as use_profile, $3::int as min_yours, $4::int as grade, $5::text as person_stage,
         $6::float8 as cutoff, $7::float8 as starting_point, $8::float8 as w_role_match, $9::float8 as w_resume_fit,
         $10::float8 as w_title_match, $11::float8 as w_not_your_level
),
-- The jobs the user applied to.
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
-- Each job's stage, grades above the user's ($4: internship and graduate 0, entry 0-1, mid 2, senior 3), and similarity
-- to each role's summary (s0...) and title (t0...) and to the resume. $n, not params, so each subquery runs once.
sims as materialized (
  select j.id, case when j.employment_type in ('internship', 'graduate') then j.employment_type end as stage,
         case when grades.g is null then null when lower(grades.g) > $4::int then lower(grades.g) - $4::int
              when upper(grades.g) - 1 < $4::int then upper(grades.g) - 1 - $4::int else 0 end as level_gap,
         ${roles.map((i) => `1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = $${12 + i}::text)) as s${i},`).join("\n         ")}
         ${roles.map((i) => `1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = $${12 + roleCount + i}::text)) as t${i},`).join("\n         ")}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p where p.id = $1::uuid and $2::boolean)) as resume
  from jobs j
  cross join lateral (select case when j.employment_type in ('internship', 'graduate') then int4range(0, 0, '[]')
    when j.level = 'entry' then int4range(0, 1, '[]') when j.level = 'mid' then int4range(2, 2, '[]')
    when j.level = 'senior' then int4range(3, 3, '[]') end as g) grades
  left join title_embeddings te on te.title = j.clean_title
  where j.summary_embedding is not null${incremental ? ` and j.changed_at > $${since}::timestamptz` : ""}
),
-- The user's resume similarity mean and sd over every ad, and each role's best summary similarity.
own as (
  ${
    incremental
      ? `select $${since + 1}::float8 as resume_mean, $${since + 2}::float8 as resume_sd`
      : `select count(s.resume)::int as ads, avg(s.resume order by s.id) as resume_mean, stddev_pop(s.resume order by s.id) as resume_sd${roles.map((i) => `, max(s.s${i}) as best${i}`).join("")}
  from sims s`
  }
),
-- Each job's features (FEATURES in matchFormula.ts).
featured as (
  select s.id, s.level_gap,
         coalesce(greatest(null::float8${roles.map((i) => `, s.s${i}`).join("")}), 0.0) as role_match,
         coalesce(greatest(null::float8${roles.map((i) => `, s.t${i}`).join("")}), 0.0) as title_match,
         case when s.resume is null or not (o.resume_sd > 0) then 0.0 else (s.resume - o.resume_mean) / o.resume_sd end as resume_fit_vs_your_average,
         coalesce(abs(s.level_gap) >= 2, false)
           or (s.stage is null and params.person_stage in ('early', 'final'))
           or coalesce(s.stage = 'internship' and params.person_stage = 'graduated', false)
           or coalesce(s.stage = 'graduate' and (params.person_stage = 'early' or params.grade >= 2), false) as not_your_level
  from sims s cross join own o cross join params
),
-- Each job's evidence total (evidenceTotal), held within 50 of 0, far past SCORE_CURVE's ends.
scored as (
  select f.*, least(50, greatest(-50,
           params.starting_point + params.w_role_match * f.role_match + params.w_title_match * f.title_match
           + params.w_resume_fit * f.resume_fit_vs_your_average + params.w_not_your_level * f.not_your_level::int)) as evidence
  from featured f cross join params
),
-- Each job's score (matchScore).
graded as materialized (
  select c.*, round((case when c.evidence >= ${last[0]} then ${last[1]} ${pieces.join(" ")} else ${first[1]} end)::numeric)::smallint as score
  from scored c
)`;
}
