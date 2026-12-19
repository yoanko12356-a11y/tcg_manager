\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
\set C '33333333-3333-3333-3333-333333333333'
create or replace function pg_temp.expect_fail(sql text, label text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'PASS (denied) %: %', label, sqlerrm; return; end;
  raise exception 'FAIL: % should have been denied', label;
end $$;
create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS %', label; else raise exception 'FAIL: %', label; end if; end $$;
grant execute on function pg_temp.expect_fail(text,text), pg_temp.expect(boolean,text) to authenticated, anon;
-- stand-in for pg_net: remember the calls
create schema if not exists net;
create table if not exists net.calls (id serial, url text, body jsonb);
create or replace function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as $$ insert into net.calls (url, body) values (url, body) returning id::bigint $$;

-- A, B, C in one group
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('通知班', 'あきら') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select set_config('request.jwt.claim.sub', :'B', false); select public.join_group(:'code', 'ぼたん');
select set_config('request.jwt.claim.sub', :'C', false); select public.join_group(:'code', 'ちはる');

-- nobody has notifications on: nothing queued, nothing woken
select set_config('request.jwt.claim.sub', :'A', false);
select public.send_message(:'gid', gen_random_uuid(), 'こんにちは', '[]');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox) = 0 and (select count(*) from net.calls) = 0, 'no subscribers: nothing queued');
set role authenticated;

-- B turns notifications on (twice from the same browser = one row)
select set_config('request.jwt.claim.sub', :'B', false);
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/b1', 'pkB', 'auB');
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/b1', 'pkB2', 'auB2');
select pg_temp.expect(public.has_push_subscription('https://fcm.googleapis.com/fcm/send/b1'), 'B sees own subscription');
select pg_temp.expect_fail('select * from public.push_subscriptions', 'table not readable');
select pg_temp.expect_fail('select * from public.push_outbox', 'outbox not readable');
select pg_temp.expect_fail('select * from public.push_config', 'keys not readable');
select pg_temp.expect_fail('select public.tcg_push_claim(10)', 'claim not callable from the site');
select pg_temp.expect_fail('select public.tcg_push_wake()', 'wake not callable from the site');
select pg_temp.expect_fail($q$select public.save_push_subscription('http://evil/x', 'a', 'b')$q$, 'non-https endpoint refused');
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect_fail($q$select public.save_push_subscription('https://x/y', 'a', 'b')$q$, 'anon cannot subscribe');
reset role; set role authenticated;
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect(not public.has_push_subscription('https://fcm.googleapis.com/fcm/send/b1'), 'C does not see B''s subscription');
select public.delete_push_subscription('https://fcm.googleapis.com/fcm/send/b1');   -- not C's: no effect
reset role;
select pg_temp.expect((select count(*) from public.push_subscriptions) = 1 and (select p256dh from public.push_subscriptions) = 'pkB2', 'one row, updated keys, C could not delete it');
set role authenticated;

-- A sends: B is notified, A (sender) and C (no subscription) are not
select set_config('request.jwt.claim.sub', :'A', false);
select public.send_message(:'gid', gen_random_uuid(), E'今日\n  集まれる？', '[]');
select public.send_message(:'gid', gen_random_uuid(), '', '[{"key":"id:1","name":"x"},{"key":"id:2","name":"y"}]');
select public.send_message(:'gid', gen_random_uuid(), E'デッキ「赤単」を共有しました\nhttps://x/?deck=ABCDEFGHJK', '[]');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox where user_id = :'B') = 3 and (select count(*) from public.push_outbox) = 3, 'three notifications for B only');
select pg_temp.expect((select payload->>'body' from public.push_outbox order by id limit 1) = 'あきら：今日 集まれる？', 'body is sender: text');
select pg_temp.expect((select payload->>'title' from public.push_outbox order by id limit 1) = '通知班', 'title is the group name');
select pg_temp.expect((select payload->>'url' from public.push_outbox order by id limit 1) = '?group=' || :'gid', 'opens the group');
select pg_temp.expect((select payload->>'body' from public.push_outbox order by id offset 1 limit 1) = 'あきら：カードを2枚送りました', 'cards only');
select pg_temp.expect((select payload->>'body' from public.push_outbox order by id offset 2 limit 1) = 'あきら：デッキを共有しました', 'deck link');
select pg_temp.expect((select count(*) from net.calls) = 3 and (select body->>'type' from net.calls limit 1) = 'run', 'edge function woken once per message');

-- service role claims them once
set role service_role;
select pg_temp.expect((select count(*) from public.tcg_push_claim(2)) = 2, 'claim takes 2');
select pg_temp.expect((select count(*) from public.tcg_push_claim(10)) = 1, 'then the last one');
select pg_temp.expect((select count(*) from public.tcg_push_claim(10)) = 0, 'nothing left');
reset role;
insert into public.push_outbox (user_id, payload, created_at) values (:'B', '{}', now() - interval '2 days');
set role service_role;
select pg_temp.expect((select count(*) from public.tcg_push_claim(10)) = 0, 'stale notification dropped, not sent');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox) = 0, 'stale row removed');

-- build suggestion: owner A and co-editor B are told; the author C is not
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/a1', 'pkA', 'auA');
select (public.share_deck('d1', '赤単', '{"schemaVersion":1,"id":"d1","name":"x","cards":[{"id":"c1","cardKey":"k1"}],"cardSnapshots":{"k1":{"name":"ボルシャック"}},"layout":{"order":["c1"],"positions":{}},"sort":"cost-asc"}', 'link', '{}', true, 'あきら'))->>'code' as dcode \gset
select (public.get_shared_deck(:'dcode'))->>'id' as sid \gset
select public.set_deck_editors(:'sid', array[:'B']::uuid[]);
select set_config('request.jwt.claim.sub', :'C', false);
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/c1', 'pkC', 'auC');
select public.suggest_cards(:'dcode', '[]', '[{"key":"id:9","name":"ドギラゴン","count":1}]', '打点が欲しい', 'ちはる');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox) = 2 and not exists (select 1 from public.push_outbox where user_id = :'C'), 'owner and co-editor notified, author not');
select pg_temp.expect((select payload->>'body' from public.push_outbox where user_id = :'A') = 'ちはるさんから「赤単」へ：打点が欲しい' and (select payload->>'url' from public.push_outbox where user_id = :'A') = '?deck=' || :'dcode', 'suggestion text and link');

-- the message still goes through when waking fails
drop function net.http_post(text, jsonb, jsonb);
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.send_message(:'gid', gen_random_uuid(), 'まだ届く？', '[]');
reset role;
select pg_temp.expect((select count(*) from public.group_messages where body = 'まだ届く？') = 1, 'message saved even if waking fails');

-- account deleted: its subscriptions go too
delete from auth.users where id = :'B';
select pg_temp.expect(not exists (select 1 from public.push_subscriptions where user_id = :'B'), 'subscriptions removed with the account');
select 'push tests done';
