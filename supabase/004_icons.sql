-- TCG Manager: group icons and personal icons (run after 001–003).
-- Images are uploaded by the site to the public Storage bucket "icons":
--   users/<user id>/<random>.jpg   — your own icon (one per account, shown in every group)
--   groups/<group id>/<random>.jpg — a group's icon (owner, or members with the "rename" permission)
-- The site shrinks pictures to 256×256 JPEG before uploading. Anyone who knows an image's URL
-- can open it (public bucket), but the file names are random and nothing lists them.
-- Safe to run more than once.

-- ---------- storage bucket ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('icons', 'icons', true, 262144, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 262144,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- ---------- group icon column ----------
alter table public.groups add column if not exists icon_url text
  check (icon_url is null or (char_length(icon_url) < 1000 and icon_url ~ '^https://'));

-- True when the current user is the owner of the group, or an active member with the permission.
create or replace function public.tcg_has_permission(gid uuid, perm text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.group_members m
    where m.group_id = gid and m.user_id = (select auth.uid()) and m.left_at is null
      and (m.role = 'owner' or perm = any (m.permissions))
  );
$$;

-- Who may write a file at a path inside the "icons" bucket.
create or replace function public.tcg_can_write_icon(path text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare parts text[] := string_to_array(path, '/');
begin
  if (select auth.uid()) is null or array_length(parts, 1) <> 3 or parts[3] !~ '^[A-Za-z0-9_-]{8,64}\.(jpg|png|webp)$' then
    return false;
  end if;
  if parts[1] = 'users' then return parts[2] = (select auth.uid())::text; end if;
  if parts[1] = 'groups' and parts[2] ~ '^[0-9a-f-]{36}$' then return public.tcg_has_permission(parts[2]::uuid, 'rename'); end if;
  return false;
end;
$$;
grant execute on function public.tcg_can_write_icon(text), public.tcg_has_permission(uuid, text) to authenticated;

drop policy if exists "icons: read own writable" on storage.objects;
create policy "icons: read own writable" on storage.objects
  for select to authenticated using (bucket_id = 'icons' and public.tcg_can_write_icon(name));
drop policy if exists "icons: upload" on storage.objects;
create policy "icons: upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'icons' and public.tcg_can_write_icon(name));
drop policy if exists "icons: replace" on storage.objects;
create policy "icons: replace" on storage.objects
  for update to authenticated using (bucket_id = 'icons' and public.tcg_can_write_icon(name))
  with check (bucket_id = 'icons' and public.tcg_can_write_icon(name));
drop policy if exists "icons: delete" on storage.objects;
create policy "icons: delete" on storage.objects
  for delete to authenticated using (bucket_id = 'icons' and public.tcg_can_write_icon(name));

-- ---------- actions ----------
-- Sets (or with null, removes) the group's icon. Only images in this group's folder are accepted.
create or replace function public.set_group_icon(gid uuid, url text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_permission(gid, 'rename');
  if url is not null and position(('/storage/v1/object/public/icons/groups/' || gid::text || '/') in url) = 0 then
    raise exception 'アイコンの画像が正しくありません。' using errcode = '22023';
  end if;
  update public.groups set icon_url = nullif(url, '') where id = gid;
end;
$$;

-- Sets my picture in every group I am in (my own icon, or my Google picture again).
create or replace function public.set_my_avatar(url text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  if url is not null and (char_length(url) >= 1000 or url !~ '^https://') then
    raise exception 'アイコンの画像が正しくありません。' using errcode = '22023';
  end if;
  update public.group_members set avatar_url = nullif(url, '') where user_id = uid and left_at is null;
end;
$$;

revoke all on function public.set_group_icon(uuid, text), public.set_my_avatar(text) from public, anon;
grant execute on function public.set_group_icon(uuid, text), public.set_my_avatar(text) to authenticated;
