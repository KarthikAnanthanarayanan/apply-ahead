-- The jobs each user has tailored their resume for, and the AI they last opened the Tailor prompt in.
create table tailored_jobs (
  user_id uuid not null references profiles (id) on delete cascade,
  job_id  uuid not null references jobs (id) on delete cascade,
  ai      text not null check (ai in ('claude', 'chatgpt')),
  at      timestamptz not null default now(),
  primary key (user_id, job_id)
);
alter table tailored_jobs enable row level security; -- backend only: no browser access
