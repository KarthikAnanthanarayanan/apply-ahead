-- Every matching run is a full run: the state only incremental runs read goes. scored_at stays for areMatchesStale.
alter table profiles drop column scored_key, drop column resume_mean, drop column resume_sd;
