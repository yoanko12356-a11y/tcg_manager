-- Run after 001–012 on a test database (see mock_supabase.sql).
\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
\set C '33333333-3333-3333-3333-333333333333'
\set D '44444444-4444-4444-4444-444444444444'
\set E '55555555-5555-5555-5555-555555555555'
\set F '66666666-6666-6666-6666-666666666666'
create or replace function pg_temp.expect_fail(sql text, label text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'PASS (denied) %: %', label, sqlerrm; return; end;
  raise exception 'FAIL: % should have been denied', label;
end $$;
create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS %', label; else raise exception 'FAIL: %', label; end if; end $$;
create or replace function pg_temp.login(who text) returns void language sql as $$ select set_config('request.jwt.claim.sub', who, false) $$;
grant execute on function pg_temp.expect_fail(text,text), pg_temp.expect(boolean,text), pg_temp.login(text) to authenticated, anon;
create schema if not exists net;
create table if not exists net.calls (id serial, url text, body jsonb);
create or replace function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as $$ insert into net.calls (url, body) values (url, body) returning id::bigint $$;
grant usage on schema net to authenticated; grant all on net.calls to authenticated; grant usage on sequence net.calls_id_seq to authenticated;
insert into auth.users (id) values (:'D'), (:'E'), (:'F') on conflict do nothing;

-- collections: A holds 1 X; B 1 X (P1); C 3 X (P2) and 1 Z; E holds X but does not take proposals; F 2 X; D nothing
insert into public.user_lists (user_id, kind, data, updated_at) values
  (:'A', 'collection', '{"X(DM1 1/1)": 1}', now()),
  (:'B', 'collection', '{"X(DMP1 1/1)": 1}', now()),
  (:'C', 'collection', '{"X(DMP2 2/2)": 3, "Z(DM3 3/3)": 1}', now()),
  (:'E', 'collection', '{"X(DM1 1/1)": 4}', now()),
  (:'F', 'collection', '{"X(DM1 1/1)": 2}', now());
insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values
  ('https://push.example/a', :'A', 'k', 'a'), ('https://push.example/b', :'B', 'k', 'a'), ('https://push.example/c', :'C', 'k', 'a'),
  ('https://push.example/e', :'E', 'k', 'a'), ('https://push.example/f', :'F', 'k', 'a');

set role authenticated; select pg_temp.login(:'A');
select public.create_group('班', 'エー') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select pg_temp.login(:'B'); select public.join_group(:'code', 'ビー');
select pg_temp.login(:'C'); select public.join_group(:'code', 'シー');
select pg_temp.login(:'D'); select public.join_group(:'code', 'ディー');
select pg_temp.login(:'E'); select public.join_group(:'code', 'イー');
select pg_temp.login(:'F'); select public.join_group(:'code', 'エフ');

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
reset role;
-- B, C, D and F are A's friends and show A their collection; E is a friend who does not
select pg_temp.befriend(:'A', u::uuid, array[u]::uuid[]) from unnest(array[:'B', :'C', :'D', :'F']) u;
select pg_temp.befriend(:'A', :'E', '{}');
set role authenticated;

-- a private deck asks nobody
select pg_temp.login(:'A');
\set deck '{"cards":[{"id":"1","cardKey":"kx"},{"id":"2","cardKey":"kx"},{"id":"3","cardKey":"kx"},{"id":"4","cardKey":"ky"}],"cardSnapshots":{"kx":{"name":"X(DM1 1/1)","image_url":"https://img/x.jpg"},"ky":{"name":"Y(DM2 2/2)"}}}'
select public.share_deck('d1', '赤単', :'deck', 'private', '{}', true, 'エー')->>'id' as did \gset
reset role;
select pg_temp.expect((select count(*) from public.card_requests where needed > 0) = 0 and (select count(*) from public.push_outbox) = 0, 'private deck: nothing asked');

-- sharing with the group: X is 2 short (3 in the deck, 1 held), Y 1 short
set role authenticated; select pg_temp.login(:'A');
select public.share_deck('d1', '赤単', :'deck', 'groups', array[:'gid']::uuid[], true, 'エー');
reset role;
select id as rx from public.card_requests where title = 'X' \gset
select pg_temp.expect((select needed from public.card_requests where title = 'X') = 2 and (select needed from public.card_requests where title = 'Y') = 1, 'missing copies worked out');
select pg_temp.expect((select array_agg(user_id order by user_id) from public.push_outbox where payload->>'tag' = 'request-' || :'rx') = array[:'B', :'C', :'F']::uuid[], 'friends who show their collection and hold it are asked (not E, not D, not A)');
select pg_temp.expect((select payload->>'body' from public.push_outbox where user_id = :'B' and payload->>'tag' = 'request-' || :'rx') = 'エーさんのデッキ「赤単」に「X」があと2枚必要です（あなたの所持 1枚）', 'notification text');
select pg_temp.expect((select count(*) from public.push_outbox where payload->>'tag' like 'request-%' and payload->>'tag' <> 'request-' || :'rx') = 0, 'nobody holds Y: nobody asked');

-- sharing again does not ask again
delete from public.push_outbox;
set role authenticated; select pg_temp.login(:'A');
select public.share_deck('d1', '赤単', :'deck', 'groups', array[:'gid']::uuid[], true, 'エー');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox) = 0, 'each person is asked once per card');

