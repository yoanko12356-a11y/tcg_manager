-- TCG Manager: deck sharing, co-editing and build suggestions (run after 001–004).
-- A deck the owner shares gets a row here holding a copy of the deck (the owner's own copy in
-- user_decks stays as it is). Who can see it:
--   private — the owner and the co-editors only
--   groups  — also members of the groups the owner picked
--   link    — also anyone who opens the link (?deck=CODE), even without logging in
--   public  — also listed in "みんなのデッキ" for everyone
-- Co-editors (chosen by the owner from people in the owner's groups) can change the deck. Saves
-- carry the version they started from; a save based on an older version is refused so nobody
-- silently overwrites someone else's change.
-- Build suggestions (OUT ⇄ IN cards with a reason) can be sent by any logged-in viewer while the
-- owner accepts them; the owner and co-editors adopt or decline them.
-- Safe to run more than once.

create table if not exists public.shared_decks (
  id                 uuid        primary key default gen_random_uuid(),
  owner_id           uuid        not null references auth.users (id) on delete cascade,
  deck_id            text        not null check (char_length(deck_id) between 1 and 100),
  code               text        not null unique check (code ~ '^[A-HJ-NP-Z2-9]{10}$'),
  visibility         text        not null default 'private' check (visibility in ('private', 'groups', 'link', 'public')),
  group_ids          uuid[]      not null default '{}' check (cardinality(group_ids) <= 50),
  editor_ids         uuid[]      not null default '{}' check (cardinality(editor_ids) <= 50),
  accept_suggestions boolean     not null default true,
  name               text        not null check (char_length(btrim(name)) between 1 and 100),
  owner_name         text        not null default '' check (char_length(owner_name) <= 30),
  owner_avatar       text        check (owner_avatar is null or (char_length(owner_avatar) < 1000 and owner_avatar ~ '^https://')),
  data               jsonb       not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 400000),
  card_count         int         not null default 0,
  cover_image        text,
  version            int         not null default 1,
  updated_by         uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (owner_id, deck_id)
);
create index if not exists shared_decks_public_idx on public.shared_decks (updated_at desc) where visibility = 'public';

create table if not exists public.deck_suggestions (
  id          bigint      generated always as identity primary key,
  deck_id     uuid        not null references public.shared_decks (id) on delete cascade,
  author_id   uuid        not null references auth.users (id) on delete cascade,
  author_name text        not null default '' check (char_length(author_name) <= 30),
  outs        jsonb       not null default '[]',
  ins         jsonb       not null default '[]',
  reason      text        not null default '' check (char_length(reason) <= 500),
  status      text        not null default 'open' check (status in ('open', 'accepted', 'declined')),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists deck_suggestions_deck_idx on public.deck_suggestions (deck_id, id desc);

alter table public.shared_decks enable row level security;
alter table public.deck_suggestions enable row level security;
revoke all on public.shared_decks, public.deck_suggestions from anon, authenticated;
-- Everything goes through the functions below.

-- ---------- helpers ----------
create or replace function public.tcg_new_deck_code()
returns text language plpgsql volatile set search_path = '' as $$
declare alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; new_code text; i int;
begin
  loop
    new_code := '';
    for i in 1..10 loop new_code := new_code || substr(alphabet, 1 + floor(random() * 32)::int, 1); end loop;
    exit when not exists (select 1 from public.shared_decks d where d.code = new_code);
  end loop;
  return new_code;
end;
$$;

-- 'owner' | 'editor' | 'viewer' | null (cannot see). Link and public decks are visible to anyone
-- who has the code (the code is the link).
create or replace function public.tcg_deck_role(d public.shared_decks)
returns text language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is not null and d.owner_id = uid then return 'owner'; end if;
  if uid is not null and uid = any (d.editor_ids) then return 'editor'; end if;
  if d.visibility in ('link', 'public') then return 'viewer'; end if;
  if d.visibility = 'groups' and uid is not null and exists (
    select 1 from public.group_members m where m.user_id = uid and m.left_at is null and m.group_id = any (d.group_ids)) then
    return 'viewer';
  end if;
  return null;
end;
$$;

-- Keeps only what a deck needs (no 採用候補), and works out the card count and cover image.
create or replace function public.tcg_clean_deck(deck jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(deck) <> 'object' or jsonb_typeof(deck -> 'cards') <> 'array' or jsonb_typeof(deck -> 'cardSnapshots') <> 'object'
     or jsonb_array_length(deck -> 'cards') > 1000 then
    raise exception 'デッキの形式が正しくありません。' using errcode = '22023';
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'schemaVersion', 1, 'cards', deck -> 'cards', 'cardSnapshots', deck -> 'cardSnapshots',
    'layout', coalesce(deck -> 'layout', '{"order":[],"positions":{}}'::jsonb), 'sort', coalesce(deck ->> 'sort', 'cost-asc'),
    'format', coalesce(deck ->> 'format', 'standard'), 'coverCardKey', deck -> 'coverCardKey', 'heroCardKeys', deck -> 'heroCardKeys'));
