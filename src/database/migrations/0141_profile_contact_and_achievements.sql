-- What the Tailor prompt puts on a resume besides the profile's matching details: the contact details the resume gives
-- (name, phone, email, location as city and state, LinkedIn, GitHub, website; a key is missing or null when not given)
-- and short achievement lines (awards, scholarships, leadership). Both come from the resume parse and the user edits them.
alter table profiles
  add column contact jsonb not null default '{}' check (jsonb_typeof(contact) = 'object'),
  add column achievements jsonb not null default '[]' check (jsonb_typeof(achievements) = 'array');
