alter table jobs disable trigger jobs_changed_at;
alter table jobs add column content_halfvec halfvec(128);
alter table jobs alter column content_halfvec set storage plain;
alter table profiles add column profile_halfvec halfvec(128);

update jobs set content_halfvec = subvector(content_embedding, 1, 128)::halfvec(128) where content_embedding is not null;
update profiles set profile_halfvec = subvector(profile_embedding, 1, 128)::halfvec(128) where profile_embedding is not null;

alter table jobs drop column content_embedding;
alter table jobs rename column content_halfvec to content_embedding;
alter table profiles drop column profile_embedding;
alter table profiles rename column profile_halfvec to profile_embedding;
alter table jobs enable trigger jobs_changed_at;

create index jobs_unembedded_content_idx on jobs (content_key, id) where content_embedding is null and content_key is not null;
create index jobs_scoring_idx on jobs (id) include (employment_type, level, clean_title, summary_embedding, content_embedding)
  where summary_embedding is not null and apply_url is distinct from '';
