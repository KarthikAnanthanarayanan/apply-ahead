import { queryInParallel } from "../../../../database/client.js";
import type { Model } from "./matchFormula.js";
import type { PersonStage } from "../profile/helpers/personStageAndGrade.js";

export const YOURS_CUTOFF = 30;
export const MIN_YOURS = 250;

export interface MatchingArgs {
  userId: string;
  summaries: (string | null)[];
  titles: string[];
  grade: number;
  stage: PersonStage;
  model: Model;
}

const params = ({ userId, grade, stage, model: { startingPoint, weights }, summaries, titles }: MatchingArgs) => [
  userId,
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

// When the run read the jobs: now(), or just before the oldest other transaction that has written or is running a
// statement, so a job it commits after the run still counts as changed since.
export const RUN_AT = `least(now(), (select min(xact_start) - interval '1 millisecond' from pg_stat_activity
  where backend_type = 'client backend' and pid <> pg_backend_pid() and (backend_xid is not null or state = 'active')))`;

export async function scoreJobs(args: MatchingArgs, query = queryInParallel): Promise<string> {
  const { rows } = await query<{ at: string }>(SCORE_ALL, params(args));
  return rows[0]!.at;
}

const SCORE_ALL = `
with
-- 1. Best role, title, and resume similarity per job
sims as (
  select j.id,
         j.employment_type,
         j.level,
         greatest(
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($9::text[])[1])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($9::text[])[2])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($9::text[])[3])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($9::text[])[4])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($9::text[])[5])),
           0
         ) as role_match,
         greatest(
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($10::text[])[1])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($10::text[])[2])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($10::text[])[3])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($10::text[])[4])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($10::text[])[5])),
           0
         ) as title_match,
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p where p.id = $1)) as resume
  from jobs j
  left join title_embeddings te on te.title = j.clean_title
  where j.summary_embedding is not null
),

-- 2. User's resume similarity baseline (1 row across all jobs)
own as (
  select avg(resume order by id) as resume_mean,
         stddev_pop(resume order by id) as resume_sd
  from sims
),

-- 3. Per-job resume fit (z-score, 0 without an ad or spread) and wrong_level (1 when not the user's level or stage)
validated as (
  select s.id,
         s.role_match,
         s.title_match,
         coalesce((s.resume - o.resume_mean) / nullif(o.resume_sd, 0), 0) as resume_fit,
         case
           when abs(
                  case
                    when s.employment_type in ('internship', 'graduate') then 0
                    when s.level = 'entry' then least($2::int, 1) -- entry takes grades 0 and 1
                    when s.level = 'mid' then 2
                    when s.level = 'senior' then 3
                  end - $2::int
                ) >= 2 -- 1 step diff is allowed, 2 is a level mismatch
             or (s.employment_type is null or s.employment_type not in ('internship', 'graduate')) and $3::text in ('early', 'final')
             or s.employment_type = 'internship' and $3::text = 'graduated'
             or s.employment_type = 'graduate' and ($3::text = 'early' or $2::int >= 2)
           then 1 else 0
         end as wrong_level
  from sims s
  cross join own o
),

-- 4. Pure scoring (0-100) before filtering
scored as (
  select v.id,
         least(50, greatest(-50,
           $4::float8
           + $5::float8 * v.role_match
           + $7::float8 * v.title_match
           + $6::float8 * v.resume_fit
           + $8::float8 * v.wrong_level
         )) as evidence,

         round((100 / (1 + exp(-1.2 * (
           least(50, greatest(-50,
             $4::float8
             + $5::float8 * v.role_match
             + $7::float8 * v.title_match
             + $6::float8 * v.resume_fit
             + $8::float8 * v.wrong_level
           )) + 1.1326
         ))))::numeric)::smallint as score
  from validated v
),

-- 5. Pick jobs to keep: top/cutoff unapplied jobs + all already-applied jobs
applied as (
  select job_id as id
  from job_matches
  where user_id = $1::uuid and applied_at is not null
),
ranked as (
  select id, score, row_number() over (order by score desc, evidence desc, id desc) as rank
  from scored
  where id not in (select id from applied)
),
kept as (
  select id, score from ranked where score >= ${YOURS_CUTOFF} or rank <= ${MIN_YOURS}
  union
  select sc.id, sc.score from scored sc join applied a on a.id = sc.id
),

-- 6. Sync job_matches
saved as (
  insert into job_matches as m (user_id, job_id, match_score)
  select $1::uuid, k.id, k.score from kept k
  on conflict (user_id, job_id) do update set match_score = excluded.match_score
  where m.match_score is distinct from excluded.match_score
),

-- 7. Delete stale unapplied, no-feedback job_matches rows outside the current kept 
deleted as (
  delete from job_matches m
  where m.user_id = $1::uuid
    and m.applied_at is null
    and m.feedback_at is null
    and not exists (select 1 from kept k where k.id = m.job_id)
),

-- 8. Clear match_score on stale non-applied feedback rows outside kept
unscored as (
  update job_matches m
  set match_score = null
  where m.user_id = $1::uuid
    and m.applied_at is null
    and m.feedback_at is not null
    and m.match_score is not null
    and not exists (select 1 from kept k where k.id = m.job_id)
)

-- 9. When the run read the jobs
select to_json(${RUN_AT}) #>> '{}' as at
`;
