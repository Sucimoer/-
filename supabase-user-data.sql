-- =========================================================
--  澪鸢 · 账户数据表修正脚本
--  用途：让「收藏 / 历史 / 搜索记录」能真正写进 Supabase 并长期保留
--  用法：Supabase 控制台 → SQL Editor → 整段粘贴 → Run（只需执行一次）
--  执行后原来的记录不会被删除，只是把缺的列和权限补齐
-- =========================================================

-- 1. 表不存在就建表
create table if not exists public.user_data (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  favorites  jsonb not null default '[]'::jsonb,
  history    jsonb not null default '[]'::jsonb,
  searches   jsonb not null default '[]'::jsonb,
  avatar     text  not null default '',
  updated_at timestamptz not null default now()
);

-- 2. 老表缺列就补列（这是“写入静默失败、隔天记录全空”的最常见原因）
alter table public.user_data add column if not exists favorites  jsonb not null default '[]'::jsonb;
alter table public.user_data add column if not exists history    jsonb not null default '[]'::jsonb;
alter table public.user_data add column if not exists searches   jsonb not null default '[]'::jsonb;
alter table public.user_data add column if not exists avatar     text  not null default '';
alter table public.user_data add column if not exists updated_at timestamptz not null default now();

-- 3. 开启行级权限，并且允许“本人读写自己的那一行”
--    （只有 INSERT 没有 UPDATE 时，页面改写会失败，看起来就像记录被重置）
alter table public.user_data enable row level security;

drop policy if exists "user_data_own" on public.user_data;
create policy "user_data_own" on public.user_data
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 4. 补授权
grant select, insert, update, delete on public.user_data to authenticated;

-- 5. 自查：执行完看一眼列类型，favorites/history/searches 必须是 jsonb
--    如果显示 text，说明是老表遗留，需要先改成 jsonb（见下方注释）
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'user_data'
order by ordinal_position;

-- 若上一步发现 favorites / history / searches 是 text 类型，再单独执行（会先转成 jsonb）：
-- alter table public.user_data
--   alter column favorites type jsonb using coalesce(nullif(favorites,'')::jsonb, '[]'::jsonb),
--   alter column history   type jsonb using coalesce(nullif(history,'')::jsonb,   '[]'::jsonb),
--   alter column searches  type jsonb using coalesce(nullif(searches,'')::jsonb,  '[]'::jsonb);