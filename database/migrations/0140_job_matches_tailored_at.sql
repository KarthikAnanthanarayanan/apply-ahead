-- When the user last asked for the match's Tailor prompt: set just before the prompt is sent back.
alter table job_matches add column tailored_at timestamptz;
