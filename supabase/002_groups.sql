-- TCG Manager: groups, members and invites (Stage 2 step 3).
-- Run once in Supabase Dashboard -> SQL Editor, after 001_user_data.sql. Safe to run again.
--
-- Rules
-- - Only members can see a group and its member list.
-- - Joining is only possible with the group's invite key (as a link or typed as a code).
-- - Each member chooses their own display name per group and can change it later.
-- - The creator (owner) can do everything and can grant members individual permissions:
--     rename  = change the group name
--     invite  = renew the invite key (old link / code stop working)
--     remove  = remove members (never the owner)
--   Only the owner can delete the group or change permissions. Every member can share the invite.
-- - Members who leave or are removed stay in the table with left_at set,
--   so their past messages can still be shown as "退会したメンバー".
-- - All writes other than "change my own display name" go through the functions below.

create table if not exists public.groups (
  id          uuid        primary key default gen_random_uuid(),
  name        text        not null check (char_length(btrim(name)) between 1 and 40),
  owner_id    uuid        not null references auth.users (id) on delete cascade,
  invite_code text        not null unique check (invite_code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  created_at  timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id     uuid        not null references public.groups (id) on delete cascade,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  display_name text        not null check (char_length(btrim(display_name)) between 1 and 30),
  avatar_url   text        check (avatar_url is null or (char_length(avatar_url) < 1000 and avatar_url ~ '^https://')),
  role         text        not null default 'member' check (role in ('owner', 'member')),
  permissions  text[]      not null default '{}' check (permissions <@ array['rename', 'invite', 'remove']::text[]),
  joined_at    timestamptz not null default now(),
  left_at      timestamptz,
  primary key (group_id, user_id)
);
create index if not exists group_members_user_idx on public.group_members (user_id) where left_at is null;

alter table public.groups enable row level security;
alter table public.group_members enable row level security;

-- True when the current user is an active member of the group.
-- security definer so policies on group_members can use it without recursion.
create or replace function public.is_group_member(gid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.group_members m
    where m.group_id = gid and m.user_id = (select auth.uid()) and m.left_at is null
  );
$$;

drop policy if exists "members read group" on public.groups;
create policy "members read group" on public.groups
  for select to authenticated using (public.is_group_member(id));

drop policy if exists "members read members" on public.group_members;
create policy "members read members" on public.group_members
  for select to authenticated using (public.is_group_member(group_id));

-- A member may change only their own display name / picture, and only while still a member.
drop policy if exists "edit own member row" on public.group_members;
create policy "edit own member row" on public.group_members
  for update to authenticated
  using (user_id = (select auth.uid()) and left_at is null)
  with check (user_id = (select auth.uid()) and left_at is null);

revoke all on public.groups, public.group_members from anon, authenticated;
grant select on public.groups, public.group_members to authenticated;
grant update (display_name, avatar_url) on public.group_members to authenticated;

-- ---------- helpers ----------

create or replace function public.tcg_new_invite_code()
returns text language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- no 0/O/1/I
  code text;
begin
  loop
    code := '';
    for i in 1..8 loop
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.groups g where g.invite_code = code);
  end loop;
  return code;
end;
$$;

