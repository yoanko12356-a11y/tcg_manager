-- TCG Manager: live co-editing of shared decks (run after 005).
-- While co-editing, each person's change is saved within about a second and the others see it at
-- once, with who is editing now and a history of who changed what.
--   live_key  — a secret only the owner and co-editors get. Their browsers use it to meet on a
--               Supabase Realtime channel (who is here now / "a new version was saved"). The deck
--               itself is still only read and written through the functions here, which check
--               permissions. When the owner removes a co-editor the key changes, so that person
--               stops receiving live updates.
--   activity  — the last 30 changes: who, when, and which cards were added or removed.
-- save_shared_deck gets two optional arguments (change, my_name) to record that history.
-- Safe to run more than once.

alter table public.shared_decks add column if not exists live_key uuid not null default gen_random_uuid();
alter table public.shared_decks add column if not exists activity jsonb not null default '[]'::jsonb;

-- The owner and co-editors also get live_key and activity.
create or replace function public.tcg_deck_json(d public.shared_decks, role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'code', d.code, 'name', d.name, 'visibility', d.visibility, 'accept_suggestions', d.accept_suggestions,
    'owner_name', d.owner_name, 'owner_avatar', d.owner_avatar, 'data', d.data, 'card_count', d.card_count,
    'cover_image', d.cover_image, 'version', d.version, 'updated_at', d.updated_at, 'role', role,
    'is_owner', role = 'owner', 'deck_id', case when role = 'owner' then d.deck_id end,
    'group_ids', case when role = 'owner' then to_jsonb(d.group_ids) else '[]'::jsonb end,
    'editor_ids', case when role in ('owner', 'editor') then to_jsonb(d.editor_ids) else '[]'::jsonb end,
    'live_key', case when role in ('owner', 'editor') then d.live_key end,
    'activity', case when role in ('owner', 'editor') then d.activity else '[]'::jsonb end)
$$;

-- Removing a co-editor changes the live key.
create or replace function public.set_deck_editors(sid uuid, editors uuid[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); d public.shared_decks;
begin
  select * into d from public.shared_decks where id = sid;
  if d.id is null or d.owner_id is distinct from uid then raise exception 'デッキの持ち主だけができる操作です。' using errcode = '42501'; end if;
  editors := array(select distinct e from unnest(coalesce(editors, '{}')) e where e <> uid);
  if exists (select 1 from unnest(editors) e where not exists (
      select 1 from public.group_members a join public.group_members b on a.group_id = b.group_id
      where a.user_id = uid and a.left_at is null and b.user_id = e and b.left_at is null)) then
    raise exception '同じグループのメンバーだけを共同編集者にできます。' using errcode = '42501';
  end if;
  update public.shared_decks set editor_ids = editors,
      live_key = case when exists (select unnest(d.editor_ids) except select unnest(editors)) then gen_random_uuid() else live_key end
    where id = sid returning * into d;
  return public.tcg_deck_json(d, 'owner');
end;
$$;

-- The history entry is built here from the client's summary, with sizes limited.
create or replace function public.tcg_activity_entry(change jsonb, who uuid, who_name text, ver int)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'at', now(), 'by', who, 'name', left(coalesce(nullif(btrim(who_name), ''), 'メンバー'), 30), 'version', ver,
    'renamed', case when jsonb_typeof(change -> 'renamed') = 'string' then left(change ->> 'renamed', 100) end,
    'cards', coalesce((select jsonb_agg(jsonb_build_object('name', left(coalesce(x ->> 'name', ''), 60),
                'd', greatest(-99, least(99, round((x ->> 'd')::numeric)::int))))
              from (select x from jsonb_array_elements(case when jsonb_typeof(change -> 'cards') = 'array' then change -> 'cards' else '[]'::jsonb end) x
                    where jsonb_typeof(x -> 'd') = 'number' and abs((x ->> 'd')::numeric) >= 1 limit 20) s), '[]'::jsonb))
$$;

drop function if exists public.save_shared_deck(uuid, text, jsonb, int);
create or replace function public.save_shared_deck(sid uuid, deck_name text, deck jsonb, base_version int,
  change jsonb default null, my_name text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare d public.shared_decks; role text; clean jsonb := public.tcg_clean_deck(deck); log jsonb;
begin
  select * into d from public.shared_decks where id = sid for update;
  role := case when d.id is null then null else public.tcg_deck_role(d) end;
  if role is null or role not in ('owner', 'editor') then raise exception 'このデッキを編集する権限がありません。' using errcode = '42501'; end if;
  if d.version <> base_version then
    raise exception 'ほかの人が先に更新しました。最新の内容を読み込んでから編集してください。' using errcode = '40001', hint = 'deck_conflict';
  end if;
  log := d.activity;
  if change is not null and jsonb_typeof(change) = 'object' then
    log := log || jsonb_build_array(public.tcg_activity_entry(change, (select auth.uid()), my_name, d.version + 1));
    log := (select coalesce(jsonb_agg(e order by i), '[]'::jsonb) from jsonb_array_elements(log) with ordinality t(e, i)
            where i > jsonb_array_length(log) - 30);
  end if;
  update public.shared_decks set data = clean, name = btrim(deck_name), card_count = jsonb_array_length(clean -> 'cards'),
      cover_image = public.tcg_deck_cover(clean), version = version + 1, updated_at = now(), updated_by = (select auth.uid()),
      activity = log
    where id = sid returning * into d;
  return public.tcg_deck_json(d, role);
end;
$$;

revoke all on function public.tcg_activity_entry(jsonb, uuid, text, int) from public, anon, authenticated;
revoke all on function public.save_shared_deck(uuid, text, jsonb, int, jsonb, text) from public, anon;
grant execute on function public.save_shared_deck(uuid, text, jsonb, int, jsonb, text) to authenticated;
