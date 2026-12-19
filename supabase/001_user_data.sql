-- TCG Manager: cloud save for decks / collection / wanted list.
-- Run once in Supabase Dashboard -> SQL Editor. Safe to run again.
-- Each user can only read and write their own rows (Row Level Security).

create table if not exists public.user_decks (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  deck_id    text        not null check (char_length(deck_id) between 1 and 100),
  data       jsonb,
  updated_at timestamptz not null,
  deleted    boolean     not null default false,
  primary key (user_id, deck_id),
  -- A live deck must have data; a deleted one keeps only its id and time.
  check (deleted or data is not null),
  check (data is null or pg_column_size(data) < 500000)
);

create table if not exists public.user_lists (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind in ('collection', 'favorite')),
  data       jsonb       not null default '{}'::jsonb,   -- { cardName: count }
  times      jsonb       not null default '{}'::jsonb,   -- { cardName: last change time }
  updated_at timestamptz not null,
  primary key (user_id, kind),
  check (jsonb_typeof(data) = 'object'),
  check (jsonb_typeof(times) = 'object'),
  check (pg_column_size(times) < 500000),
  check (pg_column_size(data) < 500000)
);

alter table public.user_decks enable row level security;
alter table public.user_lists enable row level security;

drop policy if exists "own decks" on public.user_decks;
create policy "own decks" on public.user_decks
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "own lists" on public.user_lists;
create policy "own lists" on public.user_lists
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Logged-out visitors get nothing.
revoke all on public.user_decks, public.user_lists from anon;
grant select, insert, update, delete on public.user_decks, public.user_lists to authenticated;
