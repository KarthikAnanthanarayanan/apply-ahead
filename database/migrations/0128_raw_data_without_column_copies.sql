-- A job's raw_data keeps only what has no column of its own: its ad, description, level, content_key and clean_title
-- (title_embeddings' key). Its level moves out of facts. Its summary is no longer saved: the embedding step builds it
-- from the job's row (jobSummaryText: its clean title, level and employment_type), so jobs share a summary embedding
-- when those three are alike, as they shared one when their saved summaries were.

drop trigger jobs_summary_embedding on jobs;
drop index jobs_summary_idx, jobs_unembedded_summary_idx;
drop function unembedded_job_summaries(text[], text, int), save_job_summary_embeddings(text[], text[]);

update jobs set raw_data = raw_data || jsonb_build_object('level', raw_data->'facts'->'level') where raw_data->'facts' ? 'level';

create index jobs_clean_title_idx on jobs ((raw_data->>'clean_title'));
create index jobs_unembedded_summary_idx on jobs ((raw_data->>'clean_title')) where summary_embedding is null and raw_data ? 'clean_title';

-- A saved job keeps its summary embedding while its clean title, level and employment_type stay the same, else takes
-- that of a job alike in all three, or none for the embedding step to fill.
create or replace function set_job_summary_embedding()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  if tg_op = 'UPDATE' and new.raw_data->>'clean_title' is not distinct from old.raw_data->>'clean_title'
     and new.raw_data->>'level' is not distinct from old.raw_data->>'level'
     and new.employment_type is not distinct from old.employment_type then
    return new;
  end if;
  new.summary_embedding := (
    select j.summary_embedding
    from jobs j
    where j.raw_data->>'clean_title' = new.raw_data->>'clean_title'
      and j.raw_data->>'level' is not distinct from new.raw_data->>'level'
      and j.employment_type is not distinct from new.employment_type
      and j.summary_embedding is not null
    limit 1
  );
  return new;
end;
$$;
create trigger jobs_summary_embedding
  before insert or update of raw_data, employment_type on jobs
  for each row execute function set_job_summary_embedding();

-- One job for each clean title, level and employment_type still without a summary embedding, with its title: of the
-- first p_limit clean titles (all of them, or those of p_clean_titles) after p_after in order.
create function unembedded_job_summaries(p_clean_titles text[] default null, p_after text default null, p_limit int default null)
returns table (clean_title text, title text, level text, employment_type text)
language sql
stable
set search_path = public
as $$
  select distinct on (j.raw_data->>'clean_title', j.raw_data->>'level', j.employment_type)
         j.raw_data->>'clean_title', j.title, j.raw_data->>'level', j.employment_type
  from jobs j
  where j.summary_embedding is null
    and j.raw_data->>'clean_title' in (
      select distinct u.raw_data->>'clean_title'
      from jobs u
      where u.summary_embedding is null
        and u.raw_data ? 'clean_title'
        and (p_clean_titles is null or u.raw_data->>'clean_title' = any (p_clean_titles))
        and (p_after is null or u.raw_data->>'clean_title' > p_after)
      order by 1
      limit p_limit
    )
  order by j.raw_data->>'clean_title', j.raw_data->>'level', j.employment_type, j.id;
$$;
revoke execute on function unembedded_job_summaries(text[], text, int) from public, anon, authenticated;
grant execute on function unembedded_job_summaries(text[], text, int) to service_role;

-- Gives every job without a summary embedding alike in clean title, level and employment_type to one of p_clean_titles,
-- p_levels and p_types its embedding, from p_embeddings (128-dimension vectors as text, in the same order). How many
-- jobs got one.
create function save_job_summary_embeddings(p_clean_titles text[], p_levels text[], p_types text[], p_embeddings text[])
returns int
language sql
set search_path = public, extensions
as $$
  with saved as (
    update jobs j
    set summary_embedding = e.embedding::halfvec
    from unnest(p_clean_titles, p_levels, p_types, p_embeddings) as e(clean_title, level, employment_type, embedding)
    where j.raw_data->>'clean_title' = e.clean_title
      and j.raw_data->>'level' is not distinct from e.level
      and j.employment_type is not distinct from e.employment_type
      and j.summary_embedding is null
    returning 1
  )
  select count(*)::int from saved;
$$;
revoke execute on function save_job_summary_embeddings(text[], text[], text[], text[]) from public, anon, authenticated;
grant execute on function save_job_summary_embeddings(text[], text[], text[], text[]) to service_role;
