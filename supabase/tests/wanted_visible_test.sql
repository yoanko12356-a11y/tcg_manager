-- Run after 001–011 on a test database (see mock_supabase.sql).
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
create or replace function pg_temp.login(who text) returns void language sql as $$ select set_config('request.jwt.claim.sub', who, false) $$;
grant execute on function pg_temp.expect_fail(text,text), pg_temp.expect(boolean,text), pg_temp.login(text) to authenticated, anon;
-- stand-in for pg_net: remember the calls
create schema if not exists net;
create table if not exists net.calls (id serial, url text, body jsonb);
create or replace function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as $$ insert into net.calls (url, body) values (url, body) returning id::bigint $$;
grant usage on schema net to authenticated; grant all on net.calls to authenticated; grant usage on sequence net.calls_id_seq to authenticated;

-- A and B in one group, C outside. A wants two cards.
insert into public.user_lists (user_id, kind, data, updated_at) values (:'A', 'favorite', '{"ボルシャック・ドラゴン(DM24RP1 12/77)": 2, "x(DM1 1/1)": 1}', now()), (:'A', 'collection', '{"y(DM1 2/2)": 3}', now())
  on conflict do nothing;
set role authenticated; select pg_temp.login(:'A');
select public.create_group('班', 'エー') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select pg_temp.login(:'B'); select public.join_group(:'code', 'ビー');

-- off by default
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'gid', :'A'), 'wanted list hidden by default');
select pg_temp.login(:'A'); select public.set_my_wanted_visible(:'gid', true);
select pg_temp.login(:'B');
select pg_temp.expect(public.member_wanted(:'gid', :'A') = '{"ボルシャック・ドラゴン(DM24RP1 12/77)": 2, "x(DM1 1/1)": 1}', 'member sees the wanted list');
select pg_temp.expect_fail(format('select public.member_collection(%L, %L)', :'gid', :'A'), 'the collection stays hidden');
select pg_temp.login(:'A');
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'gid', :'B'), 'only the one who turned it on is visible');
select pg_temp.login(:'C');
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'gid', :'A'), 'outsider cannot see it');
select pg_temp.expect_fail(format('select public.set_my_wanted_visible(%L, true)', :'gid'), 'outsider cannot change settings');
reset role;
select pg_temp.expect(not (select wanted_visible from public.group_members where group_id = :'gid' and user_id = :'B'), 'B setting untouched');
set role authenticated;
select pg_temp.expect_fail('update public.group_members set wanted_visible = true', 'no direct table writes');

-- turning it off, leaving and coming back
select pg_temp.login(:'A'); select public.set_my_wanted_visible(:'gid', false);
select pg_temp.login(:'B');
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'gid', :'A'), 'hidden again after turning off');
select public.set_my_wanted_visible(:'gid', true);
select public.leave_group(:'gid');
reset role;
select pg_temp.expect(not (select wanted_visible from public.group_members where group_id = :'gid' and user_id = :'B'), 'leaving turns it off');
set role authenticated;
select public.join_group(:'code', 'ビー');
reset role;
select pg_temp.expect(not (select wanted_visible from public.group_members where group_id = :'gid' and user_id = :'B'), 'still off after joining again');

-- friend request notifications (already in 010): B has notifications on
insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values ('https://push.example/b', :'B', 'k', 'a');
delete from public.push_outbox; delete from net.calls;
set role authenticated;
select pg_temp.login(:'A'); select public.save_profile('エー');
select pg_temp.login(:'B'); select public.save_profile('ビー');
select pg_temp.login(:'A'); select public.send_friend_request(:'B');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox where user_id = :'B' and payload->>'title' = 'フレンド申請が届きました'
  and payload->>'body' = 'エーさんから' and payload->>'url' = '?friends=1') = 1, 'friend request queues a notification for B');
select pg_temp.expect((select count(*) from net.calls) >= 1, 'push function woken');
select pg_temp.expect((select count(*) from public.push_outbox where user_id = :'A') = 0, 'A (no notifications) gets nothing');
set role authenticated;
select pg_temp.login(:'B'); select public.answer_friend_request(:'A', true);
select pg_temp.login(:'A'); select public.send_friend_request(:'B');
reset role;
select pg_temp.expect((select count(*) from public.push_outbox where user_id = :'B') = 1, 'no second notification once friends');

-- friends see it in the one-to-one chat too, and ending the friendship turns it off
set role authenticated; select pg_temp.login(:'A');
select f->>'group_id' as dm from jsonb_array_elements(public.my_friends()->'friends') f where f->>'user_id' = :'B' \gset
select public.set_my_wanted_visible(:'dm', true);
select pg_temp.login(:'B');
select pg_temp.expect(public.member_wanted(:'dm', :'A') ? 'x(DM1 1/1)', 'friend sees it in the one-to-one chat');
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'gid', :'A'), 'but not in the group where it is off');
select public.remove_friend(:'A');
reset role;
select pg_temp.expect(not (select wanted_visible from public.group_members where group_id = :'dm' and user_id = :'A'), 'ending the friendship turns it off');
set role authenticated; select pg_temp.login(:'B');
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'dm', :'A'), 'no longer visible');
select pg_temp.login(''); 
select pg_temp.expect_fail(format('select public.member_wanted(%L, %L)', :'gid', :'A'), 'anon cannot see it');