end;
$$;
create or replace function public.tcg_deck_cover(deck jsonb)
returns text language sql immutable set search_path = '' as $$
  select nullif(coalesce(
    deck -> 'cardSnapshots' -> coalesce(deck ->> 'coverCardKey', deck -> 'cards' -> 0 ->> 'cardKey') ->> 'image_url', ''), '')
$$;

-- A card list in a suggestion: up to 20 different cards, 1–99 copies each, only known fields kept.
create or replace function public.tcg_clean_suggestion_cards(list jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare out jsonb := '[]'; item jsonb; n int;
begin
  if list is null or jsonb_typeof(list) <> 'array' then return '[]'; end if;
  if jsonb_array_length(list) > 20 then raise exception '提案できるのは20種類までです。' using errcode = '22023'; end if;
  for item in select * from jsonb_array_elements(list) loop
    if jsonb_typeof(item) <> 'object' or coalesce(item ->> 'key', '') = '' or char_length(item ->> 'key') > 300 then continue; end if;
    n := coalesce((item ->> 'count')::int, 1);
    if n < 1 or n > 99 then raise exception '枚数は1〜99枚で指定してください。' using errcode = '22023'; end if;
    out := out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'key', item ->> 'key', 'count', n,
      'name', left(item ->> 'name', 100), 'code', left(item ->> 'code', 60),
      'image', case when item ->> 'image' ~ '^https://' then left(item ->> 'image', 600) end)));
  end loop;
  return out;
end;
$$;

-- What callers get back for one deck.
create or replace function public.tcg_deck_json(d public.shared_decks, role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'code', d.code, 'name', d.name, 'visibility', d.visibility, 'accept_suggestions', d.accept_suggestions,
    'owner_name', d.owner_name, 'owner_avatar', d.owner_avatar, 'data', d.data, 'card_count', d.card_count,
    'cover_image', d.cover_image, 'version', d.version, 'updated_at', d.updated_at, 'role', role,
    'is_owner', role = 'owner', 'deck_id', case when role = 'owner' then d.deck_id end,
    'group_ids', case when role = 'owner' then to_jsonb(d.group_ids) else '[]'::jsonb end,
    'editor_ids', case when role in ('owner', 'editor') then to_jsonb(d.editor_ids) else '[]'::jsonb end)
$$;

-- ---------- actions ----------
-- Creates or updates the share for one of my decks. Returns the deck (with its code).
create or replace function public.share_deck(my_deck_id text, deck_name text, deck jsonb, vis text, groups uuid[],
  accept boolean, my_name text, my_avatar text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); d public.shared_decks; clean jsonb := public.tcg_clean_deck(deck);
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  if vis not in ('private', 'groups', 'link', 'public') then raise exception '公開範囲が正しくありません。' using errcode = '22023'; end if;
  groups := coalesce(groups, '{}');
  if exists (select 1 from unnest(groups) g where not exists (
      select 1 from public.group_members m where m.group_id = g and m.user_id = uid and m.left_at is null)) then
    raise exception '参加していないグループには共有できません。' using errcode = '42501';
  end if;
  if vis = 'groups' and cardinality(groups) = 0 then raise exception '共有するグループを選んでください。' using errcode = '22023'; end if;
  insert into public.shared_decks as s (owner_id, deck_id, code, visibility, group_ids, accept_suggestions, name, owner_name, owner_avatar,
      data, card_count, cover_image, updated_by)
    values (uid, my_deck_id, public.tcg_new_deck_code(), vis, groups, coalesce(accept, true), btrim(deck_name), left(coalesce(my_name, ''), 30),
      case when my_avatar ~ '^https://' then my_avatar end, clean, jsonb_array_length(clean -> 'cards'), public.tcg_deck_cover(clean), uid)
    on conflict (owner_id, deck_id) do update set
      visibility = excluded.visibility, group_ids = excluded.group_ids, accept_suggestions = excluded.accept_suggestions,
      owner_name = excluded.owner_name, owner_avatar = excluded.owner_avatar
    returning * into d;
  return public.tcg_deck_json(d, 'owner');
