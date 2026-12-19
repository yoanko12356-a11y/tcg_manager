-- Stage 2 step 4: group chat.
-- Run in the Supabase SQL editor after 001_user_data.sql and 002_groups.sql. Safe to run again.
--
-- Rules (decided with the user, 2026-12-19):
-- - A message has text and/or cards attached from the card search (up to 10 cards).
-- - The sender can unsend ("送信取消") a message. There is no editing.
--   The owner, and members given the new "delete_messages" permission, can also remove other people's messages.
--   A removed message keeps its place and shows that it was removed; its text and cards are erased.
-- - Read counts like LINE: each member's last read message is stored, and every member of the group
--   can see how many others have read each message.
-- - Only current members read and send. A member who left keeps their old messages in the group.
-- - A message sent twice (resend after a network error) is stored once, keyed by the sender's client id.

-- ---------- permission list: add "delete_messages" ----------
alter table public.group_members drop constraint if exists group_members_permissions_check;
alter table public.group_members add constraint group_members_permissions_check
  check (permissions <@ array['rename', 'invite', 'remove', 'delete_messages']::text[]);

-- ---------- tables ----------
create table if not exists public.group_messages (
  id         bigint      generated always as identity primary key,
  group_id   uuid        not null references public.groups (id) on delete cascade,
  sender_id  uuid        not null references auth.users (id) on delete cascade,
  client_id  uuid        not null,
  body       text        not null default '' check (char_length(body) <= 2000),
  cards      jsonb       not null default '[]'::jsonb check (jsonb_typeof(cards) = 'array' and jsonb_array_length(cards) <= 10),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid,
  unique (sender_id, client_id),
  -- A live message must have something in it; a removed one keeps nothing.
  check (case when deleted_at is null then btrim(body) <> '' or jsonb_array_length(cards) > 0
              else body = '' and cards = '[]'::jsonb end)
);
create index if not exists group_messages_group_idx on public.group_messages (group_id, id desc);

create table if not exists public.group_reads (
  group_id     uuid        not null references public.groups (id) on delete cascade,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  last_read_id bigint      not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (group_id, user_id)
);

alter table public.group_messages enable row level security;
alter table public.group_reads enable row level security;

drop policy if exists "members read messages" on public.group_messages;
create policy "members read messages" on public.group_messages
  for select to authenticated using (public.is_group_member(group_id));

drop policy if exists "members read reads" on public.group_reads;
create policy "members read reads" on public.group_reads
  for select to authenticated using (public.is_group_member(group_id));

-- All writes go through the functions below.
revoke all on public.group_messages, public.group_reads from anon, authenticated;
grant select on public.group_messages, public.group_reads to authenticated;

-- ---------- functions ----------
create or replace function public.tcg_require_member(gid uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_group_member(gid) then
    raise exception 'このグループのメンバーではありません。' using errcode = '42501';
  end if;
end;
$$;

-- Keeps only the fields the site shows for an attached card, and limits their size.
create or replace function public.tcg_clean_cards(raw jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'key',   left(c ->> 'key', 200),
           'name',  left(c ->> 'name', 120),
           'code',  left(c ->> 'code', 60),
           'image', case when c ->> 'image' ~ '^https://' then left(c ->> 'image', 500) end))), '[]'::jsonb)
  from (select value as c from jsonb_array_elements(case when jsonb_typeof(raw) = 'array' then raw else '[]'::jsonb end)
        where jsonb_typeof(value) = 'object' and coalesce(value ->> 'key', '') <> '' limit 10) s;
$$;

-- Sends a message. Sending the same client id again returns the stored message instead of a copy.
create or replace function public.send_message(gid uuid, cid uuid, msg text, attached jsonb default '[]'::jsonb)
returns public.group_messages language plpgsql security definer set search_path = '' as $$
declare row public.group_messages;
begin
  perform public.tcg_require_member(gid);
  select * into row from public.group_messages m where m.sender_id = (select auth.uid()) and m.client_id = cid;
  if found then return row; end if;
  insert into public.group_messages (group_id, sender_id, client_id, body, cards)
  values (gid, (select auth.uid()), cid, coalesce(msg, ''), public.tcg_clean_cards(attached))
  returning * into row;
  -- Your own message counts as read.
  insert into public.group_reads (group_id, user_id, last_read_id) values (gid, (select auth.uid()), row.id)
  on conflict (group_id, user_id) do update set last_read_id = greatest(public.group_reads.last_read_id, excluded.last_read_id), updated_at = now();
  return row;
end;
$$;

-- Unsend (your own message) or remove (owner / "delete_messages" permission).
create or replace function public.delete_message(mid bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare msg public.group_messages;
begin
  select * into msg from public.group_messages m where m.id = mid;
  if not found then raise exception 'メッセージが見つかりません。' using errcode = 'P0002'; end if;
  perform public.tcg_require_member(msg.group_id);
  if msg.sender_id <> (select auth.uid()) then
    perform public.tcg_require_permission(msg.group_id, 'delete_messages');
  end if;
  update public.group_messages set body = '', cards = '[]'::jsonb, deleted_at = coalesce(deleted_at, now()),
         deleted_by = coalesce(deleted_by, (select auth.uid()))
  where id = mid;
end;
$$;

-- Marks messages up to mid as read. Never moves backwards.
create or replace function public.mark_read(gid uuid, mid bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.tcg_require_member(gid);
  insert into public.group_reads (group_id, user_id, last_read_id) values (gid, (select auth.uid()), greatest(mid, 0))
  on conflict (group_id, user_id) do update set last_read_id = greatest(public.group_reads.last_read_id, excluded.last_read_id), updated_at = now();
end;
$$;

-- Unread counts for the group list: messages from others after my last read one.
create or replace function public.my_unread_counts()
returns table (group_id uuid, unread bigint) language sql stable security definer set search_path = '' as $$
  select m.group_id, count(*)
  from public.group_members me
  join public.group_messages m on m.group_id = me.group_id
  left join public.group_reads r on r.group_id = me.group_id and r.user_id = me.user_id
  where me.user_id = (select auth.uid()) and me.left_at is null
    and m.sender_id <> me.user_id and m.deleted_at is null and m.id > coalesce(r.last_read_id, 0)
  group by m.group_id;
$$;

revoke all on function public.tcg_require_member(uuid), public.tcg_clean_cards(jsonb), public.send_message(uuid, uuid, text, jsonb),
  public.delete_message(bigint), public.mark_read(uuid, bigint), public.my_unread_counts() from public, anon;
grant execute on function public.send_message(uuid, uuid, text, jsonb), public.delete_message(bigint),
  public.mark_read(uuid, bigint), public.my_unread_counts() to authenticated;

-- ---------- live updates (Supabase Realtime) ----------
-- New messages, removals and read counts reach open screens without reloading. Row Level Security still applies.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'group_messages') then
      alter publication supabase_realtime add table public.group_messages;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'group_reads') then
      alter publication supabase_realtime add table public.group_reads;
    end if;
  end if;
end $$;
