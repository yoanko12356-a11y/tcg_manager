-- TCG Manager: hand-overs are between friends only (run after 014).
-- - Whoever gives the card must be a friend who shows their collection to the other person (the switch
--   「コレクションを見せる」 in the one-to-one chat). In an exchange both must.
-- - It then works in the one-to-one chat and in every group both are in. The earlier switches (per group and
--   「提案をする・受ける」) are no longer looked at; their columns stay so that older pages keep working.
-- - 「このカード、譲ってくれる？」 for shared decks asks only such friends, in the groups the deck is shared with.
-- - Hand-overs already under way are not changed. Nobody's collection is shown to anyone by running this.
-- Safe to run more than once.

-- Friends: both are in their one-to-one chat now (removing or blocking a friend closes it).
create or replace function public.tcg_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select not public.tcg_blocked(a, b) and (select count(*) from public.groups g
    join public.group_members m on m.group_id = g.id and m.left_at is null and m.user_id in (a, b)
    where g.kind = 'dm' and g.dm_key = least(a, b) || ':' || greatest(a, b)) = 2
$$;

-- Does this friend show their collection to the other one?
create or replace function public.tcg_shows(holder uuid, viewer uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.tcg_friends(holder, viewer) and exists (select 1 from public.groups g
    join public.group_members m on m.group_id = g.id and m.user_id = holder and m.collection_visible
    where g.kind = 'dm' and g.dm_key = least(holder, viewer) || ':' || greatest(holder, viewer))
$$;

-- Cards I want that a friend holds and shows me. One row per person and card.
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
      join public.groups g on g.id = v.group_id
      join public.group_members o on o.group_id = v.group_id and o.user_id <> v.user_id and o.left_at is null
      where v.user_id = (select auth.uid()) and v.left_at is null and public.tcg_shows(o.user_id, v.user_id)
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

-- As in 010, with the rule above.
create or replace function public.propose_trade(gid uuid, other uuid, trade_kind text, i_give boolean, give_cards jsonb,
  return_cards jsonb default '[]'::jsonb, due date default null, message text default '')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := public.tcg_uid(); t public.trades; mine public.group_members; theirs public.group_members;
  c jsonb := public.tcg_clean_trade_cards(give_cards); r jsonb := public.tcg_clean_trade_cards(return_cards);
begin
  perform public.tcg_require_member(gid);
  select * into mine from public.group_members where group_id = gid and user_id = uid;
  select * into theirs from public.group_members where group_id = gid and user_id = other and left_at is null;
  if other = uid or theirs.user_id is null or not public.tcg_friends(uid, other) then
    raise exception '譲渡は、フレンド同士でできます。' using errcode = '42501';
  end if;
  if (i_give or trade_kind = 'exchange') and not public.tcg_shows(uid, other) then
    raise exception '先に、この相手にコレクションを見せる設定をオンにしてください。' using errcode = '42501', hint = 'show_collection';
  end if;
  if (not i_give or trade_kind = 'exchange') and not public.tcg_shows(other, uid) then
    raise exception 'この相手は、あなたにコレクションを見せていません。' using errcode = '42501';
  end if;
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

-- As in 012, with the rule above.
create or replace function public.tcg_request_holders(r public.card_requests)
returns table (user_id uuid, group_id uuid, holder_name text, owner_name text, held int)
language sql stable security definer set search_path = '' as $$
  select distinct on (h.user_id) h.user_id, h.group_id, h.display_name, o.display_name, public.tcg_held(h.user_id, r.title)
    from public.shared_decks d
    cross join lateral unnest(d.group_ids) as x(gid)
    join public.groups g on g.id = x.gid
    join public.group_members o on o.group_id = x.gid and o.user_id = d.owner_id and o.left_at is null
    join public.group_members h on h.group_id = x.gid and h.user_id <> d.owner_id and h.left_at is null
    where d.id = r.deck_id and d.visibility <> 'private' and public.tcg_shows(h.user_id, d.owner_id)
      and public.tcg_held(h.user_id, r.title) > 0
    order by h.user_id, (g.kind = 'dm') desc, h.joined_at
$$;

revoke all on function public.tcg_friends(uuid, uuid), public.tcg_shows(uuid, uuid), public.tcg_request_holders(public.card_requests) from public, anon, authenticated;
revoke all on function public.trade_matches(), public.propose_trade(uuid, uuid, text, boolean, jsonb, jsonb, date, text) from public, anon;
grant execute on function public.trade_matches(), public.propose_trade(uuid, uuid, text, boolean, jsonb, jsonb, date, text) to authenticated;
