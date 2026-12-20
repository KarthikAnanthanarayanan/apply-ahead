alter table profiles add column email_at timestamptz not null default now();