end;
$$;

-- Owner picks co-editors; each must be in one of the owner's groups.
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
  update public.shared_decks set editor_ids = editors where id = sid returning * into d;
  return public.tcg_deck_json(d, 'owner');
end;
$$;

-- Saves a new version of the deck (owner or co-editor). base_version must be the latest.
create or replace function public.save_shared_deck(sid uuid, deck_name text, deck jsonb, base_version int)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare d public.shared_decks; role text; clean jsonb := public.tcg_clean_deck(deck);
begin
  select * into d from public.shared_decks where id = sid for update;
  role := case when d.id is null then null else public.tcg_deck_role(d) end;
  if role is null or role not in ('owner', 'editor') then raise exception 'このデッキを編集する権限がありません。' using errcode = '42501'; end if;
  if d.version <> base_version then
    raise exception 'ほかの人が先に更新しました。最新の内容を読み込んでから編集してください。' using errcode = '40001', hint = 'deck_conflict';
  end if;
  update public.shared_decks set data = clean, name = btrim(deck_name), card_count = jsonb_array_length(clean -> 'cards'),
      cover_image = public.tcg_deck_cover(clean), version = version + 1, updated_at = now(), updated_by = (select auth.uid())
    where id = sid returning * into d;
  return public.tcg_deck_json(d, role);
end;
$$;

