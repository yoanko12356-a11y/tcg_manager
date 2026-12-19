-- TCG Manager: friends, one-to-one chat, and card hand-overs (run after 001–009).
--
-- Friends
-- - A friend request goes to someone in one of my groups, or to the owner of a friend code / link.
--   It counts only after the other person accepts, so both sides have agreed.
-- - Friends get a one-to-one chat. It is a row in "groups" with kind = 'dm', so messages, read marks,
--   unread counts, notifications and deck sharing work exactly as in a group. It has no invite,
--   owner powers or leaving. Ending the friendship (or blocking) closes it for both; becoming friends
--   again reopens it with its history.
-- - The name friends see is chosen in the profile. The Google name is never used by itself.
--
-- Hand-overs (譲渡)
-- - Off in every group until the creator turns it on; always available between friends.
-- - Each member decides per group / friend: send proposals (trade_send), receive them (trade_accept),
--   and let others see my collection (collection_visible). All three start off.
-- - No prices and no payments anywhere, on purpose. A proposal says which cards, how many, and whether
--   they are given, exchanged or lent (with a return date). It cannot be edited: changing anything
--   means a new proposal that has to be accepted again.
-- - Either side can cancel before the hand-over. Either side marks it done; within 3 days either side
--   can take that back. Every step is kept in trade_events, which nobody can change from the site.
-- - Collections change only after "done": each side's own browser applies its own change once
--   (claim_trade_effects). Lending changes nothing in the collections.
-- Safe to run more than once.

-- ---------- tables ----------
alter table public.groups add column if not exists kind text not null default 'group';
alter table public.groups drop constraint if exists groups_kind_check;
alter table public.groups add constraint groups_kind_check check (kind in ('group', 'dm'));
alter table public.groups add column if not exists dm_key text;
create unique index if not exists groups_dm_key_idx on public.groups (dm_key) where dm_key is not null;
alter table public.groups add column if not exists trade_enabled boolean not null default false;

alter table public.group_members add column if not exists trade_send boolean not null default false;
alter table public.group_members add column if not exists trade_accept boolean not null default false;
alter table public.group_members add column if not exists collection_visible boolean not null default false;

create table if not exists public.profiles (
  user_id      uuid        primary key references auth.users (id) on delete cascade,
  display_name text        not null check (char_length(btrim(display_name)) between 1 and 30),
  avatar_url   text        check (avatar_url is null or (char_length(avatar_url) < 1000 and avatar_url ~ '^https://')),
  friend_code  text        not null unique check (friend_code ~ '^[A-HJ-NP-Z2-9]{10}$'),
  created_at   timestamptz not null default now()
);

create table if not exists public.friendships (
  user_low     uuid        not null references auth.users (id) on delete cascade,
  user_high    uuid        not null references auth.users (id) on delete cascade,
  requested_by uuid        not null,
  status       text        not null default 'pending' check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,
  primary key (user_low, user_high),
  check (user_low < user_high and requested_by in (user_low, user_high))
);
create index if not exists friendships_high_idx on public.friendships (user_high);

create table if not exists public.user_blocks (
  blocker_id uuid        not null references auth.users (id) on delete cascade,
  blocked_id uuid        not null references auth.users (id) on delete cascade,
  blocked_name text      not null default '',
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

-- Read in the Supabase dashboard by the person who runs the site.
create table if not exists public.user_reports (
  id          bigint      generated always as identity primary key,
  reporter_id uuid        not null references auth.users (id) on delete cascade,
  target_id   uuid        not null references auth.users (id) on delete cascade,
  trade_id    uuid,
  reason      text        not null check (char_length(btrim(reason)) between 1 and 1000),
  created_at  timestamptz not null default now()
);

create table if not exists public.trades (
  id             uuid        primary key default gen_random_uuid(),
  group_id       uuid        references public.groups (id) on delete set null,
  proposer_id    uuid        not null references auth.users (id) on delete cascade,
  target_id      uuid        not null references auth.users (id) on delete cascade,
  proposer_name  text        not null,
  target_name    text        not null,
  giver_id       uuid        not null,                    -- who hands over "cards"
  kind           text        not null check (kind in ('give', 'exchange', 'lend')),
  cards          jsonb       not null,
  back_cards     jsonb       not null default '[]'::jsonb, -- exchange only: what the giver gets
  due_date       date,                                     -- lend only
  note           text        not null default '' check (char_length(note) <= 300),
  status         text        not null default 'proposed'
                 check (status in ('proposed', 'accepted', 'declined', 'cancelled', 'completed', 'lent', 'returned')),
  created_at     timestamptz not null default now(),
  done_at        timestamptz,
  giver_applied    boolean   not null default false,       -- that side's collection already changed
  receiver_applied boolean   not null default false,
  check (proposer_id <> target_id and giver_id in (proposer_id, target_id))
);
create index if not exists trades_proposer_idx on public.trades (proposer_id, created_at desc);
create index if not exists trades_target_idx on public.trades (target_id, created_at desc);

create table if not exists public.trade_events (
  id       bigint      generated always as identity primary key,
  trade_id uuid        not null references public.trades (id) on delete cascade,
  by_id    uuid        not null,
  action   text        not null,
  at       timestamptz not null default now()
);
create index if not exists trade_events_trade_idx on public.trade_events (trade_id, id);

alter table public.profiles enable row level security;
alter table public.friendships enable row level security;
alter table public.user_blocks enable row level security;
alter table public.user_reports enable row level security;
alter table public.trades enable row level security;
alter table public.trade_events enable row level security;
-- Everything goes through the functions below.
revoke all on public.profiles, public.friendships, public.user_blocks, public.user_reports, public.trades, public.trade_events from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.tcg_uid()
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  return uid;
end;
$$;

create or replace function public.tcg_blocked(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.user_blocks where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a))
$$;

