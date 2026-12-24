create table if not exists public.user_data (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  favorites  jsonb not null default '[]'::jsonb,
  history    jsonb not null default '[]'::jsonb,
  searches   jsonb not null default '[]'::jsonb,
  avatar     text  not null default '',
  updated_at timestamptz not null default now()
);

alter table public.user_data add column if not exists favorites  jsonb not null default '[]'::jsonb;
alter table public.user_data add column if not exists history    jsonb not null default '[]'::jsonb;
alter table public.user_data add column if not exists searches   jsonb not null default '[]'::jsonb;
alter table public.user_data add column if not exists avatar     text  not null default '';
alter table public.user_data add column if not exists updated_at timestamptz not null default now();

alter table public.user_data enable row level security;

drop policy if exists "user_data_own" on public.user_data;
create policy "user_data_own" on public.user_data
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select, insert, update, delete on public.user_data to authenticated;

select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'user_data'
order by ordinal_position;
