-- My Assistant - database setup.
-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to run again (it won't delete anything).

-- One simple table: every module's data, stored as  key -> JSON value.
create table if not exists public.kv (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

-- Lock it down: with Row Level Security on and NO policies,
-- the public (publishable) key can't read or write anything.
-- Only the backend, using the SECRET key, can access it.
alter table public.kv enable row level security;

-- Give the backend (secret key = service_role) access. Newer Supabase projects
-- don't grant this automatically. The public roles get nothing.
grant select, insert, update, delete on table public.kv to service_role;
