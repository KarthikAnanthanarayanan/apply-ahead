create index jobs_open_search_idx on jobs (posted_at desc, id desc)
  include (title, company_name, city, state, work_mode, employment_type)
  where apply_url is distinct from '';
drop index jobs_open_feed_idx;
