\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
\set C '33333333-3333-3333-3333-333333333333'
\set D '44444444-4444-4444-4444-444444444444'
create or replace function pg_temp.expect_fail(sql text, label text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'PASS (denied) %: %', label, sqlerrm; return; end;
  raise exception 'FAIL: % should have been denied', label;
end $$;
create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS %', label; else raise exception 'FAIL: %', label; end if; end $$;
create or replace function pg_temp.login(who text) returns void language sql as $$ select set_config('request.jwt.claim.sub', who, false) $$;
grant execute on function pg_temp.expect_fail(text,text), pg_temp.expect(boolean,text), pg_temp.login(text) to authenticated, anon;

set role authenticated; select pg_temp.login(:'A');
select public.create_group('班', 'Aの班名') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select pg_temp.login(:'B'); select public.join_group(:'code', 'Bの班名');
select pg_temp.login(:'C'); select public.join_group(:'code', 'Cの班名');

-- names on shared decks: the group's display name wins over the stored one
select pg_temp.login(:'A');
\set deck '{"cards":[{"id":"1","cardKey":"k"}],"cardSnapshots":{"k":{"name":"x"}},"concept":"速攻","heroNotes":{"k":"強い","z":5}}'
select public.share_deck('d1', '赤単', :'deck', 'groups', array[:'gid']::uuid[], true, 'Google 本名')->>'code' as dcode \gset
select pg_temp.login(:'B');
select pg_temp.expect(public.get_shared_deck(:'dcode')->>'owner_name' = 'Aの班名', 'viewer sees the group display name');
select pg_temp.expect(public.get_shared_deck(:'dcode')->'data'->>'concept' = '速攻', 'concept is kept');
select pg_temp.expect(public.get_shared_deck(:'dcode')->'data'->'heroNotes' = '{"k":"強い"}', 'hero notes are kept, junk dropped');
select pg_temp.expect(public.get_shared_deck(:'dcode')->'my_group_ids' = jsonb_build_array(:'gid'), 'viewer learns the common group');
select public.suggest_cards(:'dcode', '[{"key":"k","count":1}]', '[]', '', 'Google B');
select pg_temp.login(:'A');
select pg_temp.expect((select s->>'author_name' from public.deck_suggestions_for(:'dcode') s) = 'Bの班名', 'suggestion author uses the group name');

-- friends
select pg_temp.expect_fail(format('select public.send_friend_request(%L)', :'B'), 'profile needed first');
select public.save_profile('エー')->>'friend_code' as acode \gset
select pg_temp.login(:'D');
select public.save_profile('ディー');
select pg_temp.expect_fail(format('select public.send_friend_request(%L)', :'A'), 'stranger without a code');
select pg_temp.expect(public.preview_friend_code(:'acode')->>'display_name' = 'エー', 'code preview');
select pg_temp.expect(public.send_friend_request_by_code(lower(:'acode')) = 'sent', 'request by code');
select pg_temp.expect_fail(format('select public.answer_friend_request(%L, true)', :'A'), 'cannot accept my own request');
select pg_temp.expect((select count(*) from public.groups) = 0, 'no chat before acceptance');
select pg_temp.login(:'A');
select pg_temp.expect(public.my_friends()->'friends'->0->>'state' = 'incoming', 'incoming request listed');
select pg_temp.expect(public.answer_friend_request(:'D', true) = 'friend', 'accepted');
select public.my_friends()->'friends'->0->>'group_id' as dm \gset
select pg_temp.expect(:'dm' <> '', 'chat opened');
select public.send_message(:'dm', gen_random_uuid(), 'やあ');
select pg_temp.login(:'B');
select pg_temp.expect((select count(*) from public.group_messages where group_id = :'dm') = 0, 'others cannot read the one-to-one chat');
select public.save_profile('ビー');
select pg_temp.expect(public.send_friend_request(:'A') = 'sent', 'request inside a group');
select pg_temp.login(:'A');
select pg_temp.expect(public.send_friend_request(:'B') = 'friend', 'asking back makes friends');
select pg_temp.login(:'D');
select pg_temp.expect((select body from public.group_messages where group_id = :'dm') = 'やあ', 'friend reads the message');
select invite_code as dmcode from public.groups where id = :'dm' \gset
select pg_temp.expect_fail(format('select public.leave_group(%L)', :'dm'), 'cannot leave a one-to-one chat');
select pg_temp.login(:'A');
select pg_temp.expect_fail(format('select public.leave_group(%L)', :'dm'), 'other side cannot leave either');
select pg_temp.expect_fail(format('select public.delete_group(%L)', :'dm'), 'cannot delete a one-to-one chat');
select pg_temp.expect_fail(format('select public.renew_invite(%L)', :'dm'), 'no invites for a one-to-one chat');
select pg_temp.login(:'C');
select pg_temp.expect_fail(format('select public.join_group(%L, %L)', :'dmcode', 'C'), 'nobody can join it by code');
select pg_temp.expect((select count(*) from public.preview_invite(:'dmcode')) = 0, 'no preview either');

-- collections and settings: everything starts off
reset role;
insert into public.user_lists (user_id, kind, data, updated_at) values
  (:'A', 'favorite', '{"ボルシャック(DM01 1/10)":2,"未所持(DM01 2/10)":1}', now()), (:'B', 'collection', '{"ボルシャック(DMEX1 5/9)":3,"別(DM02 1/1)":1}', now()),
  (:'C', 'collection', '{"ボルシャック(DM01 1/10)":1}', now());
set role authenticated; select pg_temp.login(:'A');
select pg_temp.expect((select count(*) from public.trade_matches()) = 0, 'no matches while everything is off');
select pg_temp.expect_fail(format('select public.member_collection(%L, %L)', :'gid', :'B'), 'collection hidden by default');
-- showing the collection to a group is for looking only: hand-overs follow the friends' setting
select pg_temp.login(:'B'); select public.set_my_trade_settings(:'gid', false, false, true);
select pg_temp.login(:'A');
select pg_temp.expect(public.member_collection(:'gid', :'B') ? '別(DM02 1/1)', 'collection visible when allowed');
select pg_temp.expect_fail(format('select public.member_collection(%L, %L)', :'gid', :'C'), 'not for someone who did not allow it');
select pg_temp.expect((select count(*) from public.trade_matches()) = 0, 'shown to the group only: no match');
select f->>'group_id' as dmb from jsonb_array_elements(public.my_friends()->'friends') f where f->>'user_id' = :'B' \gset
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, false, %L)', :'gid', :'B', 'give', '[{"name":"x","count":1}]'), 'friend who does not show their collection');
select pg_temp.login(:'B'); select public.set_my_trade_settings(:'dmb', false, false, true);
select pg_temp.login(:'A');
select pg_temp.expect((select count(*) from public.trade_matches()) = 1 and (select m->>'dm_id' = :'dmb' and m->>'name' = 'ビー' from public.trade_matches() m), 'friend who shows it: one match, though we share a group too');
select pg_temp.expect((select m->'cards' = '[{"name":"ボルシャック(DMEX1 5/9)","count":3}]' from public.trade_matches() m), 'shows the printing they hold');
select pg_temp.expect((select count(*) from public.groups where id = :'gid' and not trade_enabled) = 1, 'the old group switch does not matter');

