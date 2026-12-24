create index jobs_open_counts_idx on jobs (company_name) include (title, state, work_mode, employment_type)
  where apply_url is distinct from '';
