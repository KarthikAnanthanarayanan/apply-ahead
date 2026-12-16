import { queryInParallel } from "../client.js";
import type { Feature, Model } from "../../server/src/matching/matching/matchFormula.js";
import type { PersonStage } from "../../server/src/matching/profile/helpers/personStageAndGrade.js";

// Yours is every job not applied to scoring YOURS_CUTOFF or more, topped up with the next best to MIN_YOURS.
export const YOURS_CUTOFF = 30;
export const MIN_YOURS = 250;

// What one user's matching statement scores by.
export interface MatchingArgs {
  userId: string;
  summaries: (string | null)[]; // each role's summary (at most 5), null while it has no embedding
  titles: string[]; // each role's baseTitle
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: every resumeFitVsYourAverage is 0
  grade: number; // personGrade, 0 to 3
  stage: PersonStage;
  model: Model;
}

// When a run read the jobs: now(), or just before the oldest other transaction that has written or is running a
// statement, so a job it commits after the run still counts as changed since.
export const RUN_AT = `least(now(), (select min(xact_start) - interval '1 millisecond' from pg_stat_activity
  where backend_type = 'client backend' and pid <> pg_backend_pid() and (backend_xid is not null or state = 'active')))`;

// Every job graded for one user. $1 the user, $2 whether their profile embedding is current, $3 their grade, $4 their
// stage, $5 the model's starting point, $6-$9 its weights (roleMatch, resumeFitVsYourAverage, titleMatch, notYourLevel),
// $10 the roles' summaries, $11 their titles.
const GRADED = `
with
-- The jobs the user applied to.
applied as (
  select m.job_id as id
  from job_matches m
  where m.user_id = $1::uuid and m.applied_at is not null
),
-- Each job's stage, grades above the user's, and similarity to each role's summary (s1-s5) and title (t1-t5) and to the
-- user's profile. Each of the user's embeddings is a subquery run once, so the jobs are read in parallel.
sims as (
  select j.id,
         case when j.employment_type in ('internship', 'graduate') then j.employment_type end as stage,
         case when g.low > $3::int then g.low - $3 when g.high < $3 then g.high - $3 when g.kind is not null then 0 end as level_gap,
         1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($10::text[])[1])) as s1,
         1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($10::text[])[2])) as s2,
         1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($10::text[])[3])) as s3,
         1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($10::text[])[4])) as s4,
         1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($10::text[])[5])) as s5,
         1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($11::text[])[1])) as t1,
         1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($11::text[])[2])) as t2,
         1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($11::text[])[3])) as t3,
         1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($11::text[])[4])) as t4,
         1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($11::text[])[5])) as t5,
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p where p.id = $1 and $2::boolean)) as resume
  from jobs j
  left join title_embeddings te on te.title = j.clean_title
  left join (values ('internship', 0, 0), ('graduate', 0, 0), ('entry', 0, 1), ('mid', 2, 2), ('senior', 3, 3)) as g (kind, low, high)
    on g.kind = case when j.employment_type in ('internship', 'graduate') then j.employment_type else j.level end
  where j.summary_embedding is not null
),
-- The user's profile similarity over every ad: how many ads, the mean and the sd.
own as (
  select count(s.resume)::int as ads, avg(s.resume order by s.id) as resume_mean, stddev_pop(s.resume order by s.id) as resume_sd
  from sims s
),
-- Each job's features (FEATURES), evidence total held within 50 of 0 (evidenceTotal) and score (matchScore).
graded as (
  select s.id, s.level_gap, f.*, e.evidence, round((100 / (1 + exp(-1.2 * (e.evidence + 1.1326))))::numeric)::smallint as score
  from sims s
  cross join own o
  cross join lateral (
    select coalesce(greatest(s.s1, s.s2, s.s3, s.s4, s.s5), 0) as role_match,
           coalesce(greatest(s.t1, s.t2, s.t3, s.t4, s.t5), 0) as title_match,
           case when s.resume is null or not (o.resume_sd > 0) then 0.0 else (s.resume - o.resume_mean) / o.resume_sd end as resume_fit,
           coalesce(abs(s.level_gap) >= 2, false)
             or (s.stage is null and $4::text in ('early', 'final'))
             or coalesce(s.stage = 'internship' and $4 = 'graduated', false)
             or coalesce(s.stage = 'graduate' and ($4 = 'early' or $3 >= 2), false) as not_your_level
  ) f
  cross join lateral (
    select least(50, greatest(-50, $5::float8 + $6::float8 * f.role_match + $8::float8 * f.title_match
                                    + $7::float8 * f.resume_fit + $9::float8 * f.not_your_level::int)) as evidence
  ) e
)`;