-- home screen lists
set role authenticated; select pg_temp.login(:'B');
select pg_temp.expect((select count(*) from public.my_card_requests()) = 1, 'B sees the request');
select pg_temp.expect((select r->>'remaining' from public.my_card_requests() r) = '2' and (select r->'printings'->0->>'name' from public.my_card_requests() r) = 'X(DMP1 1/1)', 'with what is missing and my printing');
select pg_temp.login(:'A');
select pg_temp.expect((select count(*) from public.my_card_requests()) = 0, 'the owner is not asked');
select pg_temp.login(:'E');
select pg_temp.expect((select count(*) from public.my_card_requests()) = 0, 'E (not taking proposals) sees nothing');
select pg_temp.expect_fail(format('select public.approve_card_request(%L, %L)', :'rx', 'X(DM1 1/1)'), 'E cannot answer');
select pg_temp.login(:'D');
select pg_temp.expect_fail(format('select public.approve_card_request(%L, %L)', :'rx', 'X(DM1 1/1)'), 'D holds none');

-- B gives 1 of the 2: the rest stays open, the others are told it is 1 now
reset role; delete from public.push_outbox; set role authenticated;
select pg_temp.login(:'B');
select pg_temp.expect_fail(format('select public.approve_card_request(%L, %L)', :'rx', 'X(DM1 1/1)'), 'B cannot give a printing B does not hold');
select public.approve_card_request(:'rx', 'X(DMP1 1/1)')->>'id' as tb \gset
reset role;
select pg_temp.expect((select status from public.trades where id = :'tb') = 'accepted' and (select cards->0->>'count' from public.trades where id = :'tb') = '1'
  and (select giver_id from public.trades where id = :'tb') = :'B', 'hand-over starts as 受け渡し待ち for 1 copy');
select pg_temp.expect((select count(*) from public.push_outbox where user_id = :'A' and payload->>'title' = '譲渡の連絡') = 1, 'the owner is told');
select pg_temp.expect((select array_agg(user_id order by user_id) from public.push_outbox where payload->>'tag' = 'request-' || :'rx' and (payload->>'quiet')::boolean) = array[:'C', :'F']::uuid[]
  and (select payload->>'body' from public.push_outbox where user_id = :'C' and payload->>'tag' = 'request-' || :'rx') like '%あと1枚になりました', 'others updated to 1 copy');
set role authenticated; select pg_temp.login(:'B');
select pg_temp.expect((select count(*) from public.my_card_requests()) = 0, 'B no longer listed');
select pg_temp.expect_fail(format('select public.approve_card_request(%L, %L)', :'rx', 'X(DMP1 1/1)'), 'B cannot answer twice');
select pg_temp.login(:'C');
select pg_temp.expect((select r->>'remaining' from public.my_card_requests() r) = '1', 'C sees 1 left');

