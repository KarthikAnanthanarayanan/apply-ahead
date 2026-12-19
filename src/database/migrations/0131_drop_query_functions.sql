-- The server runs each of its queries' SQL itself on its pg pool (database/queries), so the functions that held that SQL
-- go. The trigger functions stay: the database runs them on every save of a job.

drop function feed_jobs(integer, timestamptz, uuid, text[], uuid, text[], text[], text[]);
drop function match_view_counts(uuid, text[], text[], text[]);
drop function feed_count(text[], text[], text[], text[]);
drop function list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]);
drop function job_passes(text, text, text, text[], text[], text[]);
drop function job_kinds();
drop function match_cards(uuid, uuid[]);
drop function matches_stale(uuid);
drop function record_jobs_seen(uuid, uuid[]);
drop function yours_positions(uuid, uuid[]);
drop function record_apply(uuid, uuid);
drop function add_resume(uuid, text, text, integer);
drop function retire_older_resumes(uuid);
drop function unembedded_job_contents(text[], text, integer);
drop function unembedded_job_summaries(text[], text, integer);
drop function save_job_content_embeddings(text[], text[]);
drop function save_job_summary_embeddings(text[], text[], text[]);
