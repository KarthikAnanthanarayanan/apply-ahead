import { queryInParallel } from "../../../../database/client.js";
import type { Feature } from "../matching/matchFormula.js";

// A job with a lesson has its label, weight and time; one without has none of them.
export type TrainingJob = { job_id: string } & Record<Feature, number> &
  ({ label: "GOOD" | "BAD"; weight: number; at: Date } | { label: null; weight: null; at: null });

// Takes matchingArgs' parameters, all but the model's ($4-$8).
export async function loadTrainingJobs(params: unknown[], query = queryInParallel) {
  const [userId, grade, stage, , , , , , summaries, titles] = params;
  const { rows } = await query<TrainingJob>(TRAINING_JOBS, [userId, grade, stage, summaries, titles]);
  return rows;
}

// Users who can teach: accounts over a day old with feedback, each with how many applies they made since $1.
export const TEACHERS = `
select m.user_id,
       count(*) filter (where m.applied_at is not null and m.feedback_at >= $1::timestamptz)::int as new_applies
from job_matches m
join auth.users u on u.id = m.user_id
where m.feedback_at is not null
  and u.created_at < now() - interval '1 day'
group by m.user_id
`;

// Steps 1-3 are matchingSql.ts's: every job's features as matching scores them, with the user's lesson on it.
const TRAINING_JOBS = `
with
-- 1. Best role, title, and resume similarity per job
sims as (
  select j.id,
         j.employment_type,
         j.level,
         greatest(
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($4::text[])[1])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($4::text[])[2])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($4::text[])[3])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($4::text[])[4])),
           1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ($4::text[])[5])),
           0
         ) as role_match,
         greatest(
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($5::text[])[1])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($5::text[])[2])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($5::text[])[3])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($5::text[])[4])),
           1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ($5::text[])[5])),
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

-- 4. The user's feedback, with the applies within a minute either side of each (more than 3 is clicking, not choosing)
feedback as (
  select m.job_id,
         m.applied_at,
         m.feedback_at,
         m.best_pos,
         m.seen_count,
         count(m.applied_at) over (order by m.feedback_at range between interval '1 minute' preceding and interval '1 minute' following) as applies_near
  from job_matches m
  where m.user_id = $1::uuid
    and m.feedback_at is not null
    and m.job_id in (select id from sims)
),

-- 5. The user's 25 newest lessons: an apply is GOOD, weighted log2(place + 1) up to 3 (a job found further down counts
--    more); a job seen in the top 20 in 2+ sessions and never applied to is a quarter-weight BAD
lessons as (
  select f.job_id,
         f.feedback_at as at,
         case when f.applied_at is not null then 'GOOD' else 'BAD' end as label,
         case when f.applied_at is null then 0.25 else least(3, coalesce(log(2, f.best_pos + 1.0), 3)) end::float8 as weight,
         row_number() over (order by f.feedback_at desc) as newest
  from feedback f
  where (f.applied_at is not null and f.applies_near <= 3)
     or (f.applied_at is null and f.seen_count >= 2 and f.best_pos <= 20)
)

-- 6. Every job's features, with its lesson when it has one
select v.id as job_id,
       v.role_match as "roleMatch",
       v.title_match as "titleMatch",
       v.resume_fit as "resumeFitVsYourAverage",
       v.wrong_level as "notYourLevel",
       l.label,
       l.weight,
       l.at
from validated v
left join lessons l on l.job_id = v.id and l.newest <= 25
`;