-- proposals
\set cards '[{"name":"ボルシャック(DMEX1 5/9)","count":2}]'
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, false, %L)', :'gid', :'C', 'give', :'cards'), 'not a friend');
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, false, %L)', :'gid', :'B', 'exchange', :'cards'), 'exchange needs both sides');
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, true, %L)', :'gid', :'B', 'give', :'cards'), 'giving needs my own collection shown');
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, true, %L, %L)', :'gid', :'B', 'exchange', :'cards', :'cards'), 'an exchange needs both');
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, false, %L)', :'gid', :'B', 'lend', :'cards'), 'lending needs a return date');
select pg_temp.expect_fail(format('select public.propose_trade(%L, %L, %L, false, %L)', :'gid', :'B', 'give', '[{"name":"x","count":0}]'), 'count must be positive');
select public.propose_trade(:'gid', :'B', 'give', false, :'cards')->>'id' as t \gset
select pg_temp.expect_fail(format('select public.answer_trade(%L, true)', :'t'), 'proposer cannot accept');
select pg_temp.expect_fail(format('select public.complete_trade(%L)', :'t'), 'not done before acceptance');
select pg_temp.login(:'C');
select pg_temp.expect_fail(format('select public.get_trade(%L)', :'t'), 'outsider cannot see it');
select pg_temp.expect_fail(format('select public.cancel_trade(%L)', :'t'), 'outsider cannot cancel it');
select pg_temp.login(:'B');
select pg_temp.expect(public.answer_trade(:'t', true)->>'status' = 'accepted', 'target accepts');
select pg_temp.expect((select count(*) from public.claim_trade_effects()) = 0, 'nothing moves at OK');
select pg_temp.expect(public.complete_trade(:'t')->>'status' = 'completed', 'either side completes');
select pg_temp.login(:'A');
select pg_temp.expect_fail(format('select public.complete_trade(%L)', :'t'), 'second press does nothing');
select pg_temp.expect((select e->'plus' = :'cards' and e->'minus' = '[]' from public.claim_trade_effects() e), 'receiver gains the cards');
select pg_temp.expect((select count(*) from public.claim_trade_effects()) = 0, 'only once');
select pg_temp.login(:'B');
select pg_temp.expect((select e->'minus' = :'cards' and e->'plus' = '[]' from public.claim_trade_effects() e), 'giver loses them');
select pg_temp.expect(public.undo_trade(:'t')->>'status' = 'accepted', 'undo within 3 days');
select pg_temp.expect((select (e->>'undo')::boolean and e->'plus' = :'cards' from public.claim_trade_effects() e), 'undo gives them back');
select public.complete_trade(:'t');
reset role; update public.trades set done_at = now() - interval '4 days' where id = :'t'; set role authenticated;
select pg_temp.expect_fail(format('select public.undo_trade(%L)', :'t'), 'no undo after 3 days');
select pg_temp.expect(jsonb_array_length(public.get_trade(:'t')->'events') = 5, 'every step is kept');
select pg_temp.expect_fail('delete from public.trade_events', 'history cannot be deleted');
-- lending
select public.propose_trade(:'dmb', :'A', 'lend', true, :'cards', '[]', current_date + 7)->>'id' as l \gset
select pg_temp.login(:'A'); select public.answer_trade(:'l', true);
select pg_temp.expect(public.complete_trade(:'l')->>'status' = 'lent', 'lent');
select pg_temp.expect((select count(*) from public.claim_trade_effects() e where e->>'trade_id' = :'l') = 0, 'lending does not change collections');
select pg_temp.expect(public.return_trade(:'l')->>'status' = 'returned', 'returned');
-- the group's creator can stop one between others; blocking closes everything
-- makes two people friends; shows: who lets the other see their collection
create or replace function pg_temp.befriend(a uuid, b uuid, shows uuid[]) returns uuid language plpgsql as $$
declare gid uuid;
begin
  insert into public.profiles (user_id, display_name, friend_code) values (a, 'ア', public.tcg_new_friend_code()), (b, 'イ', public.tcg_new_friend_code()) on conflict do nothing;
  insert into public.friendships (user_low, user_high, requested_by, status) values (least(a, b), greatest(a, b), a, 'accepted') on conflict (user_low, user_high) do update set status = 'accepted';
  gid := public.tcg_open_dm(a, b);
  update public.group_members set collection_visible = (user_id = any (shows)) where group_id = gid;
  return gid;
