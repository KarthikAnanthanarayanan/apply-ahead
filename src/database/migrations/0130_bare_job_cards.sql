-- A job card holds only what the page shows: feed_jobs, list_matches and match_cards no longer say whether a job is one
-- of the 20 posted most recently (is_fresh), so fresh_job_ids goes.

drop function feed_jobs(integer, timestamptz, uuid, text[], uuid, text[], text[], text[]);
drop function list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]);
drop function match_cards(uuid, uuid[]);
drop function fresh_job_ids();

CREATE FUNCTION public.feed_jobs(p_limit integer, p_after_posted timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_exclude_user uuid DEFAULT NULL::uuid, p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, work_mode text, employment_type text, posted_at timestamp with time zone, pay text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url, j.work_mode, j.employment_type, j.posted_at, j.pay
  from jobs j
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

CREATE FUNCTION public.list_matches(p_user_id uuid, p_limit integer, p_view text DEFAULT 'open'::text, p_after_score smallint DEFAULT NULL::smallint, p_after_applied_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, match_score smallint, applied_at timestamp with time zone, work_mode text, employment_type text, posted_at timestamp with time zone, pay text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url,
         m.match_score, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.pay
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null and m.match_score is not null
          when 'yours' then m.applied_at is null and m.match_score is not null
          else false
        end
    and (p_view = 'applied' or p_after_job_id is null or (m.match_score, m.job_id) < (p_after_score, p_after_job_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           m.job_id desc
  limit p_limit;
$function$
;

CREATE FUNCTION public.match_cards(p_user_id uuid, p_job_ids uuid[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, match_score smallint, applied_at timestamp with time zone, work_mode text, employment_type text, posted_at timestamp with time zone, pay text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url,
         m.match_score, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.pay
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id and m.job_id = any (p_job_ids)
    and (m.match_score is not null or m.applied_at is not null)
  order by m.match_score desc nulls last, m.job_id desc;
$function$
;

revoke all on function feed_jobs(integer, timestamptz, uuid, text[], uuid, text[], text[], text[]) from public;
revoke all on function list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]) from public;
revoke all on function match_cards(uuid, uuid[]) from public;
