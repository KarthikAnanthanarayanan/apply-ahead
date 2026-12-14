import { createHash } from "node:crypto";
import { FEATURES, SCORE_CURVE, SCORE_PIECES, type Feature, type MatchFormula } from "./matchFormula.js";
import type { PersonStage } from "./personStageAndGrade.js";
import { baseTitle } from "../jobBoards/ingest/parse/titleWithoutLevel.js";

// Every open job scored for one user in one statement, so no vector leaves the database. Each job's summary and title
// are compared with each of the user's roles' and its ad with their profile (no vector index: the mean and spread of the
// user's ad similarities need every job anyway), weighted into an evidence total (matchFormula.ts) and a SCORE_CURVE
// score. Yours and the jobs applied to are saved to job_matches (a row only when its score changes); any other match
// leaves Yours: deleted, or unscored when it holds feedback. Built here for the number of roles, not a database function.

export interface Role {
  title: string; // normalised (normaliseTitle)
  summary: string | null; // as confirming saved it (summaryText.ts); null while it isn't worked out: no summary similarity then
}

export interface ScoringArgs {
  userId: string;
  roles: Role[];
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: every resumeFitVsYourAverage is 0
  grade: number; // how senior the user is (personGrade), 0 to 5
  stage: PersonStage;
  formula: MatchFormula;
}

export interface ScoringStats {
  best: (number | null)[]; // each role's best job summary similarity; null when the role's summary has no embedding
  ads: number; // open jobs with an ad
  resumeMean: number | null; // the mean of the user's resume similarities over every ad: a resumeFitVsYourAverage of 0
  resumeSd: number | null; // their standard deviation: a resumeFitVsYourAverage of 1 above the mean
  overCutoff: number; // jobs not applied to scoring the cutoff or more
  yours: number; // jobs in Yours
  applied: number;
  saved: number; // matches new or graded differently
  removed: number; // matches off Yours, deleted
  at: string; // when the run read the jobs (the database's clock)
}

export interface ScoredJob {
  job_id: string;
  evidence: number; // its evidence total (evidenceTotal)
  role_match: number;
  title_match: number;
  resume_fit_vs_your_average: number;
  level_gap: number | null; // grades above the user's (below 0 by how far below it), null when the job states no level
  not_your_level: boolean;
}

export const featuresOf = (job: ScoredJob): Record<Feature, number> => ({
  roleMatch: job.role_match,
  titleMatch: job.title_match,
  resumeFitVsYourAverage: job.resume_fit_vs_your_average,
  notYourLevel: job.not_your_level ? 1 : 0,
});

interface Queryable {
  query: <R extends object>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
}

const FIXED_PARAM_NAMES = ["user_id", "use_profile", "min_yours", "grade", "person_stage", "cutoff", "starting_point"] as const;
const FIXED_PARAM_TYPES: Record<(typeof FIXED_PARAM_NAMES)[number], string> = {
  user_id: "uuid",
  use_profile: "boolean",
  min_yours: "int",
  grade: "int",
  person_stage: "text",
  cutoff: "float8",
  starting_point: "float8",
};
// Read straight from the statement's parameters (not the params row), a subquery using it runs once, not once per job.
const fixedParam = (name: (typeof FIXED_PARAM_NAMES)[number]) => `$${FIXED_PARAM_NAMES.indexOf(name) + 1}::${FIXED_PARAM_TYPES[name]}`;
const FIRST_ROLE_PARAM = FIXED_PARAM_NAMES.length + FEATURES.length + 1;
// An incremental run's parameters after the roles' summaries and titles: since, resume_mean, resume_sd.
const changedOnlyParam = (roleCount: number, position: number) => `$${FIRST_ROLE_PARAM + 2 * roleCount + position}`;
const EVIDENCE_LIMIT = 50; // far past SCORE_CURVE's ends, so no score changes

const weightColumn = (feature: Feature) => `params.w_${feature}`;

// A job's grades: the people it suits on the scale personGrade puts the user on. An internship or graduate program
// suits 0, any other entry job 0 or 1, mid 2, senior 3, and a senior job leading a team or an organisation 4 or 5.
const JOB_GRADES = `case when f.stage is not null then int4range(0, 0, '[]') when f.level = 'entry' then int4range(0, 1, '[]')
    when f.level = 'mid' then int4range(2, 2, '[]') when f.leads = 'exec' then int4range(5, 5, '[]')
    when f.leads = 'lead' then int4range(4, 4, '[]') when f.level = 'senior' then int4range(3, 3, '[]') end`;