create or replace function public.tcg_new_friend_code()
returns text language plpgsql volatile set search_path = '' as $$
declare alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; code text;
begin
  loop
    code := '';
    for i in 1..10 loop code := code || substr(alphabet, 1 + floor(random() * 32)::int, 1); end loop;
    exit when not exists (select 1 from public.profiles p where p.friend_code = code);
  end loop;
  return code;
end;
$$;

-- One notification for one person (only if they have notifications on).
create or replace function public.tcg_push_one(who uuid, title text, body text, url text, tag text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if exists (select 1 from public.push_subscriptions p where p.user_id = who) then
    insert into public.push_outbox (user_id, payload)
      values (who, jsonb_build_object('title', title, 'body', left(body, 140), 'url', url, 'tag', tag));
    perform public.tcg_push_wake();
  end if;
end;
$$;

-- "カード名(型番)" → "カード名": different printings are the same card.
create or replace function public.tcg_card_title(name text)
returns text language sql immutable set search_path = '' as $$
  select btrim(split_part(replace(coalesce(name, ''), '（', '('), '(', 1))
$$;

-- ---------- one-to-one chats are not ordinary groups ----------
create or replace function public.tcg_require_owner(gid uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.groups g where g.id = gid and g.kind = 'group' and g.owner_id = (select auth.uid())) then
    raise exception 'グループの作成者だけができる操作です。' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.tcg_require_permission(gid uuid, perm text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.group_members m join public.groups g on g.id = m.group_id and g.kind = 'group'
    where m.group_id = gid and m.user_id = (select auth.uid()) and m.left_at is null
      and (m.role = 'owner' or perm = any (m.permissions))
  ) then
    raise exception 'この操作の権限がありません。' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.preview_invite(code text)
returns table (group_id uuid, group_name text, member_count bigint, already_member boolean)
language sql stable security definer set search_path = '' as $$
  select g.id, g.name,
         (select count(*) from public.group_members m where m.group_id = g.id and m.left_at is null),
         public.is_group_member(g.id)
  from public.groups g
  where g.kind = 'group' and g.invite_code = public.tcg_clean_code(code) and (select auth.uid()) is not null;
$$;

create or replace function public.join_group(code text, my_name text, my_avatar text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  gid uuid;
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  select g.id into gid from public.groups g where g.kind = 'group' and g.invite_code = public.tcg_clean_code(code);
  if gid is null then raise exception '招待コードが見つかりません。新しい招待をもらってください。' using errcode = 'P0002'; end if;
  insert into public.group_members (group_id, user_id, display_name, avatar_url)
    values (gid, uid, btrim(my_name), nullif(my_avatar, ''))
  on conflict (group_id, user_id) do update
    set display_name = excluded.display_name, avatar_url = excluded.avatar_url,
        left_at = null, joined_at = case when public.group_members.left_at is null then public.group_members.joined_at else now() end
    where public.group_members.role <> 'owner';
  return gid;
end;
$$;

create or replace function public.leave_group(gid uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if exists (select 1 from public.groups g where g.id = gid and g.kind = 'dm') then
    raise exception '個別チャットは、フレンドを解除すると閉じます。' using errcode = '42501';
  end if;
  if exists (select 1 from public.groups g where g.id = gid and g.owner_id = (select auth.uid())) then
    raise exception '作成者は退会できません。グループを削除してください。' using errcode = '42501';
  end if;
  update public.group_members set left_at = now(), permissions = '{}', trade_send = false, trade_accept = false, collection_visible = false
    where group_id = gid and user_id = (select auth.uid()) and left_at is null;
end;
$$;

-- Removed members also lose their sharing settings, so rejoining starts from "off".
create or replace function public.remove_member(gid uuid, member uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_permission(gid, 'remove');
  if member = (select auth.uid()) then raise exception '自分は外せません。退会を使ってください。' using errcode = '22023'; end if;
  if exists (select 1 from public.groups g where g.id = gid and g.owner_id = member) then
    raise exception '作成者は外せません。' using errcode = '42501';
  end if;
  update public.group_members set left_at = now(), permissions = '{}', trade_send = false, trade_accept = false, collection_visible = false
    where group_id = gid and user_id = member and left_at is null;
end;
$$;

-- ---------- profile ----------
create or replace function public.my_profile()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('display_name', p.display_name, 'avatar_url', p.avatar_url, 'friend_code', p.friend_code)
  from public.profiles p where p.user_id = (select auth.uid())
$$;

-- Creates or changes my profile. The name is also used in all my one-to-one chats.
create or replace function public.save_profile(my_name text, my_avatar text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); clean text := btrim(coalesce(my_name, ''));
begin
  if char_length(clean) not between 1 and 30 then raise exception '表示名は1〜30文字で入力してください。' using errcode = '22023'; end if;
  insert into public.profiles (user_id, display_name, avatar_url, friend_code)
    values (uid, clean, case when my_avatar ~ '^https://' then my_avatar end, public.tcg_new_friend_code())
    on conflict (user_id) do update set display_name = excluded.display_name, avatar_url = excluded.avatar_url;
  update public.group_members m set display_name = clean, avatar_url = case when my_avatar ~ '^https://' then my_avatar end
    from public.groups g where g.id = m.group_id and g.kind = 'dm' and m.user_id = uid;
  return public.my_profile();
end;
$$;

-- A new code; the old code and link stop working.
create or replace function public.renew_friend_code()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  update public.profiles set friend_code = public.tcg_new_friend_code() where user_id = uid;
  return public.my_profile();
end;
$$;

create or replace function public.set_my_avatar(url text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  if url is not null and (char_length(url) >= 1000 or url !~ '^https://') then
    raise exception 'アイコンの画像が正しくありません。' using errcode = '22023';
  end if;
  update public.group_members set avatar_url = nullif(url, '') where user_id = uid and left_at is null;
  update public.profiles set avatar_url = nullif(url, '') where user_id = uid;
end;
$$;

-- ---------- friends ----------
-- Opens (or reopens) the one-to-one chat of two friends.
create or replace function public.tcg_open_dm(a uuid, b uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare lo uuid := least(a, b); hi uuid := greatest(a, b); gid uuid;
begin
  select id into gid from public.groups where dm_key = lo || ':' || hi;
  if gid is null then
    insert into public.groups (name, owner_id, invite_code, kind, dm_key, trade_enabled)
      values ('個別チャット', lo, public.tcg_new_invite_code(), 'dm', lo || ':' || hi, true) returning id into gid;
  end if;
  insert into public.group_members (group_id, user_id, display_name, avatar_url)
    select gid, p.user_id, p.display_name, p.avatar_url from public.profiles p where p.user_id in (lo, hi)
    on conflict (group_id, user_id) do update set display_name = excluded.display_name, avatar_url = excluded.avatar_url, left_at = null;
  return gid;
end;
$$;

create or replace function public.tcg_close_dm(a uuid, b uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update public.group_members m set left_at = coalesce(m.left_at, now()), trade_send = false, trade_accept = false, collection_visible = false
    from public.groups g where g.id = m.group_id and g.dm_key = least(a, b) || ':' || greatest(a, b)
$$;

-- Shared by both ways of asking. Asking someone who already asked me makes us friends.
create or replace function public.tcg_ask_friend(other uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); f public.friendships; my_name text;
begin
  select display_name into my_name from public.profiles where user_id = uid;
  if my_name is null then raise exception '先に、フレンドに見せる表示名を決めてください。' using errcode = '22023', hint = 'need_profile'; end if;
  if other is null or other = uid then raise exception '自分には申請できません。' using errcode = '22023'; end if;
  -- The same answer for "blocked" in either direction, so a block is not revealed.
  if public.tcg_blocked(uid, other) then raise exception 'この相手には申請できません。' using errcode = '42501'; end if;
  select * into f from public.friendships where user_low = least(uid, other) and user_high = greatest(uid, other) for update;
  if f.status = 'accepted' then return 'friend'; end if;
  if f.status = 'pending' and f.requested_by = uid then return 'sent'; end if;
  if f.status = 'pending' then
    return public.answer_friend_request(other, true);
  end if;
  if (select count(*) from public.friendships where requested_by = uid and status = 'pending') >= 50 then
    raise exception '返事待ちの申請が多すぎます。' using errcode = '54000';
  end if;
  insert into public.friendships (user_low, user_high, requested_by) values (least(uid, other), greatest(uid, other), uid)
    on conflict do nothing;
  perform public.tcg_push_one(other, 'フレンド申請が届きました', my_name || 'さんから', '?friends=1', 'friend-' || uid);
  return 'sent';
end;
$$;

-- To someone in one of my groups.
create or replace function public.send_friend_request(other uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  if not exists (select 1 from public.group_members a join public.group_members b on a.group_id = b.group_id
      where a.user_id = uid and a.left_at is null and b.user_id = other and b.left_at is null) then
    raise exception '同じグループのメンバーか、フレンドコードで申請してください。' using errcode = '42501';
  end if;
  return public.tcg_ask_friend(other);
end;
$$;

create or replace function public.preview_friend_code(code text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('display_name', p.display_name, 'avatar_url', p.avatar_url, 'is_me', p.user_id = (select auth.uid()))
  from public.profiles p where (select auth.uid()) is not null and p.friend_code = public.tcg_clean_code(code)
    and not public.tcg_blocked(p.user_id, (select auth.uid()))
$$;

create or replace function public.send_friend_request_by_code(code text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare other uuid;
begin
  perform public.tcg_uid();
  select user_id into other from public.profiles where friend_code = public.tcg_clean_code(code);
  if other is null then raise exception 'このフレンドコードの人は見つかりません。' using errcode = 'P0002'; end if;
  return public.tcg_ask_friend(other);
end;
$$;

create or replace function public.answer_friend_request(other uuid, accept boolean)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); my_name text; gid uuid;
begin
  if not exists (select 1 from public.friendships where user_low = least(uid, other) and user_high = greatest(uid, other)
      and status = 'pending' and requested_by = other) then
    raise exception 'この申請はもうありません。' using errcode = 'P0002';
  end if;
  if not accept then
    delete from public.friendships where user_low = least(uid, other) and user_high = greatest(uid, other);
    return 'declined';
  end if;
  select display_name into my_name from public.profiles where user_id = uid;
  if my_name is null then raise exception '先に、フレンドに見せる表示名を決めてください。' using errcode = '22023', hint = 'need_profile'; end if;
  update public.friendships set status = 'accepted', accepted_at = now() where user_low = least(uid, other) and user_high = greatest(uid, other);
  gid := public.tcg_open_dm(uid, other);
  perform public.tcg_push_one(other, 'フレンドになりました', my_name || 'さんが申請を承認しました', '?group=' || gid, 'friend-' || uid);
  return 'friend';
end;
$$;

-- Ends a friendship, or takes back a request I sent.
create or replace function public.remove_friend(other uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  delete from public.friendships where user_low = least(uid, other) and user_high = greatest(uid, other)
    and (status = 'accepted' or requested_by = uid);
  if found then perform public.tcg_close_dm(uid, other); end if;
end;
$$;

-- Blocking ends the friendship and cancels open hand-overs. The other person is not told.
create or replace function public.block_user(other uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  if other = uid then raise exception '自分はブロックできません。' using errcode = '22023'; end if;
  insert into public.user_blocks (blocker_id, blocked_id, blocked_name)
    values (uid, other, public.tcg_name_for_viewer(other, '{}', coalesce((select display_name from public.profiles where user_id = other), '')))
    on conflict do nothing;
  delete from public.friendships where user_low = least(uid, other) and user_high = greatest(uid, other);
  perform public.tcg_close_dm(uid, other);
  with closed as (
    update public.trades set status = 'cancelled' where status in ('proposed', 'accepted')
      and ((proposer_id = uid and target_id = other) or (proposer_id = other and target_id = uid)) returning id)
  insert into public.trade_events (trade_id, by_id, action) select id, uid, 'cancel' from closed;
end;
$$;

create or replace function public.unblock_user(other uuid)
returns void language sql volatile security definer set search_path = '' as $$
  delete from public.user_blocks where blocker_id = (select auth.uid()) and blocked_id = other
$$;

create or replace function public.report_user(other uuid, why text, about_trade uuid default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  if (select count(*) from public.user_reports where reporter_id = uid and created_at > now() - interval '1 day') >= 20 then
    raise exception '通報は1日20件までです。' using errcode = '54000';
  end if;
  insert into public.user_reports (reporter_id, target_id, trade_id, reason) values (uid, other, about_trade, left(btrim(why), 1000));
end;
$$;

-- Friends, requests in both directions, and people I blocked.
create or replace function public.my_friends()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'profile', public.my_profile(),
    'friends', coalesce((select jsonb_agg(jsonb_build_object('user_id', p.user_id, 'name', p.display_name, 'avatar_url', p.avatar_url,
        'state', case when f.status = 'accepted' then 'friend' when f.requested_by = p.user_id then 'incoming' else 'outgoing' end,
        'group_id', (select g.id from public.groups g where f.status = 'accepted' and g.dm_key = f.user_low || ':' || f.user_high))
        order by p.display_name)
      from public.friendships f join public.profiles p on p.user_id = case when f.user_low = (select auth.uid()) then f.user_high else f.user_low end
      where (select auth.uid()) in (f.user_low, f.user_high)), '[]'::jsonb),
    'blocked', coalesce((select jsonb_agg(jsonb_build_object('user_id', b.blocked_id, 'name', b.blocked_name) order by b.created_at)
      from public.user_blocks b where b.blocker_id = (select auth.uid())), '[]'::jsonb))
$$;

-- ---------- sharing settings ----------
create or replace function public.set_trade_enabled(gid uuid, enabled boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_owner(gid);
  update public.groups set trade_enabled = enabled where id = gid;
end;
$$;

create or replace function public.set_my_trade_settings(gid uuid, send boolean, accept boolean, show_collection boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_member(gid);
  update public.group_members set trade_send = coalesce(send, false), trade_accept = coalesce(accept, false), collection_visible = coalesce(show_collection, false)
    where group_id = gid and user_id = (select auth.uid());
end;
$$;

-- A member's collection, only while they allow it in this group / chat.
create or replace function public.member_collection(gid uuid, member uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  perform public.tcg_require_member(gid);
  if public.tcg_blocked(uid, member) or not exists (select 1 from public.group_members m
      where m.group_id = gid and m.user_id = member and m.left_at is null and m.collection_visible) then
    raise exception 'この人のコレクションは公開されていません。' using errcode = '42501';
  end if;
  return coalesce((select l.data from public.user_lists l where l.user_id = member and l.kind = 'collection'), '{}'::jsonb);
end;
$$;

-- Cards I want that someone holds, where hand-overs are on, I send proposals and they receive them.
-- One row per person and wanted card, even when we share several groups and are friends too.
create or replace function public.trade_matches()
returns setof jsonb language sql stable security definer set search_path = '' as $$
  with wants as (
    select public.tcg_card_title(e.key) as title, min(e.key) as name, sum(e.value::int) as n
      from public.user_lists l, jsonb_each_text(l.data) e
      where l.user_id = (select auth.uid()) and l.kind = 'favorite' and e.value ~ '^[1-9][0-9]{0,2}$' group by 1),
  holders as (
    select o.user_id, array_agg(o.group_id order by (g.kind = 'dm') desc, o.joined_at) as gids,
        (array_agg(o.display_name order by (g.kind = 'dm') desc, o.joined_at))[1] as name,
        (array_agg(o.avatar_url order by (g.kind = 'dm') desc, o.joined_at))[1] as avatar_url,
        (array_agg(g.id) filter (where g.kind = 'dm'))[1] as dm_id
      from public.group_members v
      join public.groups g on g.id = v.group_id and g.trade_enabled
      join public.group_members o on o.group_id = v.group_id and o.user_id <> v.user_id and o.left_at is null and o.trade_accept
      where v.user_id = (select auth.uid()) and v.left_at is null and v.trade_send and not public.tcg_blocked(v.user_id, o.user_id)
      group by o.user_id)
  select jsonb_build_object('want', w.name, 'title', w.title, 'want_count', w.n, 'user_id', h.user_id, 'name', h.name, 'avatar_url', h.avatar_url,
      'group_ids', to_jsonb(h.gids), 'dm_id', h.dm_id, 'cards', jsonb_agg(jsonb_build_object('name', e.key, 'count', e.value::int) order by e.key))
    from holders h
    join public.user_lists l on l.user_id = h.user_id and l.kind = 'collection'
    cross join lateral jsonb_each_text(l.data) e
    join wants w on w.title = public.tcg_card_title(e.key)
    where e.value ~ '^[1-9][0-9]{0,2}$'
    group by w.name, w.title, w.n, h.user_id, h.name, h.avatar_url, h.gids, h.dm_id
    order by w.title, h.name limit 200
$$;

-- ---------- hand-overs ----------
create or replace function public.tcg_clean_trade_cards(list jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare out jsonb := '[]'; item jsonb; n int;
begin
  if list is null or jsonb_typeof(list) <> 'array' then return '[]'; end if;
  if jsonb_array_length(list) > 10 then raise exception '1回に選べるのは10種類までです。' using errcode = '22023'; end if;
  for item in select * from jsonb_array_elements(list) loop
    if jsonb_typeof(item) <> 'object' or btrim(coalesce(item ->> 'name', '')) = '' or char_length(item ->> 'name') > 200 then
      raise exception 'カードの指定が正しくありません。' using errcode = '22023';
    end if;
    if coalesce(item ->> 'count', '') !~ '^[1-9][0-9]?$' then raise exception '枚数は1〜99枚で指定してください。' using errcode = '22023'; end if;
    n := (item ->> 'count')::int;
    out := out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('name', item ->> 'name', 'count', n, 'key', left(item ->> 'key', 300),
      'image', case when item ->> 'image' ~ '^https://' then left(item ->> 'image', 600) end)));
  end loop;
  return out;
end;
$$;

create or replace function public.tcg_trade_json(t public.trades)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'group_id', t.group_id, 'kind', t.kind, 'status', t.status, 'cards', t.cards, 'back_cards', t.back_cards,
    'due_date', t.due_date, 'note', t.note, 'created_at', t.created_at, 'done_at', t.done_at,
    'i_proposed', t.proposer_id = (select auth.uid()), 'i_give', t.giver_id = (select auth.uid()),
    'other_id', case when t.proposer_id = (select auth.uid()) then t.target_id else t.proposer_id end,
    'other_name', case when t.proposer_id = (select auth.uid()) then t.target_name else t.proposer_name end,
    'can_undo', t.status in ('completed', 'lent') and t.done_at > now() - interval '3 days',
    'events', (select coalesce(jsonb_agg(jsonb_build_object('action', e.action, 'at', e.at, 'mine', e.by_id = (select auth.uid()),
        'admin', e.by_id not in (t.proposer_id, t.target_id)) order by e.id), '[]'::jsonb) from public.trade_events e where e.trade_id = t.id))
$$;

-- The trade, locked, if the current user is one of the two people in it.
create or replace function public.tcg_my_trade(tid uuid)
returns public.trades language plpgsql volatile security definer set search_path = '' as $$
declare t public.trades; uid uuid := public.tcg_uid();
begin
  select * into t from public.trades where id = tid for update;
  if t.id is null or uid not in (t.proposer_id, t.target_id) then raise exception 'この譲渡は見られません。' using errcode = '42501'; end if;
  return t;
end;
$$;

create or replace function public.tcg_trade_step(t public.trades, new_status text, act text, message text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); who text := case when uid = t.proposer_id then t.proposer_name else t.target_name end;
begin
  update public.trades set status = new_status,
      done_at = case when new_status in ('completed', 'lent') then now() when act = 'undo' then null else done_at end
    where id = t.id returning * into t;
  insert into public.trade_events (trade_id, by_id, action) values (t.id, uid, act);
  perform public.tcg_push_one(case when uid = t.proposer_id then t.target_id else t.proposer_id end, '譲渡の連絡', who || 'さん：' || message,
    '?trade=' || t.id, 'trade-' || t.id);
  return public.tcg_trade_json(t);
end;
$$;

-- i_give: true = I hand my cards over, false = I ask for the other person's cards.
create or replace function public.propose_trade(gid uuid, other uuid, trade_kind text, i_give boolean, give_cards jsonb,
  return_cards jsonb default '[]'::jsonb, due date default null, message text default '')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); t public.trades; mine public.group_members; theirs public.group_members;
  c jsonb := public.tcg_clean_trade_cards(give_cards); r jsonb := public.tcg_clean_trade_cards(return_cards);
begin
  perform public.tcg_require_member(gid);
  if not exists (select 1 from public.groups g where g.id = gid and g.trade_enabled) then
    raise exception 'このグループでは譲渡機能がオフになっています。' using errcode = '42501';
  end if;
  select * into mine from public.group_members where group_id = gid and user_id = uid;
  select * into theirs from public.group_members where group_id = gid and user_id = other and left_at is null;
  if other = uid or theirs.user_id is null or public.tcg_blocked(uid, other) or not theirs.trade_accept then
    raise exception 'この相手は、ここでは譲渡の提案を受け付けていません。' using errcode = '42501';
  end if;
  if not mine.trade_send then raise exception '先に、自分の設定で「譲渡の提案をする」をオンにしてください。' using errcode = '42501'; end if;
  if trade_kind not in ('give', 'exchange', 'lend') then raise exception '譲渡の種類が正しくありません。' using errcode = '22023'; end if;
  if jsonb_array_length(c) = 0 then raise exception 'カードを選んでください。' using errcode = '22023'; end if;
  if (trade_kind = 'exchange') <> (jsonb_array_length(r) > 0) then raise exception '交換では、お互いのカードを選んでください。' using errcode = '22023'; end if;
  if trade_kind = 'lend' and (due is null or due < current_date) then raise exception '返す日を、今日より後で決めてください。' using errcode = '22023'; end if;
  if (select count(*) from public.trades where proposer_id = uid and status = 'proposed') >= 20 then
    raise exception '返事待ちの提案が多すぎます。' using errcode = '54000';
  end if;
  insert into public.trades (group_id, proposer_id, target_id, proposer_name, target_name, giver_id, kind, cards, back_cards, due_date, note)
    values (gid, uid, other, mine.display_name, theirs.display_name, case when i_give then uid else other end, trade_kind, c, r,
      case when trade_kind = 'lend' then due end, left(btrim(coalesce(message, '')), 300)) returning * into t;
  return public.tcg_trade_step(t, 'proposed', 'propose', '譲渡の相談が届きました');
end;
$$;

create or replace function public.answer_trade(tid uuid, accept boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t public.trades := public.tcg_my_trade(tid);
begin
  if t.target_id <> (select auth.uid()) or t.status <> 'proposed' then raise exception 'この提案にはもう返事できません。' using errcode = 'P0001'; end if;
  return public.tcg_trade_step(t, case when accept then 'accepted' else 'declined' end, case when accept then 'accept' else 'decline' end,
    case when accept then '提案をOKしました' else '提案を見送りました' end);
end;
$$;

-- Before the hand-over, either side can cancel without a reason. The group's creator can stop it too.
create or replace function public.cancel_trade(tid uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t public.trades; uid uuid := public.tcg_uid();
begin
  select * into t from public.trades where id = tid for update;
  if t.id is null or (uid not in (t.proposer_id, t.target_id)
      and not exists (select 1 from public.groups g where g.id = t.group_id and g.kind = 'group' and g.owner_id = uid)) then
    raise exception 'この譲渡は見られません。' using errcode = '42501';
  end if;
  if t.status not in ('proposed', 'accepted') then raise exception 'この譲渡はもうキャンセルできません。' using errcode = 'P0001'; end if;
  if uid in (t.proposer_id, t.target_id) then return public.tcg_trade_step(t, 'cancelled', 'cancel', '譲渡をキャンセルしました'); end if;
  update public.trades set status = 'cancelled' where id = tid;
  insert into public.trade_events (trade_id, by_id, action) values (tid, uid, 'cancel');
  perform public.tcg_push_one(p, '譲渡の連絡', 'グループの作成者が譲渡を止めました', '?trade=' || tid, 'trade-' || tid) from unnest(array[t.proposer_id, t.target_id]) p;
  return null;
end;
$$;

-- "受け渡し完了". Whoever presses first settles it; a second press fails on the status.
create or replace function public.complete_trade(tid uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t public.trades := public.tcg_my_trade(tid);
begin
  if t.status <> 'accepted' then raise exception 'この譲渡はもう完了しているか、まだOKされていません。' using errcode = 'P0001'; end if;
  return public.tcg_trade_step(t, case when t.kind = 'lend' then 'lent' else 'completed' end, 'done',
    '受け渡しを完了にしました。違う場合は3日以内に取り消せます');
end;
$$;

create or replace function public.undo_trade(tid uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t public.trades := public.tcg_my_trade(tid);
begin
  if t.status not in ('completed', 'lent') or t.done_at < now() - interval '3 days' then
    raise exception '完了を取り消せるのは3日以内です。' using errcode = 'P0001';
  end if;
  return public.tcg_trade_step(t, 'accepted', 'undo', '完了を取り消しました。受け渡しがまだのようです');
end;
$$;

create or replace function public.return_trade(tid uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t public.trades := public.tcg_my_trade(tid);
begin
  if t.status <> 'lent' then raise exception '貸出中のカードではありません。' using errcode = 'P0001'; end if;
  return public.tcg_trade_step(t, 'returned', 'return', '貸していたカードの返却を記録しました');
end;
$$;

create or replace function public.my_trades()
returns setof jsonb language sql stable security definer set search_path = '' as $$
  select public.tcg_trade_json(t) from public.trades t
  where (select auth.uid()) in (t.proposer_id, t.target_id)
  order by (t.status in ('proposed', 'accepted', 'lent')) desc, t.created_at desc limit 100
$$;

create or replace function public.get_trade(tid uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare t public.trades; uid uuid := public.tcg_uid();
begin
  select * into t from public.trades where id = tid;
  if t.id is null or uid not in (t.proposer_id, t.target_id) then raise exception 'この譲渡は見られません。' using errcode = '42501'; end if;
  return public.tcg_trade_json(t);
end;
$$;

-- What my collection still has to take over from finished (or taken back) hand-overs.
-- Each change is handed out exactly once, whichever of my devices asks first.
create or replace function public.claim_trade_effects()
returns setof jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); t public.trades; done boolean; giving boolean;
begin
  for t in select * from public.trades where uid in (proposer_id, target_id) and kind <> 'lend'
      and (status = 'completed') <> (case when giver_id = uid then giver_applied else receiver_applied end)
      order by created_at for update loop
    done := t.status = 'completed'; giving := t.giver_id = uid;
    if giving then update public.trades set giver_applied = done where id = t.id;
    else update public.trades set receiver_applied = done where id = t.id; end if;
    return next jsonb_build_object('trade_id', t.id, 'undo', not done,
      'minus', case when giving = done then t.cards else t.back_cards end,
      'plus', case when giving = done then t.back_cards else t.cards end);
  end loop;
end;
$$;

-- ---------- notifications ----------
-- As in 007, but a one-to-one chat shows the sender as the title, and hand-over links read as words.
create or replace function public.tcg_push_on_message()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare n int; preview text;
begin
  if new.deleted_at is not null then return new; end if;
  preview := case
    when new.body ~ '[?&]deck=[A-HJ-NP-Z2-9]{10}' then 'デッキを共有しました'
    when new.body ~ '[?&]trade=[0-9a-f-]{36}' then '譲渡の相談'
    when btrim(new.body) <> '' then regexp_replace(btrim(new.body), '\s+', ' ', 'g')
    else 'カードを' || jsonb_array_length(new.cards) || '枚送りました' end;
  insert into public.push_outbox (user_id, payload)
  select m.user_id, jsonb_build_object(
      'title', case when g.kind = 'dm' then coalesce(s.display_name, 'フレンド') else g.name end,
      'body', left(case when g.kind = 'dm' then preview else coalesce(s.display_name, 'メンバー') || '：' || preview end, 140),
      'url', '?group=' || new.group_id,
      'tag', 'group-' || new.group_id)
    from public.group_members m
    join public.groups g on g.id = new.group_id
    left join public.group_members s on s.group_id = new.group_id and s.user_id = new.sender_id
    where m.group_id = new.group_id and m.left_at is null and m.user_id <> new.sender_id
      and exists (select 1 from public.push_subscriptions p where p.user_id = m.user_id);
  get diagnostics n = row_count;
  if n > 0 then perform public.tcg_push_wake(); end if;
  return new;
end;
$$;

-- ---------- permissions ----------
revoke all on function public.tcg_uid(), public.tcg_blocked(uuid, uuid), public.tcg_new_friend_code(), public.tcg_push_one(uuid, text, text, text, text),
  public.tcg_card_title(text), public.tcg_open_dm(uuid, uuid), public.tcg_close_dm(uuid, uuid), public.tcg_ask_friend(uuid),
  public.tcg_clean_trade_cards(jsonb), public.tcg_trade_json(public.trades), public.tcg_my_trade(uuid),
  public.tcg_trade_step(public.trades, text, text, text), public.my_profile(), public.save_profile(text, text), public.renew_friend_code(),
  public.send_friend_request(uuid), public.preview_friend_code(text), public.send_friend_request_by_code(text),
  public.answer_friend_request(uuid, boolean), public.remove_friend(uuid), public.block_user(uuid), public.unblock_user(uuid),
  public.report_user(uuid, text, uuid), public.my_friends(), public.set_trade_enabled(uuid, boolean),
  public.set_my_trade_settings(uuid, boolean, boolean, boolean), public.member_collection(uuid, uuid), public.trade_matches(),
  public.propose_trade(uuid, uuid, text, boolean, jsonb, jsonb, date, text), public.answer_trade(uuid, boolean), public.cancel_trade(uuid),
  public.complete_trade(uuid), public.undo_trade(uuid), public.return_trade(uuid), public.my_trades(), public.get_trade(uuid),
  public.claim_trade_effects() from public, anon, authenticated;
grant execute on function public.my_profile(), public.save_profile(text, text), public.renew_friend_code(),
  public.send_friend_request(uuid), public.preview_friend_code(text), public.send_friend_request_by_code(text),
  public.answer_friend_request(uuid, boolean), public.remove_friend(uuid), public.block_user(uuid), public.unblock_user(uuid),
  public.report_user(uuid, text, uuid), public.my_friends(), public.set_trade_enabled(uuid, boolean),
  public.set_my_trade_settings(uuid, boolean, boolean, boolean), public.member_collection(uuid, uuid), public.trade_matches(),
  public.propose_trade(uuid, uuid, text, boolean, jsonb, jsonb, date, text), public.answer_trade(uuid, boolean), public.cancel_trade(uuid),
  public.complete_trade(uuid), public.undo_trade(uuid), public.return_trade(uuid), public.my_trades(), public.get_trade(uuid),
  public.claim_trade_effects() to authenticated;