-- Opens a deck by its code (the link). Works without logging in for link / public decks.
create or replace function public.get_shared_deck(deck_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare d public.shared_decks; role text;
begin
  select * into d from public.shared_decks where code = upper(regexp_replace(coalesce(deck_code, ''), '[^A-Za-z0-9]', '', 'g'));
  role := case when d.id is null then null else public.tcg_deck_role(d) end;
  if role is null then raise exception 'デッキが見つからないか、見る権限がありません。' using errcode = '42501'; end if;
  return public.tcg_deck_json(d, role);
end;
$$;

-- Decks I own or co-edit (so the site can keep its copies in step).
create or replace function public.my_shared_decks()
returns setof jsonb language sql stable security definer set search_path = '' as $$
  select public.tcg_deck_json(d, public.tcg_deck_role(d)) from public.shared_decks d
  where d.owner_id = (select auth.uid()) or (select auth.uid()) = any (d.editor_ids)
  order by d.updated_at desc
$$;

-- Decks shared with one of my groups.
create or replace function public.group_decks(gid uuid)
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.tcg_require_member(gid);
  return query select public.tcg_deck_json(d, public.tcg_deck_role(d)) - 'data' from public.shared_decks d
    where d.visibility <> 'private' and gid = any (d.group_ids) order by d.updated_at desc limit 100;
end;
$$;

-- "みんなのデッキ": public decks, newest first, optionally filtered by name, 30 at a time.
create or replace function public.list_public_decks(q text default null, before timestamptz default null)
returns setof jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('code', d.code, 'name', d.name, 'owner_name', d.owner_name, 'owner_avatar', d.owner_avatar,
      'card_count', d.card_count, 'cover_image', d.cover_image, 'updated_at', d.updated_at)
  from public.shared_decks d
  where d.visibility = 'public' and (before is null or d.updated_at < before)
    and (coalesce(btrim(q), '') = '' or d.name ilike '%' || replace(replace(btrim(q), '%', ''), '_', '') || '%' or d.owner_name ilike '%' || replace(replace(btrim(q), '%', ''), '_', '') || '%')
  order by d.updated_at desc limit 30
$$;

-- Stops sharing: the copy and its suggestions are deleted (the owner's own deck stays).
create or replace function public.unshare_deck(sid uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.shared_decks where id = sid and owner_id = (select auth.uid());
  if not found then raise exception 'デッキの持ち主だけができる操作です。' using errcode = '42501'; end if;
end;
$$;

-- ---------- suggestions ----------
create or replace function public.suggest_cards(deck_code text, out_cards jsonb, in_cards jsonb, why text, my_name text)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); d public.shared_decks; o jsonb := public.tcg_clean_suggestion_cards(out_cards);
  i jsonb := public.tcg_clean_suggestion_cards(in_cards); new_id bigint;
begin
  if uid is null then raise exception '提案するにはログインが必要です。' using errcode = '42501'; end if;
  select * into d from public.shared_decks where code = upper(deck_code);
  if d.id is null or public.tcg_deck_role(d) is null then raise exception 'デッキが見つからないか、見る権限がありません。' using errcode = '42501'; end if;
  if not d.accept_suggestions then raise exception 'このデッキは今、構築提案を受け付けていません。' using errcode = '42501'; end if;
  if jsonb_array_length(o) = 0 and jsonb_array_length(i) = 0 then raise exception '入れるカードか抜くカードを選んでください。' using errcode = '22023'; end if;
  if (select count(*) from public.deck_suggestions s where s.author_id = uid and s.deck_id = d.id and s.status = 'open') >= 10 then
    raise exception '1つのデッキに出せる提案は10件までです。' using errcode = '54000';
  end if;
  insert into public.deck_suggestions (deck_id, author_id, author_name, outs, ins, reason)
    values (d.id, uid, left(coalesce(my_name, ''), 30), o, i, left(btrim(coalesce(why, '')), 500)) returning id into new_id;
  return new_id;
end;
$$;

-- Owner / co-editors see every suggestion; other viewers see their own.
create or replace function public.deck_suggestions_for(deck_code text)
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
declare d public.shared_decks; role text;
begin
  select * into d from public.shared_decks where code = upper(deck_code);
  role := case when d.id is null then null else public.tcg_deck_role(d) end;
  if role is null then raise exception 'デッキが見つからないか、見る権限がありません。' using errcode = '42501'; end if;
  return query select jsonb_build_object('id', s.id, 'author_id', s.author_id, 'author_name', s.author_name, 'outs', s.outs, 'ins', s.ins,
      'reason', s.reason, 'status', s.status, 'created_at', s.created_at, 'mine', s.author_id = (select auth.uid()))
    from public.deck_suggestions s
    where s.deck_id = d.id and (role in ('owner', 'editor') or s.author_id = (select auth.uid()))
    order by (s.status = 'open') desc, s.id desc limit 200;
end;
$$;

create or replace function public.decide_suggestion(sug_id bigint, adopt boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare d public.shared_decks;
begin
  select sd.* into d from public.shared_decks sd join public.deck_suggestions s on s.deck_id = sd.id where s.id = sug_id;
  if d.id is null or coalesce(public.tcg_deck_role(d), '') not in ('owner', 'editor') then
    raise exception 'デッキの持ち主か共同編集者だけができる操作です。' using errcode = '42501';
  end if;
  update public.deck_suggestions set status = case when adopt then 'accepted' else 'declined' end, decided_by = (select auth.uid()), decided_at = now()
    where id = sug_id and status = 'open';
end;
$$;

create or replace function public.withdraw_suggestion(sug_id bigint)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.deck_suggestions where id = sug_id and author_id = (select auth.uid()) and status = 'open';
  if not found then raise exception '取り下げられる提案がありません。' using errcode = '42501'; end if;
end;
$$;

-- ---------- permissions ----------
revoke all on function public.tcg_new_deck_code(), public.tcg_deck_role(public.shared_decks), public.tcg_clean_deck(jsonb),
  public.tcg_deck_cover(jsonb), public.tcg_clean_suggestion_cards(jsonb), public.tcg_deck_json(public.shared_decks, text),
  public.share_deck(text, text, jsonb, text, uuid[], boolean, text, text), public.set_deck_editors(uuid, uuid[]),
  public.save_shared_deck(uuid, text, jsonb, int), public.get_shared_deck(text), public.my_shared_decks(), public.group_decks(uuid),
  public.list_public_decks(text, timestamptz), public.unshare_deck(uuid), public.suggest_cards(text, jsonb, jsonb, text, text),
  public.deck_suggestions_for(text), public.decide_suggestion(bigint, boolean), public.withdraw_suggestion(bigint) from public, anon;
grant execute on function public.share_deck(text, text, jsonb, text, uuid[], boolean, text, text), public.set_deck_editors(uuid, uuid[]),
  public.save_shared_deck(uuid, text, jsonb, int), public.get_shared_deck(text), public.my_shared_decks(), public.group_decks(uuid),
  public.list_public_decks(text, timestamptz), public.unshare_deck(uuid), public.suggest_cards(text, jsonb, jsonb, text, text),
  public.deck_suggestions_for(text), public.decide_suggestion(bigint, boolean), public.withdraw_suggestion(bigint) to authenticated;
-- Without logging in: open a link / public deck, read its suggestions list (empty unless yours), browse public decks.
grant execute on function public.get_shared_deck(text), public.list_public_decks(text, timestamptz), public.deck_suggestions_for(text) to anon;
