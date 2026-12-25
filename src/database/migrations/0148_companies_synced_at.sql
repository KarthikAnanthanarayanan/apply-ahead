alter table companies add column synced_at timestamptz;
update companies set synced_at = case when fetch_failures = 0 and emptied_at is null then timestamptz '2026-12-25 03:00+11' else now() - interval '3 days' end;
