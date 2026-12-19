-- TCG Manager: deck concept / hero notes, and per-group names on shared decks (run after 001–008).
-- 1. A shared deck keeps its コンセプト (concept) and the reason for each hero card (heroNotes).
-- 2. The owner of a shared deck and the author of a suggestion are shown with the display name they
--    chose in the group they share with the viewer, not with their Google name. The stored name is
--    used only when the viewer shares no group with them (link / public decks).
-- Safe to run more than once.

create or replace function public.tcg_clean_deck(deck jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare notes jsonb;
begin
  if jsonb_typeof(deck) <> 'object' or jsonb_typeof(deck -> 'cards') <> 'array' or jsonb_typeof(deck -> 'cardSnapshots') <> 'object'
     or jsonb_array_length(deck -> 'cards') > 1000 then
    raise exception 'デッキの形式が正しくありません。' using errcode = '22023';
  end if;
  if jsonb_typeof(deck -> 'heroNotes') = 'object' then
    select coalesce(jsonb_object_agg(k, left(v #>> '{}', 500)), '{}'::jsonb) into notes
      from (select k, v from jsonb_each(deck -> 'heroNotes') e(k, v) where jsonb_typeof(v) = 'string' and char_length(k) <= 300 limit 60) s;
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'schemaVersion', 1, 'cards', deck -> 'cards', 'cardSnapshots', deck -> 'cardSnapshots',
    'layout', coalesce(deck -> 'layout', '{"order":[],"positions":{}}'::jsonb), 'sort', coalesce(deck ->> 'sort', 'cost-asc'),
    'format', coalesce(deck ->> 'format', 'standard'), 'coverCardKey', deck -> 'coverCardKey', 'heroCardKeys', deck -> 'heroCardKeys',
    'concept', case when jsonb_typeof(deck -> 'concept') = 'string' then left(deck ->> 'concept', 2000) end,
    'heroNotes', notes));
end;
$$;

-- How the current user knows this person: their display name in a group both are in (the given groups first).
create or replace function public.tcg_name_for_viewer(target uuid, gids uuid[], fallback text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((
    select t.display_name from public.group_members t
      join public.group_members v on v.group_id = t.group_id and v.user_id = (select auth.uid()) and v.left_at is null
      where t.user_id = target and t.left_at is null and target <> (select auth.uid())
      order by (t.group_id = any (coalesce(gids, '{}'))) desc, t.joined_at limit 1), fallback)
$$;

-- As in 006, plus the viewer-specific owner name and the groups (of mine) this deck is shared with.
create or replace function public.tcg_deck_json(d public.shared_decks, role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'code', d.code, 'name', d.name, 'visibility', d.visibility, 'accept_suggestions', d.accept_suggestions,
    'owner_name', public.tcg_name_for_viewer(d.owner_id, d.group_ids, d.owner_name), 'owner_avatar', d.owner_avatar, 'data', d.data, 'card_count', d.card_count,
    'cover_image', d.cover_image, 'version', d.version, 'updated_at', d.updated_at, 'role', role,
    'is_owner', role = 'owner', 'deck_id', case when role = 'owner' then d.deck_id end,
    'group_ids', case when role = 'owner' then to_jsonb(d.group_ids) else '[]'::jsonb end,
    'my_group_ids', coalesce((select jsonb_agg(m.group_id) from public.group_members m
        where m.user_id = (select auth.uid()) and m.left_at is null and m.group_id = any (d.group_ids)), '[]'::jsonb),
    'editor_ids', case when role in ('owner', 'editor') then to_jsonb(d.editor_ids) else '[]'::jsonb end,
    'live_key', case when role in ('owner', 'editor') then d.live_key end,
    'activity', case when role in ('owner', 'editor') then d.activity else '[]'::jsonb end)
$$;

create or replace function public.deck_suggestions_for(deck_code text)
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
declare d public.shared_decks; role text;
begin
  select * into d from public.shared_decks where code = upper(deck_code);
  role := case when d.id is null then null else public.tcg_deck_role(d) end;
  if role is null then raise exception 'デッキが見つからないか、見る権限がありません。' using errcode = '42501'; end if;
  return query select jsonb_build_object('id', s.id, 'author_id', s.author_id,
      'author_name', public.tcg_name_for_viewer(s.author_id, d.group_ids, s.author_name), 'outs', s.outs, 'ins', s.ins,
      'reason', s.reason, 'status', s.status, 'created_at', s.created_at, 'decided_at', s.decided_at, 'mine', s.author_id = (select auth.uid()))
    from public.deck_suggestions s
    where s.deck_id = d.id and (role in ('owner', 'editor') or s.author_id = (select auth.uid()))
    order by (s.status = 'open') desc, s.id desc limit 200;
end;
$$;

revoke all on function public.tcg_name_for_viewer(uuid, uuid[], text) from public, anon, authenticated;
