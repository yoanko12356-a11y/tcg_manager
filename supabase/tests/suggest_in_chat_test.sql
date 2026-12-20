\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS %', label; else raise exception 'FAIL: %', label; end if; end $$;
create or replace function pg_temp.login(who text) returns void language sql as $$ select set_config('request.jwt.claim.sub', who, false) $$;
grant execute on function pg_temp.expect(boolean,text), pg_temp.login(text) to authenticated;
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (:'A', 'https://fcm.googleapis.com/fcm/send/x', repeat('a', 87), repeat('b', 22));
set role authenticated; select pg_temp.login(:'A');
select public.create_group('班', 'A') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select pg_temp.login(:'B'); select public.join_group(:'code', 'B');
select public.send_message(:'gid', gen_random_uuid(), E'構築提案\nhttps://x.test/?deck=ABCDEFGHJK&suggest=12');
reset role; select pg_temp.expect((select count(*) from public.push_outbox) = 0, 'a suggestion message sends no chat notification'); set role authenticated;
select public.send_message(:'gid', gen_random_uuid(), E'デッキ\nhttps://x.test/?deck=ABCDEFGHJK');
reset role; select pg_temp.expect((select count(*) from public.push_outbox) = 1, 'ordinary messages still notify'); set role authenticated;
select pg_temp.login(:'A');
select pg_temp.expect((select unread from public.my_unread_counts()) = 2, 'counted as unread while shown');
select public.set_my_suggest_in_chat(:'gid', false);
select pg_temp.expect((select unread from public.my_unread_counts()) = 1, 'not counted once hidden');
select pg_temp.expect((select suggest_in_chat from public.group_members where group_id = :'gid' and user_id = :'B'), 'only my own setting changed');