create or replace function public.tcg_clean_code(code text)
returns text language sql immutable set search_path = '' as $$
  select upper(regexp_replace(coalesce(code, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

create or replace function public.tcg_require_owner(gid uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.groups g where g.id = gid and g.owner_id = (select auth.uid())) then
    raise exception 'グループの作成者だけができる操作です。' using errcode = '42501';
  end if;
end;
$$;

-- Owner, or an active member who was given the permission.
create or replace function public.tcg_require_permission(gid uuid, perm text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.group_members m
    where m.group_id = gid and m.user_id = (select auth.uid()) and m.left_at is null
      and (m.role = 'owner' or perm = any (m.permissions))
  ) then
    raise exception 'この操作の権限がありません。' using errcode = '42501';
  end if;
end;
$$;

-- ---------- actions (called from the site with supabase.rpc) ----------

create or replace function public.create_group(group_name text, my_name text, my_avatar text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  gid uuid;
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  insert into public.groups (name, owner_id, invite_code)
    values (btrim(group_name), uid, public.tcg_new_invite_code()) returning id into gid;
  insert into public.group_members (group_id, user_id, display_name, avatar_url, role)
    values (gid, uid, btrim(my_name), nullif(my_avatar, ''), 'owner');
  return gid;
end;
$$;

-- What a person sees before joining: only the group's name and how many members it has.
create or replace function public.preview_invite(code text)
returns table (group_id uuid, group_name text, member_count bigint, already_member boolean)
language sql stable security definer set search_path = '' as $$
  select g.id, g.name,
         (select count(*) from public.group_members m where m.group_id = g.id and m.left_at is null),
         public.is_group_member(g.id)
  from public.groups g
  where g.invite_code = public.tcg_clean_code(code) and (select auth.uid()) is not null;
$$;

create or replace function public.join_group(code text, my_name text, my_avatar text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  gid uuid;
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  select g.id into gid from public.groups g where g.invite_code = public.tcg_clean_code(code);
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
  if exists (select 1 from public.groups g where g.id = gid and g.owner_id = (select auth.uid())) then
    raise exception '作成者は退会できません。グループを削除してください。' using errcode = '42501';
  end if;
  update public.group_members set left_at = now(), permissions = '{}'
    where group_id = gid and user_id = (select auth.uid()) and left_at is null;
end;
$$;

create or replace function public.rename_group(gid uuid, new_name text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_permission(gid, 'rename');
  update public.groups set name = btrim(new_name) where id = gid;
end;
$$;

create or replace function public.renew_invite(gid uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare code text;
begin
  perform public.tcg_require_permission(gid, 'invite');
  code := public.tcg_new_invite_code();
  update public.groups set invite_code = code where id = gid;
  return code;
end;
$$;

create or replace function public.remove_member(gid uuid, member uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_permission(gid, 'remove');
  if member = (select auth.uid()) then raise exception '自分は外せません。退会を使ってください。' using errcode = '22023'; end if;
  if exists (select 1 from public.groups g where g.id = gid and g.owner_id = member) then
    raise exception '作成者は外せません。' using errcode = '42501';
  end if;
  update public.group_members set left_at = now(), permissions = '{}'
    where group_id = gid and user_id = member and left_at is null;
end;
$$;

create or replace function public.set_member_permissions(gid uuid, member uuid, perms text[])
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_owner(gid);
  update public.group_members set permissions = coalesce(perms, '{}')
    where group_id = gid and user_id = member and left_at is null and role <> 'owner';
end;
$$;

create or replace function public.delete_group(gid uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_owner(gid);
  delete from public.groups where id = gid;
end;
$$;

-- Functions are callable only by logged-in users; helpers are internal.
revoke all on function public.is_group_member(uuid), public.tcg_new_invite_code(), public.tcg_clean_code(text),
  public.tcg_require_owner(uuid), public.tcg_require_permission(uuid, text), public.set_member_permissions(uuid, uuid, text[]), public.create_group(text, text, text), public.preview_invite(text),
  public.join_group(text, text, text), public.leave_group(uuid), public.rename_group(uuid, text),
  public.renew_invite(uuid), public.remove_member(uuid, uuid), public.delete_group(uuid) from public, anon;
grant execute on function public.is_group_member(uuid), public.create_group(text, text, text), public.preview_invite(text),
  public.join_group(text, text, text), public.leave_group(uuid), public.rename_group(uuid, text),
  public.renew_invite(uuid), public.remove_member(uuid, uuid), public.delete_group(uuid),
  public.set_member_permissions(uuid, uuid, text[]) to authenticated;
