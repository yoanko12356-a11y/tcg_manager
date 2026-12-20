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
set role authenticated; select pg_temp.login(:'A');
select public.create_group('班', 'サブ') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select pg_temp.login(:'B'); select public.join_group(:'code', 'タロ');
select pg_temp.login(:'C'); select public.join_group(:'code', 'タロウ');
select pg_temp.login(:'A');
select public.send_message(:'gid', gen_random_uuid(), 'こんにちは');
reset role; select pg_temp.expect(pg_temp.told() = '/2', 'no mention: the ordinary notification'); set role authenticated;
select public.send_message(:'gid', gen_random_uuid(), '@タロ これ使う？');
reset role; select pg_temp.expect((select payload->>'title' from public.push_outbox where user_id = :'B') = 'サブさんがあなたをメンションしました', 'wording');
select pg_temp.expect(pg_temp.told() = '2/2', 'only タロ is mentioned'); set role authenticated;
select public.send_message(:'gid', gen_random_uuid(), '＠タロウ 明日ね');
reset role; select pg_temp.expect(pg_temp.told() = '3/2', 'タロウ does not mention タロ; full-width ＠ works'); set role authenticated;
select public.send_message(:'gid', gen_random_uuid(), '@タロウ と @タロ どうする');
reset role; select pg_temp.expect(pg_temp.told() = '2,3/2', 'both'); set role authenticated;
select public.send_message(:'gid', gen_random_uuid(), '@全員 集合');
reset role; select pg_temp.expect(pg_temp.told() = '2,3/2', 'everyone but the sender'); set role authenticated;
select public.send_message(:'gid', gen_random_uuid(), 'mail@タロ や x/@タロ');
reset role; select pg_temp.expect(pg_temp.told() = '/2', 'inside an address it is not a mention');
select pg_temp.expect(not has_function_privilege('authenticated', 'public.tcg_mentions(uuid,text,text)', 'execute'), 'not callable from the site');