end $$;
reset role; select pg_temp.befriend(:'C', :'B', array[:'B']::uuid[]); set role authenticated; select pg_temp.login(:'C');
select public.propose_trade(:'gid', :'B', 'give', false, :'cards')->>'id' as s \gset
select pg_temp.login(:'A'); select public.cancel_trade(:'s');
select pg_temp.login(:'C'); select pg_temp.expect(public.get_trade(:'s')->>'status' = 'cancelled' and (public.get_trade(:'s')->'events'->1->>'admin')::boolean, 'creator stopped it');
select pg_temp.login(:'A'); select public.propose_trade(:'gid', :'B', 'give', false, :'cards')->>'id' as o \gset
select pg_temp.login(:'B'); select public.block_user(:'A');
select pg_temp.expect(public.get_trade(:'o')->>'status' = 'cancelled', 'blocking cancels open proposals');
select pg_temp.expect((select count(*) from public.groups where id = :'dmb') = 0, 'blocking closes the chat');
select pg_temp.login(:'A');
select pg_temp.expect((select count(*) from public.trade_matches()) = 0, 'no matches with someone who blocked me');
select pg_temp.expect_fail(format('select public.send_friend_request(%L)', :'B'), 'cannot ask again');
select pg_temp.expect_fail(format('select public.member_collection(%L, %L)', :'gid', :'B'), 'collection closed too');
-- unfriend, then friends again: history is back
select public.remove_friend(:'D');
select pg_temp.expect((select count(*) from public.group_messages where group_id = :'dm') = 0, 'chat closed after unfriending');
select pg_temp.expect_fail(format('select public.send_message(%L, gen_random_uuid(), %L)', :'dm', 'x'), 'cannot send after unfriending');
select pg_temp.login(:'D'); select public.send_friend_request_by_code(:'acode');
select pg_temp.login(:'A'); select public.answer_friend_request(:'D', true);
select pg_temp.expect((select count(*) from public.group_messages where group_id = :'dm') = 1, 'history returns');
select public.report_user(:'B', 'お金を要求された');
select pg_temp.expect_fail('select * from public.user_reports', 'reports are not readable');
set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect_fail('select public.my_trades()', 'anon has no access');
select pg_temp.expect_fail('select public.my_friends()', 'anon has no friends list');
