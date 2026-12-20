-- TCG Manager: quoting a message in group chat (run after 001–012).
-- - A message can point at an earlier message of the same group (reply_to). The app shows the quoted
--   message above the bubble; tapping it scrolls to the original.
-- - A quote of a message from another group (or one that does not exist) is dropped, not refused.
-- - Unsending / removing the original keeps the link; the app then shows "削除されたメッセージ".
-- - send_message gets one more argument, `reply` (default null), so callers that leave it out work as before.
-- Safe to run more than once.

alter table public.group_messages
  add column if not exists reply_to bigint references public.group_messages (id) on delete set null;

-- Replace the four-argument version: two versions side by side would make calls without `reply` ambiguous.
drop function if exists public.send_message(uuid, uuid, text, jsonb);

-- Sends a message. Sending the same client id again returns the stored message instead of a copy.
create or replace function public.send_message(gid uuid, cid uuid, msg text, attached jsonb default '[]'::jsonb, reply bigint default null)
returns public.group_messages language plpgsql security definer set search_path = '' as $$
declare row public.group_messages;
begin
  perform public.tcg_require_member(gid);
  select * into row from public.group_messages m where m.sender_id = (select auth.uid()) and m.client_id = cid;
  if found then return row; end if;
  insert into public.group_messages (group_id, sender_id, client_id, body, cards, reply_to)
  values (gid, (select auth.uid()), cid, coalesce(msg, ''), public.tcg_clean_cards(attached),
          (select m.id from public.group_messages m where m.id = reply and m.group_id = gid))
  returning * into row;
  -- Your own message counts as read.
  insert into public.group_reads (group_id, user_id, last_read_id) values (gid, (select auth.uid()), row.id)
  on conflict (group_id, user_id) do update set last_read_id = greatest(public.group_reads.last_read_id, excluded.last_read_id), updated_at = now();
  return row;
end;
$$;

revoke all on function public.send_message(uuid, uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.send_message(uuid, uuid, text, jsonb, bigint) to authenticated;

-- Let the API see the new column and argument right away.
notify pgrst, 'reload schema';
