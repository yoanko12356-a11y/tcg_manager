-- TCG Manager: no notification for the chat someone is looking at (run after 015).
-- While a chat is open on the screen the site says so every 25 seconds, and says when it is left. Each time counts
-- for 40 seconds, so if the phone closes the site without a word, notifications are back after that at the latest.
-- Only new chat messages are held back; other chats, hand-overs, suggestions and requests notify as before.
-- Safe to run more than once.

create table if not exists public.chat_viewing (
  user_id  uuid        not null references auth.users (id) on delete cascade,
  group_id uuid        not null references public.groups (id) on delete cascade,
  until    timestamptz not null,
  primary key (user_id, group_id)
);
alter table public.chat_viewing enable row level security;
revoke all on public.chat_viewing from anon, authenticated;

create or replace function public.set_chat_viewing(gid uuid, viewing boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  if coalesce(viewing, false) then
    perform public.tcg_require_member(gid);
    insert into public.chat_viewing (user_id, group_id, until) values (uid, gid, now() + interval '40 seconds')
      on conflict (user_id, group_id) do update set until = excluded.until;
  else
    delete from public.chat_viewing where user_id = uid and (group_id = gid or until < now());
  end if;
end;
$$;

-- As in 014, without the people who are looking at the chat.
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
  select m.user_id, case when g.kind <> 'dm' and public.tcg_mentions(new.group_id, new.body, m.display_name)
      then jsonb_build_object(
        'title', coalesce(s.display_name, 'メンバー') || 'さんがあなたをメンションしました',
        'body', left(g.name || '：' || preview, 140),
        'url', '?group=' || new.group_id,
        'tag', 'mention-' || new.group_id)
      else jsonb_build_object(
        'title', case when g.kind = 'dm' then coalesce(s.display_name, 'フレンド') else g.name end,
        'body', left(case when g.kind = 'dm' then preview else coalesce(s.display_name, 'メンバー') || '：' || preview end, 140),
        'url', '?group=' || new.group_id,
        'tag', 'group-' || new.group_id) end
    from public.group_members m
    join public.groups g on g.id = new.group_id
    left join public.group_members s on s.group_id = new.group_id and s.user_id = new.sender_id
    where m.group_id = new.group_id and m.left_at is null and m.user_id <> new.sender_id
      and not exists (select 1 from public.chat_viewing v where v.user_id = m.user_id and v.group_id = new.group_id and v.until > now())
      and exists (select 1 from public.push_subscriptions p where p.user_id = m.user_id);
  get diagnostics n = row_count;
  if n > 0 then perform public.tcg_push_wake(); end if;
  return new;
end;
$$;

revoke all on function public.set_chat_viewing(uuid, boolean), public.tcg_push_on_message() from public, anon, authenticated;
grant execute on function public.set_chat_viewing(uuid, boolean) to authenticated;