-- C (holds 3) is next: only 1 is taken, the request closes, F is told it is done
reset role; delete from public.push_outbox; set role authenticated;
select public.approve_card_request(:'rx', 'X(DMP2 2/2)')->>'id' as tc \gset
reset role;
select pg_temp.expect((select cards->0->>'count' from public.trades where id = :'tc') = '1', 'only what is missing is taken');
select pg_temp.expect((select closed_at is not null from public.card_requests where id = :'rx'), 'request closed');
select pg_temp.expect((select array_agg(user_id) from public.push_outbox where payload->>'tag' = 'request-' || :'rx') = array[:'F']::uuid[]
  and (select payload->>'title' from public.push_outbox where user_id = :'F') = '「X」は揃いました', 'F told it is done (B and C are giving)');
set role authenticated; select pg_temp.login(:'F');
select pg_temp.expect((select count(*) from public.my_card_requests()) = 0, 'gone from F home');
select pg_temp.expect_fail(format('select public.approve_card_request(%L, %L)', :'rx', 'X(DM1 1/1)'), 'too late: first come, first served');

-- the owner cancels B: open again for 1, F sees it again, nobody notified twice
reset role; delete from public.push_outbox; set role authenticated;
select pg_temp.login(:'A'); select public.cancel_trade(:'tb');
reset role;
select pg_temp.expect((select closed_at is null from public.card_requests where id = :'rx'), 'cancel opens it again');
select pg_temp.expect((select count(*) from public.push_outbox where payload->>'tag' = 'request-' || :'rx' and payload->>'quiet' is null) = 0, 'no second (sounding) request notification');
set role authenticated; select pg_temp.login(:'F');
select pg_temp.expect((select r->>'remaining' from public.my_card_requests() r) = '1', 'F sees 1 left again');

-- C hands over and the owner's collection takes it in: still covered, nothing reopens
select pg_temp.login(:'C'); select public.complete_trade(:'tc');
reset role;
select pg_temp.expect((select public.tcg_request_remaining(r) from public.card_requests r where id = :'rx') = 1, 'done but not yet in the collection still counts');
set role authenticated; select pg_temp.login(:'A'); select count(*) from public.claim_trade_effects();
reset role;
update public.user_lists set data = '{"X(DM1 1/1)": 1, "X(DMP2 2/2)": 1}' where user_id = :'A' and kind = 'collection';
select pg_temp.expect((select needed from public.card_requests where id = :'rx') = 1, 'collection update lowers what is missing');
-- the owner buys the last one
delete from public.push_outbox;
update public.user_lists set data = '{"X(DM1 1/1)": 2, "X(DMP2 2/2)": 1}' where user_id = :'A' and kind = 'collection';
select pg_temp.expect((select closed_at is not null and needed = 0 from public.card_requests where id = :'rx'), 'buying the card closes it');
select pg_temp.expect((select array_agg(user_id order by user_id) from public.push_outbox where payload->>'tag' = 'request-' || :'rx') = array[:'B', :'F']::uuid[], 'told it is done (not C, who gave)');

-- a card added to the deck later is asked for
delete from public.push_outbox;
update public.shared_decks set data = jsonb_set(jsonb_set(data, '{cards}', data->'cards' || '[{"id":"9","cardKey":"kz"}]'), '{cardSnapshots,kz}', '{"name":"Z(DM3 3/3)"}') where id = :'did';
select pg_temp.expect((select array_agg(user_id) from public.push_outbox where payload->>'title' = 'このカード、譲ってくれる？') = array[:'C']::uuid[], 'new missing card: its holder is asked');

-- a holder who stops showing their collection is not asked any more; making the deck private closes them
reset role; update public.group_members m set collection_visible = false from public.groups g where g.id = m.group_id and g.kind = 'dm' and m.user_id = :'C';
set role authenticated; select pg_temp.login(:'C');
select pg_temp.expect((select count(*) from public.my_card_requests()) = 0, 'stopped showing: nothing listed');
select pg_temp.login(:'A');
select public.share_deck('d1', '赤単', :'deck', 'private', '{}', true, 'エー');
reset role;
select pg_temp.expect((select count(*) from public.card_requests where deck_id = :'did' and closed_at is null) = 0, 'private deck: all closed');
set role authenticated;
select pg_temp.expect_fail('select * from public.card_requests', 'no direct table reads');
select pg_temp.login('');
select pg_temp.expect_fail('select public.my_card_requests()', 'anon');
