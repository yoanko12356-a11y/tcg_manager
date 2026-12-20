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