// Every job graded, then Yours and the jobs applied to, with the run's numbers.
const SCORE_ALL = `${GRADED},
-- Every job not applied to, best first.
ranked as (
  select g.id, g.score, row_number() over (order by g.score desc, g.evidence desc, g.id desc) as rank
  from graded g
  where g.id not in (select a.id from applied a)
),
-- Yours, then the jobs applied to.
kept as (
  select r.id, r.score, true as in_yours from ranked r where r.score >= ${YOURS_CUTOFF} or r.rank <= ${MIN_YOURS}
  union all
  select g.id, g.score, false from graded g where g.id in (select a.id from applied a)
)
select o.ads, o.resume_mean as "resumeMean", o.resume_sd as "resumeSd", to_json(${RUN_AT}) #>> '{}' as at,
       (select count(*)::int from ranked r where r.score >= ${YOURS_CUTOFF}) as "overCutoff",
       (select coalesce(json_agg(json_build_array(k.id, k.score, k.in_yours) order by k.in_yours desc, k.score desc, k.id desc), '[]')
        from kept k) as kept
from own o`;

// Saves these matches, writing a row only when its score changes.
const SAVE_MATCHES = `insert into job_matches as m (user_id, job_id, match_score)
  select $1, k.id, k.score from unnest($2::uuid[], $3::smallint[]) as k (id, score)
  on conflict (user_id, job_id) do update set match_score = excluded.match_score
  where m.match_score is distinct from excluded.match_score`;

// Takes every match not applied to and not in $2 out of Yours: deleted, or unscored when it holds feedback.
const REMOVE_MATCHES = `with gone as (
    delete from job_matches where user_id = $1 and applied_at is null and feedback_at is null and not (job_id = any ($2::uuid[]))
    returning 1
  ), unscored as (
    update job_matches set match_score = null
    where user_id = $1 and applied_at is null and feedback_at is not null and match_score is not null and not (job_id = any ($2::uuid[]))
    returning 1
  )
  select ((select count(*) from gone) + (select count(*) from unscored))::int as removed`;

const params = ({ userId, useProfile, grade, stage, model: { startingPoint, weights }, summaries, titles }: MatchingArgs) => [
  userId,
  useProfile,
  grade,
  stage,
  startingPoint,
  weights.roleMatch,
  weights.resumeFitVsYourAverage,
  weights.titleMatch,
  weights.notYourLevel,
  summaries,
  titles,
];

// Grades every job for the user, saves Yours and the jobs applied to, and takes out the rest. Returns e.g.
// { ads: 17143, resumeMean: 0.63, resumeSd: 0.036, at: "2026-12-16T01:02:03.456789+00:00", overCutoff: 240, yours: 250,
// applied: 1, saved: 12, removed: 3 }.
export async function scoreAndSave(args: MatchingArgs, query = queryInParallel) {
  type Kept = [id: string, score: number, inYours: boolean][];
  type Stats = { ads: number; resumeMean: number | null; resumeSd: number | null; at: string; overCutoff: number };
  const { rows } = await query<Stats & { kept: Kept }>(SCORE_ALL, params(args));
  const { kept, ...stats } = rows[0]!;
  const ids = kept.map(([id]) => id);
  const [saved, removed] = await Promise.all([
    query(SAVE_MATCHES, [args.userId, ids, kept.map(([, score]) => score)]),
    query<{ removed: number }>(REMOVE_MATCHES, [args.userId, ids]),
  ]);
  const yours = kept.filter(([, , inYours]) => inYours).length;
  return { ...stats, yours, applied: kept.length - yours, saved: saved.rowCount ?? 0, removed: removed.rows[0]!.removed };
}

// Every job's features and evidence for the user, saving nothing: what retraining learns from. Returns e.g.
// [{ job_id, evidence: 1.2, level_gap: 0, roleMatch: 0.93, titleMatch: 0.88, resumeFitVsYourAverage: 0.4, notYourLevel: 0 }].
export async function loadJobFeatures(args: MatchingArgs, query = queryInParallel) {
  const { rows } = await query<{ job_id: string; evidence: number; level_gap: number | null } & Record<Feature, number>>(
    `${GRADED}
select g.id as job_id, g.evidence, g.level_gap, g.role_match as "roleMatch", g.title_match as "titleMatch",
       g.resume_fit as "resumeFitVsYourAverage", g.not_your_level::int as "notYourLevel"
from graded g`,
    params(args),
  );
  return rows;
}