const eachRole = (roleCount: number, roleSql: (i: number) => string, separator = ",\n") =>
  Array.from({ length: roleCount }, (_, i) => roleSql(i)).join(separator);

// Saves these matches of the user, each a row only when its score changes. How many rows it wrote.
const SAVE_SQL = `insert into job_matches as m (user_id, job_id, match_score)
  select $1::uuid, k.id, k.score from unnest($2::uuid[], $3::smallint[]) as k (id, score)
  on conflict (user_id, job_id) do update
    set match_score = excluded.match_score
    where m.match_score is distinct from excluded.match_score`;

// Takes the user's matches not applied to that this run doesn't keep out of Yours: a row with feedback keeps it and loses
// its score, any other is deleted. How many left Yours.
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

interface KeptMatch {
  id: string;
  score: number;
  inYours: boolean;
}

export interface SavingProgress {
  scored: number; // open jobs the run scored
  saved: KeptMatch[]; // this batch
}

const FIRST_SAVED = 30; // saved and told first, so the best cards show at once
const BATCH_SIZE = 100; // matches saved by each later statement

// queryAll runs the scoring statement (queryInParallel lets it use parallel workers); query runs the saves.
interface ScoringDb extends Queryable {
  queryAll?: Queryable["query"];
}

// Scores every open job for the user and saves their matches: the best FIRST_SAVED of Yours first, then the rest in
// batches, up to concurrency statements at once, while matches no longer kept are removed.
export async function scoreAndSave(
  db: ScoringDb,
  args: ScoringArgs,
  { onSaved = async () => {}, concurrency = 1 }: { onSaved?: (progress: SavingProgress) => unknown; concurrency?: number } = {},
): Promise<ScoringStats> {
  // Saves nothing, so Postgres can scan the jobs with parallel workers. kept: Yours best first, then the jobs applied to.
  const { rows } = await (db.queryAll ?? db.query)<{
    stats: Omit<ScoringStats, "yours" | "applied" | "saved" | "removed"> & { scored: number };
    kept: [string, number, boolean][];
  }>(
    `${scoredCtes(args.roles.length)},
ranked as (
  select g.id, g.score, row_number() over (order by g.score desc, g.evidence desc, g.id desc) as rank
  from graded g
  where g.id not in (select id from applied)
),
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
         'scored', (select count(*) from graded)::int,
         'overCutoff', (select count(*) from ranked, params where ranked.score >= params.cutoff)::int
       ) as stats,
       (select coalesce(json_agg(json_build_array(k.id, k.score, k.in_yours)
                                 order by k.in_yours desc, k.score desc, k.id desc), '[]')
        from kept k) as kept
from own o`,
    statementParams(args),
  );
  const { stats, kept: keptRows } = rows[0]!;
  const kept: KeptMatch[] = keptRows.map(([id, score, inYours]) => ({ id, score, inYours }));

  const yoursCount = kept.filter((k) => k.inYours).length;
  const batches = [kept.slice(0, Math.min(FIRST_SAVED, yoursCount))];
  for (let start = batches[0]!.length; start < kept.length; start += BATCH_SIZE) batches.push(kept.slice(start, start + BATCH_SIZE));
  let rowsWritten = 0;

  rowsWritten += await saveMatches(db, args.userId, batches[0]!);
  await onSaved({ scored: stats.scored, saved: batches[0]! });
  let removed = 0;
  const tasks: (() => Promise<void>)[] = [
    async () => {
      const { rows } = await db.query<{ removed: number }>(REMOVE_SQL, [args.userId, kept.map((k) => k.id)]);
      removed = rows[0].removed;
    },
    ...batches.slice(1).map((batch) => async () => {
      const written = await saveMatches(db, args.userId, batch); // not saved += await: the batches run at once
      rowsWritten += written;
      await onSaved({ scored: stats.scored, saved: batch });
    }),
  ];
  await inParallel(tasks, concurrency);
  const { scored: _scored, ...fromStatement } = stats;
  return { ...fromStatement, yours: yoursCount, applied: kept.length - yoursCount, saved: rowsWritten, removed };
}

