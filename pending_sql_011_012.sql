-- TCG Manager: まだ実行していないSQLをまとめたもの（011 → 012 の順）。
-- Supabase の SQL Editor にこのまま全部貼って Run。何回実行しても大丈夫。

begin;

-- TCG Manager: let group members / friends see my wanted list (run after 001–010).
-- - Each member decides per group / friend chat (wanted_visible), like "コレクションを見せる". Starts off.
-- - Leaving a group, being removed, or ending a friendship turns it off again.
-- - Only the cards and counts are shown, never anything else of the list.
-- Safe to run more than once.

alter table public.group_members add column if not exists wanted_visible boolean not null default false;

-- Turned off whenever someone leaves (leave_group, remove_member, a friendship ending, a block),
-- without having to change each of those functions.
create or replace function public.tcg_wanted_hidden_on_leave()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.left_at is not null then new.wanted_visible := false; end if;
  return new;
end;
$$;
drop trigger if exists tcg_wanted_hidden_on_leave on public.group_members;
create trigger tcg_wanted_hidden_on_leave before insert or update on public.group_members
  for each row execute function public.tcg_wanted_hidden_on_leave();

create or replace function public.set_my_wanted_visible(gid uuid, show boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_member(gid);
  update public.group_members set wanted_visible = coalesce(show, false)
    where group_id = gid and user_id = (select auth.uid()) and left_at is null;
end;
$$;

-- A member's wanted list, only while they allow it in this group / chat.
create or replace function public.member_wanted(gid uuid, member uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid();
begin
  perform public.tcg_require_member(gid);
  if public.tcg_blocked(uid, member) or not exists (select 1 from public.group_members m
      where m.group_id = gid and m.user_id = member and m.left_at is null and m.wanted_visible) then
    raise exception 'この人のほしいものリストは公開されていません。' using errcode = '42501';
  end if;
  return coalesce((select l.data from public.user_lists l where l.user_id = member and l.kind = 'favorite'), '{}'::jsonb);
end;
$$;

revoke all on function public.tcg_wanted_hidden_on_leave(), public.set_my_wanted_visible(uuid, boolean), public.member_wanted(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.set_my_wanted_visible(uuid, boolean), public.member_wanted(uuid, uuid) to authenticated;

-- TCG Manager: "このカード譲ってくれる？" for shared decks (run after 001–011).
-- When a deck is shared with groups / friends, the cards its owner does not hold yet are asked for:
-- - Who is asked: members of the groups the deck is shared with, where hand-overs are on in that group,
--   the owner has "譲渡の提案をする" on and the member has "譲渡の提案を受ける" on, and who hold the card
--   (any printing). The owner is not told who holds what; only the holder gets the notification.
-- - Each person is notified once per card. Cards that go missing later (the deck is edited) are asked
--   for too. A request also shows on the holder's home screen while it is open.
-- - First come, first served: the first holder to press "譲る" gets the hand-over, for as many copies as
--   they hold (up to what is still missing). The hand-over starts as "受け渡し待ち" (both sides agreed:
--   the owner by sharing, the holder by pressing), and then works like any other hand-over.
-- - If it covers everything, the request closes: the other holders' notification is replaced by
--   "揃いました" and it leaves their home screen. If it covers only part (2 wanted, 1 given), the request
--   stays open for the rest and their notification is updated to the new count.
-- - A cancelled hand-over opens the request again (shown on the home screen; nobody is notified twice).
-- - What is missing = copies in the deck - copies in the owner's collection (any printing), so buying
--   the card or finishing a hand-over closes it as well.
-- Safe to run more than once.

create table if not exists public.card_requests (
  id         uuid        primary key default gen_random_uuid(),
  deck_id    uuid        not null references public.shared_decks (id) on delete cascade,
  owner_id   uuid        not null references auth.users (id) on delete cascade,
  title      text        not null,             -- card name without the printing
  name       text        not null,             -- the printing used in the deck
  image      text,
  needed     int         not null default 0,   -- copies in the deck the owner does not hold
  closed_at  timestamptz,                      -- set once nothing is missing any more
  created_at timestamptz not null default now(),
  unique (deck_id, title)
);
create index if not exists card_requests_owner_idx on public.card_requests (owner_id);

-- Who was notified, and of how many copies (to update the text when fewer are missing).
create table if not exists public.card_request_notices (
  request_id uuid        not null references public.card_requests (id) on delete cascade,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  remaining  int         not null,
  at         timestamptz not null default now(),
  primary key (request_id, user_id)
);

alter table public.trades add column if not exists request_id uuid references public.card_requests (id) on delete set null;
create index if not exists trades_request_idx on public.trades (request_id) where request_id is not null;

alter table public.card_requests enable row level security;
alter table public.card_request_notices enable row level security;
revoke all on public.card_requests, public.card_request_notices from anon, authenticated;

-- ---------- helpers ----------

-- Copies still missing: needed minus hand-overs on the way (agreed, or done but not yet in the
-- owner's collection).
create or replace function public.tcg_request_remaining(r public.card_requests)
returns int language sql stable security definer set search_path = '' as $$
  select greatest(0, r.needed - coalesce((select sum((t.cards -> 0 ->> 'count')::int) from public.trades t
    where t.request_id = r.id and (t.status = 'accepted' or (t.status = 'completed' and not t.receiver_applied))), 0))::int
$$;

-- Copies of a card (any printing) in someone's collection.
create or replace function public.tcg_held(who uuid, card_title text)
returns int language sql stable security definer set search_path = '' as $$
  select coalesce(sum(e.value::int), 0)::int from public.user_lists l, jsonb_each_text(l.data) e
    where l.user_id = who and l.kind = 'collection' and e.value ~ '^[1-9][0-9]{0,2}$' and public.tcg_card_title(e.key) = card_title
$$;

-- People who may be asked for this card: one row each, with the group to hand over in and the names
-- both sides use there.
create or replace function public.tcg_request_holders(r public.card_requests)
returns table (user_id uuid, group_id uuid, holder_name text, owner_name text, held int)
language sql stable security definer set search_path = '' as $$
  select distinct on (h.user_id) h.user_id, h.group_id, h.display_name, o.display_name, public.tcg_held(h.user_id, r.title)
    from public.shared_decks d
    cross join lateral unnest(d.group_ids) as x(gid)
    join public.groups g on g.id = x.gid and g.trade_enabled
    join public.group_members o on o.group_id = x.gid and o.user_id = d.owner_id and o.left_at is null and o.trade_send
    join public.group_members h on h.group_id = x.gid and h.user_id <> d.owner_id and h.left_at is null and h.trade_accept
    where d.id = r.deck_id and d.visibility <> 'private' and not public.tcg_blocked(d.owner_id, h.user_id)
      and public.tcg_held(h.user_id, r.title) > 0
    order by h.user_id, (g.kind = 'dm') desc, h.joined_at
$$;

-- Does this person already have a hand-over on the way for this request?
create or replace function public.tcg_request_giving(rid uuid, who uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.trades t where t.request_id = rid and t.giver_id = who
    and (t.status = 'accepted' or (t.status = 'completed' and not t.receiver_applied)))
$$;

-- Works out what a deck is missing and sends / replaces the notifications.
create or replace function public.tcg_refresh_card_requests(did uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare d public.shared_decks; r public.card_requests; rem int; h record; n record; need jsonb;
begin
  select * into d from public.shared_decks where id = did;
  if d.id is null then return; end if;
  -- copies in the deck minus copies held, by card name without the printing
  select coalesce(jsonb_object_agg(k.t, jsonb_build_object('n', k.n, 'name', k.nm, 'image', k.img)), '{}') into need
    from (select public.tcg_card_title(d.data -> 'cardSnapshots' -> (c ->> 'cardKey') ->> 'name') as t,
                 min(d.data -> 'cardSnapshots' -> (c ->> 'cardKey') ->> 'name') as nm,
                 min(d.data -> 'cardSnapshots' -> (c ->> 'cardKey') ->> 'image_url') as img, count(*) as n
            from jsonb_array_elements(case when d.visibility <> 'private' and cardinality(d.group_ids) > 0
                   and jsonb_typeof(d.data -> 'cards') = 'array' then d.data -> 'cards' else '[]'::jsonb end) c
            group by 1) k
    where k.t <> '' and k.n > public.tcg_held(d.owner_id, k.t);
  update public.card_requests c set needed = 0 where c.deck_id = did and not need ? c.title and c.needed <> 0;
  insert into public.card_requests (deck_id, owner_id, title, name, image, needed)
    select did, d.owner_id, e.key, left(e.value ->> 'name', 200),
      case when e.value ->> 'image' ~ '^https://' then left(e.value ->> 'image', 600) end,
      (e.value ->> 'n')::int - public.tcg_held(d.owner_id, e.key)
    from jsonb_each(need) e
    on conflict (deck_id, title) do update set needed = excluded.needed, name = excluded.name, image = excluded.image;

  for r in select * from public.card_requests where deck_id = did order by created_at, title for update loop
    rem := public.tcg_request_remaining(r);
    if rem > 0 then
      if r.closed_at is not null then update public.card_requests set closed_at = null where id = r.id; end if;
      -- holders not asked yet
      for h in select * from public.tcg_request_holders(r) x
          where not exists (select 1 from public.card_request_notices s where s.request_id = r.id and s.user_id = x.user_id)
            and not public.tcg_request_giving(r.id, x.user_id) loop
        insert into public.card_request_notices (request_id, user_id, remaining) values (r.id, h.user_id, rem);
        perform public.tcg_push_one(h.user_id, 'このカード、譲ってくれる？',
          coalesce(h.owner_name, d.owner_name) || 'さんのデッキ「' || d.name || '」に「' || r.title || '」があと' || rem || '枚必要です（あなたの所持 ' || h.held || '枚）',
          '?request=' || r.id, 'request-' || r.id);
      end loop;
      -- fewer missing than when they were asked: update their notification
      for n in select s.user_id, s.remaining from public.card_request_notices s where s.request_id = r.id and s.remaining > rem
          and not public.tcg_request_giving(r.id, s.user_id) loop
        update public.card_request_notices set remaining = rem where request_id = r.id and user_id = n.user_id;
        perform public.tcg_push_quiet(n.user_id, 'このカード、譲ってくれる？',
          coalesce(d.owner_name, '') || 'さんのデッキ「' || d.name || '」の「' || r.title || '」は、あと' || rem || '枚になりました',
          '?request=' || r.id, 'request-' || r.id);
      end loop;
    elsif r.closed_at is null then
      update public.card_requests set closed_at = now() where id = r.id;
      for n in select s.user_id from public.card_request_notices s where s.request_id = r.id
          and not exists (select 1 from public.trades t where t.request_id = r.id and t.giver_id = s.user_id and t.status in ('accepted', 'completed')) loop
        perform public.tcg_push_quiet(n.user_id, '「' || r.title || '」は揃いました',
          coalesce(d.owner_name, '') || 'さんのデッキ「' || d.name || '」の募集は終わりました。ありがとう！', './', 'request-' || r.id);
      end loop;
    end if;
  end loop;
end;
$$;

-- Like tcg_push_one, but replaces the earlier notification with the same tag without sound.
create or replace function public.tcg_push_quiet(who uuid, title text, body text, url text, tag text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if exists (select 1 from public.push_subscriptions p where p.user_id = who) then
    insert into public.push_outbox (user_id, payload)
      values (who, jsonb_build_object('title', title, 'body', left(body, 140), 'url', url, 'tag', tag, 'quiet', true));
    perform public.tcg_push_wake();
  end if;
end;
$$;

-- ---------- triggers ----------

create or replace function public.tcg_requests_on_deck()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_refresh_card_requests(new.id);
  return null;
end;
$$;
drop trigger if exists tcg_requests_deck on public.shared_decks;
create trigger tcg_requests_deck after insert or update of data, group_ids, visibility on public.shared_decks
  for each row execute function public.tcg_requests_on_deck();

-- The owner's collection changed (bought the card, a hand-over arrived).
create or replace function public.tcg_requests_on_collection()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare did uuid;
begin
  if new.kind <> 'collection' then return null; end if;
  for did in select d.id from public.shared_decks d where d.owner_id = new.user_id
      and (d.visibility <> 'private' or exists (select 1 from public.card_requests c where c.deck_id = d.id and c.closed_at is null)) loop
    perform public.tcg_refresh_card_requests(did);
  end loop;
  return null;
end;
$$;
drop trigger if exists tcg_requests_collection on public.user_lists;
create trigger tcg_requests_collection after insert or update of data on public.user_lists
  for each row execute function public.tcg_requests_on_collection();

-- A hand-over for a request was cancelled, done, or taken back.
create or replace function public.tcg_requests_on_trade()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare did uuid;
begin
  select deck_id into did from public.card_requests where id = new.request_id;
  if did is not null then perform public.tcg_refresh_card_requests(did); end if;
  return null;
end;
$$;
drop trigger if exists tcg_requests_trade on public.trades;
create trigger tcg_requests_trade after update of status, receiver_applied on public.trades
  for each row when (new.request_id is not null) execute function public.tcg_requests_on_trade();

-- ---------- from the site ----------

-- Open requests I can answer: shown on the home screen.
create or replace function public.my_card_requests()
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); r public.card_requests; d public.shared_decks; h record; rem int;
begin
  for r in select c.* from public.card_requests c join public.shared_decks s on s.id = c.deck_id
      where c.needed > 0 and c.closed_at is null and c.owner_id <> uid
        and s.group_ids && array(select m.group_id from public.group_members m where m.user_id = uid and m.left_at is null)
      order by c.created_at desc limit 200 loop
    select * into h from public.tcg_request_holders(r) x where x.user_id = uid;
    if h.user_id is null or public.tcg_request_giving(r.id, uid) then continue; end if;
    rem := public.tcg_request_remaining(r);
    if rem <= 0 then continue; end if;
    select * into d from public.shared_decks where id = r.deck_id;
    return next jsonb_build_object('id', r.id, 'title', r.title, 'name', r.name, 'image', r.image, 'remaining', rem,
      'deck_name', d.name, 'deck_code', d.code, 'owner_name', coalesce(h.owner_name, d.owner_name), 'group_id', h.group_id, 'held', h.held,
      'printings', (select coalesce(jsonb_agg(jsonb_build_object('name', e.key, 'count', e.value::int) order by e.value::int desc, e.key), '[]')
        from public.user_lists l, jsonb_each_text(l.data) e
        where l.user_id = uid and l.kind = 'collection' and e.value ~ '^[1-9][0-9]{0,2}$' and public.tcg_card_title(e.key) = r.title));
  end loop;
end;
$$;

-- "譲る": the first holder to press gets it. card_name is the printing I hand over.
create or replace function public.approve_card_request(rid uuid, card_name text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); r public.card_requests; d public.shared_decks; h record; rem int; have int; n int; t public.trades; res jsonb;
begin
  select * into r from public.card_requests where id = rid for update;
  if r.id is null then raise exception 'この募集はもうありません。' using errcode = 'P0002'; end if;
  rem := public.tcg_request_remaining(r);
  if rem <= 0 or r.closed_at is not null or r.needed <= 0 then
    raise exception 'もう揃いました。ほかの人が先に譲ってくれたようです。' using errcode = 'P0001';
  end if;
  if public.tcg_request_giving(rid, uid) then raise exception 'このカードはもう譲る予定になっています。' using errcode = 'P0001'; end if;
  select * into h from public.tcg_request_holders(r) x where x.user_id = uid;
  if h.user_id is null then raise exception 'この募集には、譲渡の設定がオンのときだけ答えられます。' using errcode = '42501'; end if;
  if public.tcg_card_title(card_name) <> r.title then raise exception '違うカードが選ばれています。' using errcode = '22023'; end if;
  select coalesce(max(e.value::int), 0) into have from public.user_lists l, jsonb_each_text(l.data) e
    where l.user_id = uid and l.kind = 'collection' and e.key = card_name and e.value ~ '^[1-9][0-9]{0,2}$';
  if have < 1 then raise exception 'そのカードはコレクションにありません。' using errcode = '22023'; end if;
  n := least(have, rem);
  select * into d from public.shared_decks where id = r.deck_id;
  insert into public.trades (group_id, proposer_id, target_id, proposer_name, target_name, giver_id, kind, cards, note, request_id)
    values (h.group_id, uid, r.owner_id, h.holder_name, coalesce(h.owner_name, d.owner_name, ''), uid, 'give',
      jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('name', card_name, 'count', n))), left('デッキ「' || d.name || '」の募集から', 300), rid)
    returning * into t;
  insert into public.trade_events (trade_id, by_id, action) values (t.id, uid, 'propose');
  res := public.tcg_trade_step(t, 'accepted', 'accept', 'デッキ「' || d.name || '」の「' || r.title || '」を' || n || '枚譲ります');
  perform public.tcg_refresh_card_requests(r.deck_id);
  return res;
end;
$$;

-- ---------- permissions ----------
revoke all on function public.tcg_request_remaining(public.card_requests), public.tcg_held(uuid, text),
  public.tcg_request_holders(public.card_requests), public.tcg_request_giving(uuid, uuid), public.tcg_refresh_card_requests(uuid),
  public.tcg_push_quiet(uuid, text, text, text, text), public.tcg_requests_on_deck(), public.tcg_requests_on_collection(),
  public.tcg_requests_on_trade(), public.my_card_requests(), public.approve_card_request(uuid, text) from public, anon, authenticated;
grant execute on function public.my_card_requests(), public.approve_card_request(uuid, text) to authenticated;

commit;
