-- A job's pay is saved as its ad writes it ("$90,000 - $110,000 + super"), and its level is read by fewer rules. Pay
-- saved as numbers is dropped, and every job is saved again by the next ingest, which reads both afresh.

update jobs set raw_data = raw_data #- '{facts,pay}' where jsonb_typeof(raw_data->'facts'->'pay') = 'object';
update jobs set content_hash = null;
