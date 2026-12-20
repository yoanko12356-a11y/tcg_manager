-- TCG Manager: build suggestions also appear in the group chat (run after 001–012).
-- The person who suggests may post a short message with the link ?deck=CODE&suggest=ID.
-- - Each member can hide these per group / friend (suggest_in_chat, on by default). Hidden ones do
--   not count as unread for them. Nobody else is affected.
-- - They never send a chat notification: the deck's owner already gets 「構築提案が届きました」 (007).
-- Safe to run more than once.

alter table public.group_members add column if not exists suggest_in_chat boolean not null default true;

create or replace function public.tcg_is_suggestion_message(body text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(body, '') ~ '[?&]deck=[A-HJ-NP-Z2-9]{10}&suggest=[0-9]+'
$$;

create or replace function public.set_my_suggest_in_chat(gid uuid, show boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.tcg_require_member(gid);
  update public.group_members set suggest_in_chat = coalesce(show, true) where group_id = gid and user_id = (select auth.uid());
end;
$$;

create or replace function public.my_unread_counts()
returns table (group_id uuid, unread bigint) language sql stable security definer set search_path = '' as $$
  select m.group_id, count(*)
  from public.group_members me
  join public.group_messages m on m.group_id = me.group_id
  left join public.group_reads r on r.group_id = me.group_id and r.user_id = me.user_id
  where me.user_id = (select auth.uid()) and me.left_at is null
    and m.sender_id <> me.user_id and m.deleted_at is null and m.id > coalesce(r.last_read_id, 0)
    and (me.suggest_in_chat or not public.tcg_is_suggestion_message(m.body))
  group by m.group_id;
$$;

-- Same trigger function as before; only the condition is new.
drop trigger if exists tcg_push_message on public.group_messages;
create trigger tcg_push_message after insert on public.group_messages
  for each row when (not public.tcg_is_suggestion_message(new.body)) execute function public.tcg_push_on_message();

revoke all on function public.set_my_suggest_in_chat(uuid, boolean) from public, anon;
grant execute on function public.set_my_suggest_in_chat(uuid, boolean) to authenticated;
