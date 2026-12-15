-- JSON blobs become columns of one type each.

-- jobs.raw_data's texts get columns of their own. A description is kept only for the boards whose listing has none
-- (it's fetched job by job, and read back the next night); every other board's comes with its listing.
-- Moving them changes no job: jobs_changed_at is off meanwhile, so no user's matches go stale.
alter table jobs disable trigger jobs_changed_at;
drop trigger jobs_content_embedding on jobs;
drop trigger jobs_summary_embedding on jobs;
alter table jobs add column description text, add column ad text, add column level text, add column content_key text,
  add column clean_title text;
update jobs j set
  description = case when (select c.job_board from companies c where c.id = j.company_id)
                          in ('workday', 'bamboohr', 'jobadder', 'rippling', 'smartrecruiters', 'oracle')
                     then j.raw_data->>'description' end,
  ad = j.raw_data->>'ad',
  level = j.raw_data->>'level',
  content_key = j.raw_data->>'content_key',
  clean_title = j.raw_data->>'clean_title';
alter table jobs drop column raw_data;
alter table jobs enable trigger jobs_changed_at;

create index jobs_content_key_idx on jobs (content_key);
create index jobs_unembedded_content_idx on jobs (content_key, id) where content_embedding is null and content_key is not null;
create index jobs_clean_title_idx on jobs (clean_title);
create index jobs_unembedded_summary_idx on jobs (clean_title) where summary_embedding is null and clean_title is not null;

create or replace function set_job_content_embedding() returns trigger language plpgsql set search_path = public, extensions as $$
begin
  if tg_op = 'UPDATE' and new.content_key is not distinct from old.content_key then
    return new;
  end if;
  new.content_embedding := (
    select j.content_embedding from jobs j where j.content_key = new.content_key and j.content_embedding is not null limit 1
  );
  return new;
end;
$$;

create or replace function set_job_summary_embedding() returns trigger language plpgsql set search_path = public, extensions as $$
begin
  if tg_op = 'UPDATE' and new.clean_title is not distinct from old.clean_title and new.level is not distinct from old.level then
    return new;
  end if;
  new.summary_embedding := (
    select j.summary_embedding from jobs j
    where j.clean_title = new.clean_title and j.level is not distinct from new.level and j.summary_embedding is not null
    limit 1
  );
  return new;
end;
$$;

create trigger jobs_content_embedding before insert or update of content_key on jobs
  for each row execute function set_job_content_embedding();
create trigger jobs_summary_embedding before insert or update of clean_title, level on jobs
  for each row execute function set_job_summary_embedding();

-- profiles.scored_state: what the user's last full scoring run scored with, and when it last read the jobs.
alter table profiles add column scored_key text, add column scored_at timestamptz, add column resume_mean double precision,
  add column resume_sd double precision;
update profiles set scored_key = scored_state->>'key', scored_at = (scored_state->>'at')::timestamptz,
  resume_mean = (scored_state->>'resumeMean')::double precision, resume_sd = (scored_state->>'resumeSd')::double precision
where scored_state is not null;
alter table profiles drop column scored_state;

-- profiles.skills: a list of texts, like wanted_roles.
alter table profiles add column skill_list text[] not null default '{}';
update profiles set skill_list = array(select jsonb_array_elements_text(skills)) where skills <> '[]';
alter table profiles drop column skills;
alter table profiles rename column skill_list to skills;

-- match_models.weights: a column for each signal scored.
alter table match_models add column role_match double precision, add column resume_fit_vs_your_average double precision,
  add column title_match double precision, add column not_your_level double precision;
update match_models set role_match = (weights->>'roleMatch')::double precision,
  resume_fit_vs_your_average = (weights->>'resumeFitVsYourAverage')::double precision,
  title_match = (weights->>'titleMatch')::double precision, not_your_level = (weights->>'notYourLevel')::double precision;
alter table match_models drop column weights;

-- resumes.gemini_profile: without the summary, which nothing reads.
update resumes set gemini_profile = gemini_profile - 'summary' where gemini_profile ? 'summary';
