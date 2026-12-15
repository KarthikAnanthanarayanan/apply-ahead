-- One resumes row per user: a new upload replaces it (an upsert on user_id), and the day's parses are counted on the row.
delete from resumes r using resumes newer
where newer.user_id = r.user_id and (newer.uploaded_at, newer.id) > (r.uploaded_at, r.id);

drop index resumes_user_file_hash_idx;
drop index resumes_user_latest_idx;

alter table resumes
  add constraint resumes_user_id_key unique (user_id),
  add column parses_today integer not null default 0,
  add column parse_window_started_at timestamptz;
