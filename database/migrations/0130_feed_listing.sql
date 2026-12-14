-- feed_jobs says whether each job is Prosple's (listing: its Apply link opens the role's listing on a job site, not the
-- employer's own page), so a feed page is one query instead of a second lookup of its job ids.

drop function feed_jobs(integer, timestamptz, uuid, text[], uuid, text[], text[], text[]);

CREATE FUNCTION public.feed_jobs(p_limit integer, p_after_posted timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_exclude_user uuid DEFAULT NULL::uuid, p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, work_mode text, employment_type text, posted_at timestamp with time zone, is_fresh boolean, pay text, listing boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.pay, c.job_board = 'prosple'
  from jobs j
  join companies c on c.id = j.company_id
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id
                          and (m.match_score is not null or m.applied_at is not null)))
    and (p_after_id is null or (j.posted_at, j.id) < (p_after_posted, p_after_id))
  order by j.posted_at desc, j.id desc
  limit p_limit;
$function$
;

revoke all on function feed_jobs(integer, timestamptz, uuid, text[], uuid, text[], text[], text[]) from public;
