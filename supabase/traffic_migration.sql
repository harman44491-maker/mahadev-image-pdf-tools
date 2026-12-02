-- Optional: persistent visitor analytics table.
-- Run this once in Supabase SQL Editor. The backend works without it too
-- (falls back to a server-side traffic.json counter).
create table if not exists public.site_visits (
  id uuid primary key default gen_random_uuid(),
  path text not null default '/',
  created_at timestamptz not null default now()
);

create index if not exists site_visits_created_at_idx on public.site_visits (created_at desc);

alter table public.site_visits enable row level security;

-- Only the service-role backend may read/write visitor rows.
drop policy if exists "service role full access" on public.site_visits;
create policy "service role full access"
  on public.site_visits for all
  to service_role
  using (true) with check (true);
