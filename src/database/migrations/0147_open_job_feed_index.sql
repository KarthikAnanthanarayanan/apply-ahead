create index jobs_open_feed_idx on jobs (posted_at desc, id desc) include (title, company_name, state, work_mode, employment_type)
  where apply_url is distinct from '';
drop index jobs_open_counts_idx;
drop index jobs_feed_order_idx;
