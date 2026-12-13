-- Summaries no longer name a field or cut a title by word lists (signals.ts), so every saved one is of the old kind: each
-- user's roles go back to having no summary, which the worker works out again when it starts (fillMissingSummaries), and
-- the old summaries' embeddings go. Ingest saves every job again with its new summary and title.
update profiles set role_summaries = array_fill(null::text, array[cardinality(role_summaries)]) where cardinality(role_summaries) > 0;
delete from role_summaries where summary like '%. Field: %';
update jobs set content_hash = null;
