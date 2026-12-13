-- raw_data loses the board's ad text keys nothing reads back: the ad is rebuilt from each night's fresh board data, and
-- only description is read from the database (for boards that fetch descriptions one job at a time). role_summaries
-- loses the summaries no profile has; confirming a profile embeds any it needs again. Neither is a real change to a
-- job, so changed_at stays.

alter table jobs disable trigger jobs_changed_at;
update jobs set raw_data = raw_data - array['descriptionPlain', 'content', 'content_html', 'lists', 'additionalPlain']
  where raw_data ?| array['descriptionPlain', 'content', 'content_html', 'lists', 'additionalPlain'];
alter table jobs enable trigger jobs_changed_at;

delete from role_summaries r where not exists (select 1 from profiles p where r.summary = any(p.role_summaries));
