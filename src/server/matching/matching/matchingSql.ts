import { queryInParallel } from "../../../database/client.js";

export const YOURS_CUTOFF = 30;
export const MIN_YOURS = 250;

export async function scoreJobs(params: unknown[], query = queryInParallel): Promise<string> {
  const at = new Date().toISOString();
  await query(SCORE_ALL, params).catch((err) => {
    if (err.constraint !== "job_matches_job_id_fkey") throw err;
    return query(SCORE_ALL, params); // a job it read closed before its matches were saved: again, without that job
  });
  return at;
}

const SCORE_ALL = `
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
  where j.summary_embedding is not null and j.apply_url is distinct from '' -- '': closed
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
           $6::float8
           + $7::float8 * v.role_match
           + $9::float8 * v.title_match
           + $8::float8 * v.resume_fit
           + $10::float8 * v.wrong_level
         )) as evidence,

         round((100 / (1 + exp(-1.2 * (
           least(50, greatest(-50,
             $6::float8
             + $7::float8 * v.role_match
             + $9::float8 * v.title_match
             + $8::float8 * v.resume_fit
             + $10::float8 * v.wrong_level
           )) + 1.1326
         ))))::numeric)::smallint as score
  from validated v
),

-- 5. Pick jobs to keep: top/cutoff unapplied jobs + all already-applied jobs
-- All the user's matches are locked first, in the order recordJobsSeen locks them, so the two never deadlock
locked as (
  select job_id, applied_at
  from job_matches
  where user_id = $1::uuid
  order by job_id
  for update
),
applied as (
  select job_id as id
  from locked
  where applied_at is not null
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
  order by k.id -- locks new ones in that order too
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
)

-- 8. Clear match_score on stale non-applied feedback rows outside kept
update job_matches m
set match_score = null
where m.user_id = $1::uuid
  and m.applied_at is null
  and m.feedback_at is not null
  and m.match_score is not null
  and not exists (select 1 from kept k where k.id = m.job_id) -- outside of kept so kept is >= 250
`;
