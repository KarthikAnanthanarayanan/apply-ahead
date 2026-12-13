-- unembedded_job_contents returns each job's ad, the only part of raw_data the embedding reads, rather than all of it.

drop function unembedded_job_contents(text[], text, integer);
create function unembedded_job_contents(p_keys text[] default null, p_after text default null, p_limit integer default null)
returns table (content_key text, title text, ad text)
language sql stable set search_path = public as $$
  select distinct on (j.raw_data->>'content_key') j.raw_data->>'content_key', j.title, j.raw_data->>'ad'
  from jobs j
  where j.content_embedding is null
    and j.raw_data ? 'content_key'
    and (p_keys is null or j.raw_data->>'content_key' = any (p_keys))
    and (p_after is null or j.raw_data->>'content_key' > p_after)
  order by j.raw_data->>'content_key', j.id
  limit p_limit;
$$;
revoke all on function unembedded_job_contents(text[], text, integer) from public;
