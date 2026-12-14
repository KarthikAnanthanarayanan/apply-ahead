-- What raw_data no longer keeps goes: facts (its level moved to raw_data.level in 0128, and a job's stage is its
-- employment_type) and summary (built from the job's row when it's embedded). content_hash = null saves every job again
-- at the next ingest, which reads its level and job type afresh; a job whose clean title, level, employment_type and
-- content key stay the same keeps its embeddings.
update jobs set raw_data = raw_data - 'facts' - 'summary', content_hash = null;
