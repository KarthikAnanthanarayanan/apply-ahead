-- The certifications the resume names ("AWS Certified Solutions Architect – Associate", "First Aid certificate"), one short
-- line each, kept apart from skills and achievements. They come from the resume parse and the user edits them.
alter table profiles add column certifications jsonb not null default '[]' check (jsonb_typeof(certifications) = 'array');
