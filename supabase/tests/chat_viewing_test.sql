\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
\set C '33333333-3333-3333-3333-333333333333'
create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS %', label; else raise exception 'FAIL: %', label; end if; end $$;
create or replace function pg_temp.login(who text) returns void language sql as $$ select set_config('request.jwt.claim.sub', who, false) $$;
-- who was told they were mentioned by the messages since the last call
create or replace function pg_temp.told() returns text language sql as $$
  with d as (delete from public.push_outbox returning user_id, payload)
  select coalesce(string_agg(left(user_id::text, 1), ',' order by user_id) filter (where payload->>'tag' like 'mention-%'), '') || '/' || count(*) from d $$;
grant execute on function pg_temp.expect(boolean,text), pg_temp.login(text) to authenticated;
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
  select u::uuid, 'https://fcm.googleapis.com/fcm/send/' || u, repeat('a', 87), repeat('b', 22) from unnest(array[:'A', :'B', :'C']) u;
create or replace function pg_temp.sent() returns text language sql as $$
  with d as (delete from public.push_outbox returning user_id) select coalesce(string_agg(left(user_id::text, 1), ',' order by user_id), '') from d $$;
set role authenticated; select pg_temp.login(:'A');
select public.create_group('班', 'エー') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select public.create_group('別', 'エー') as other \gset
select pg_temp.login(:'B'); select public.join_group(:'code', 'ビー');
select pg_temp.login(:'C'); select public.join_group(:'code', 'シー');
select pg_temp.login(:'B'); select public.set_chat_viewing(:'gid', true);
select pg_temp.login(:'A'); select public.send_message(:'gid', gen_random_uuid(), 'やあ @ビー');
reset role; select pg_temp.expect(pg_temp.sent() = '3', 'B is looking at the chat: only C is notified');
set role authenticated; select pg_temp.login(:'B'); select public.set_chat_viewing(:'gid', false);
select pg_temp.login(:'A'); select public.send_message(:'gid', gen_random_uuid(), '2');
reset role; select pg_temp.expect(pg_temp.sent() = '2,3', 'B left: notified again');
set role authenticated; select pg_temp.login(:'B'); select public.set_chat_viewing(:'gid', true);
reset role; update public.chat_viewing set until = now() - interval '1 second';
set role authenticated; select pg_temp.login(:'A'); select public.send_message(:'gid', gen_random_uuid(), '3');
reset role; select pg_temp.expect(pg_temp.sent() = '2,3', 'the site went silent: notified again');
set role authenticated; select pg_temp.login(:'B');
select set_config('my.other', :'other', false);
do $$ begin perform public.set_chat_viewing((select current_setting('my.other', true))::uuid, true); raise exception 'FAIL: not a member'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS only members'; end $$;
do $$ begin perform 1 from public.chat_viewing; raise exception 'FAIL: readable'; exception when insufficient_privilege then raise notice 'PASS nobody can read who is looking'; end $$;
