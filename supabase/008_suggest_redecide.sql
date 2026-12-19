-- TCG Manager: change a past decision on a build suggestion (採用 ⇄ 見送り).
-- Run after 005_deck_share.sql. Safe to run more than once.
--
-- decide_suggestion (005) only decides open suggestions. redecide_suggestion changes one that was
-- already accepted or declined; the site changes the deck itself (puts the cards in or takes them out)
-- only after this has succeeded.

create or replace function public.redecide_suggestion(sug_id bigint, adopt boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare d public.shared_decks;
begin
  select sd.* into d from public.shared_decks sd join public.deck_suggestions s on s.deck_id = sd.id where s.id = sug_id;
  if d.id is null or coalesce(public.tcg_deck_role(d), '') not in ('owner', 'editor') then
    raise exception 'デッキの持ち主か共同編集者だけができる操作です。' using errcode = '42501';
  end if;
  update public.deck_suggestions set status = case when adopt then 'accepted' else 'declined' end, decided_by = (select auth.uid()), decided_at = now()
    where id = sug_id and status = case when adopt then 'declined' else 'accepted' end;
  if not found then
    raise exception 'この提案はもう変更されています。画面を更新してください。' using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.redecide_suggestion(bigint, boolean) from public, anon;
grant execute on function public.redecide_suggestion(bigint, boolean) to authenticated;
