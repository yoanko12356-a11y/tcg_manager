-- TCG Manager: mentions in group chats (run after 013).
-- 「@名前」 or 「@全員」 in a message: those people get a notification that says they were mentioned, kept apart
-- from the group's ordinary one so that later messages do not replace it. Everyone else is notified as before.
-- Until this is run mentions are still shown in the chat; only the notification stays the ordinary one.
-- Safe to run more than once.

-- Does msg mention this member? Same rules as mentions.js: the longest fitting name wins, and an @ inside a mail
-- address or link does not count.
create or replace function public.tcg_mentions(gid uuid, msg text, member_name text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare t text := regexp_replace(replace(coalesce(msg, ''), '＠', '@'), '[A-Za-z0-9_./-]@', ' ', 'g'); longer text;
begin
  if position('@' in t) = 0 then return false; end if;
  if position('@全員' in t) > 0 then return true; end if;
  for longer in select m.display_name from public.group_members m
      where m.group_id = gid and m.display_name <> member_name and starts_with(m.display_name, member_name)
      order by char_length(m.display_name) desc loop
    t := replace(t, '@' || longer, ' ');
  end loop;
  return position('@' || member_name in t) > 0;
end;
$$;

-- As in 010, with the mention wording added.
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
      and exists (select 1 from public.push_subscriptions p where p.user_id = m.user_id);
  get diagnostics n = row_count;
  if n > 0 then perform public.tcg_push_wake(); end if;
  return new;
end;
$$;

revoke all on function public.tcg_mentions(uuid, text, text), public.tcg_push_on_message() from public, anon, authenticated;