// Runs the tasks in order, up to limit at once. After a failure no more start, and the first failure is thrown once the
// running ones have ended.
export async function inParallel(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  let failed = false;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, async () => {
    while (next < tasks.length && !failed) {
      try {
        await tasks[next++]!();
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  const results = await Promise.allSettled(workers);
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
}

// When a run read the jobs: now(), or just before the oldest other transaction that has written or is running a
// statement. A job committed after the run by a transaction that started before it has a changed_at before the run's
// now(), so this keeps it "changed since". An idle transaction that hasn't written can't be one, so it doesn't count.
export const RUN_AT = `least(now(), (select min(xact_start) - interval '1 millisecond' from pg_stat_activity
  where backend_type = 'client backend' and pid <> pg_backend_pid() and (backend_xid is not null or state = 'active')))`;

// What a full run leaves for the incremental runs after it (profiles.scored_state), so a run with the same key grades
// only the jobs changed since, alike.
export interface ScoredState {
  key: string;
  at: string;
  resumeMean: number | null;
  resumeSd: number | null;
}

export const scoringKey = (args: ScoringArgs) =>
  createHash("sha256")
    .update(JSON.stringify(statementParams(args)))
    .digest("hex");

// Grades only the jobs changed since the state's run, against its averages: a changed job is saved when it scores the
// cutoff or more, was applied to, or is already a match. Nothing is removed: a full run does that.
export async function scoreChanged(
  db: ScoringDb,
  args: ScoringArgs,
  state: ScoredState,
  { onSaved = async () => {} }: { onSaved?: (progress: SavingProgress) => unknown } = {},
): Promise<ScoringStats> {
  const { rows } = await (db.queryAll ?? db.query)<{ at: string | Date; scored: number; kept: [string, number, boolean][] }>(
    `${scoredCtes(args.roles.length, true)}
select ${RUN_AT} as at, (select count(*) from graded)::int as scored,
       (select coalesce(json_agg(json_build_array(g.id, g.score, g.id not in (select id from applied))
                                 order by g.score desc, g.id desc), '[]')
        from graded g, params
        where g.score >= params.cutoff
           or exists (select 1 from job_matches m where m.user_id = params.user_id and m.job_id = g.id
                        and (m.match_score is not null or m.applied_at is not null))) as kept`,
    [...statementParams(args), state.at, state.resumeMean, state.resumeSd],
  );
  const row = rows[0]!;
  const kept: KeptMatch[] = row.kept.map(([id, score, inYours]) => ({ id, score, inYours }));
  let rowsWritten = 0;
  // In batches like a full run's, so each batch's event fits a notification (Postgres's NOTIFY takes at most 8000 bytes).
  for (let start = 0; start < kept.length; start += BATCH_SIZE) {
    const batch = kept.slice(start, start + BATCH_SIZE);
    rowsWritten += await saveMatches(db, args.userId, batch);
    await onSaved({ scored: row.scored, saved: batch });
  }
  const yoursCount = kept.filter((k) => k.inYours).length;
  return {
    at: new Date(row.at).toISOString(),
    best: args.roles.map(() => null),
    ads: 0,
    resumeMean: state.resumeMean,
    resumeSd: state.resumeSd,
    overCutoff: yoursCount,
    yours: yoursCount,
    applied: kept.length - yoursCount,
    saved: rowsWritten,
    removed: 0,
  };
}

async function saveMatches(db: Queryable, userId: string, batch: KeptMatch[]): Promise<number> {
  const result = (await db.query(SAVE_SQL, [userId, batch.map((k) => k.id), batch.map((k) => k.score)])) as { rowCount?: number | null };
  return result.rowCount ?? 0;
}

// Every open job's features and evidence for the user, saving nothing: what retraining learns from.
export async function loadJobFeatures(db: Queryable, args: ScoringArgs): Promise<ScoredJob[]> {
  const { rows } = await db.query<ScoredJob>(
    `${scoredCtes(args.roles.length)}
     select g.id as job_id, g.evidence, g.role_match, g.title_match, g.resume_fit_vs_your_average,
            g.level_gap, g.not_your_level
     from graded g`,
    statementParams(args),
  );
  return rows;
}

function statementParams(args: ScoringArgs): unknown[] {
  const fixedParams: Record<(typeof FIXED_PARAM_NAMES)[number], unknown> = {
    user_id: args.userId,
    use_profile: args.useProfile,
    min_yours: args.formula.minYours,
    grade: args.grade,
    person_stage: args.stage,
    cutoff: args.formula.cutoff,
    starting_point: args.formula.startingPoint,
  };
  return [
    ...FIXED_PARAM_NAMES.map((name) => fixedParams[name]),
    ...FEATURES.map((feature) => args.formula.weights[feature]),
    ...args.roles.map((role) => role.summary),
    ...args.roles.map((role) => baseTitle(role.title)),
  ];
}

// The statement's common part: params, applied, then graded: every open job with its features, evidence and score.
// Since: only the jobs changed after the last full run, graded against its averages (an incremental run).
function scoredCtes(roleCount: number, changedOnly = false): string {
  const comma = roleCount > 0 ? "," : "";
  const roleMatchSql = roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${eachRole(roleCount, (i) => `s.s${i}`, ", ")}), 0.0)`;
  const titleMatchSql = roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${eachRole(roleCount, (i) => `s.t${i}`, ", ")}), 0.0)`;
  const gradeParam = fixedParam("grade");
  // SCORE_CURVE's score for an evidence total, as matchScore works it out.
  const pieces = SCORE_PIECES.toReversed().map(
    ({ from, a, b, c, d }) =>
      `when c.evidence >= ${from} then ${a} + (c.evidence - ${from}) * (${b} + (c.evidence - ${from}) * (${c} + (c.evidence - ${from}) * ${d}))`,
  );
  const scoreSql = `(case when c.evidence >= ${SCORE_CURVE.at(-1)![0]} then ${SCORE_CURVE.at(-1)![1]} ${pieces.join(" ")} else ${SCORE_CURVE[0]![1]} end)`;
  return `
with params as (
  select ${FIXED_PARAM_NAMES.map((name, i) => `$${i + 1}::${FIXED_PARAM_TYPES[name]} as ${name}`).join(", ")},
         ${FEATURES.map((feature, i) => `$${FIXED_PARAM_NAMES.length + 1 + i}::float8 as w_${feature}`).join(", ")}
),
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
sims as materialized (
  select j.id, f.stage,
         case when grades.g is null then null when lower(grades.g) > ${gradeParam} then lower(grades.g) - ${gradeParam}
              when upper(grades.g) - 1 < ${gradeParam} then upper(grades.g) - 1 - ${gradeParam} else 0 end as level_gap,
         ${eachRole(roleCount, (i) => `1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = $${FIRST_ROLE_PARAM + i}::text)) as s${i}`)}${comma}
         ${eachRole(roleCount, (i) => `1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = $${FIRST_ROLE_PARAM + roleCount + i}::text)) as t${i}`)}${comma}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p where p.id = ${fixedParam("user_id")} and ${fixedParam("use_profile")})) as resume
  from jobs j cross join lateral jsonb_to_record(j.raw_data->'facts') as f(level text, stage text, leads text)
  cross join lateral (select ${JOB_GRADES} as g) grades
  left join title_embeddings te on te.title = j.raw_data->>'clean_title'
  where j.summary_embedding is not null${changedOnly ? ` and j.changed_at > ${changedOnlyParam(roleCount, 0)}::timestamptz` : ""}
),
own as (
  ${
    changedOnly
      ? `select ${changedOnlyParam(roleCount, 1)}::float8 as resume_mean, ${changedOnlyParam(roleCount, 2)}::float8 as resume_sd`
      : `select count(s.resume)::int as ads, avg(s.resume order by s.id) as resume_mean, stddev_pop(s.resume order by s.id) as resume_sd${comma}
         ${eachRole(roleCount, (i) => `max(s.s${i}) as best${i}`)}
  from sims s`
  }
),
featured as (
  select s.id, s.level_gap, ${roleMatchSql} as role_match, ${titleMatchSql} as title_match,
         case when s.resume is null or not (o.resume_sd > 0) then 0.0 else (s.resume - o.resume_mean) / o.resume_sd end as resume_fit_vs_your_average,
         coalesce(s.level_gap >= 2 or s.level_gap <= -2, false)
           or (s.stage is null and params.person_stage in ('early', 'final'))
           or coalesce(s.stage = 'internship' and params.person_stage = 'graduated', false)
           or coalesce(s.stage = 'graduate' and (params.person_stage = 'early' or params.grade >= 2), false) as not_your_level
  from sims s cross join own o cross join params
),
scored as (
  select f.*, least(${EVIDENCE_LIMIT}, greatest(-${EVIDENCE_LIMIT},
           params.starting_point + ${weightColumn("roleMatch")} * f.role_match + ${weightColumn("titleMatch")} * f.title_match
           + ${weightColumn("resumeFitVsYourAverage")} * f.resume_fit_vs_your_average
           + ${weightColumn("notYourLevel")} * f.not_your_level::int)) as evidence
  from featured f cross join params
),
graded as materialized (
  select c.*, round(${scoreSql}::numeric)::smallint as score
  from scored c
)`;
}
