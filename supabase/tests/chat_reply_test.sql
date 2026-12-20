\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS %', label; else raise exception 'FAIL: %', label; end if; end $$;
grant execute on function pg_temp.expect(boolean,text) to authenticated, anon;

set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('引用班', 'Aさん') as gid \gset
select public.create_group('別の班', 'Aさん') as other \gset
select invite_code as code from public.groups where id = :'gid' \gset
select set_config('request.jwt.claim.sub', :'B', false); select public.join_group(:'code', 'Bくん');

-- callers that leave `reply` out still work (positional and named, like the app's older code)
select (public.send_message(:'gid', gen_random_uuid(), '元の発言')).id as m1 \gset
select (public.send_message(gid => :'gid', cid => gen_random_uuid(), msg => 'もう一つ', attached => '[]')).id as m2 \gset
select pg_temp.expect((select reply_to is null from public.group_messages where id = :m1), 'no reply by default');

-- a quote of a message in the same group is kept
select set_config('request.jwt.claim.sub', :'A', false);
select (public.send_message(gid => :'gid', cid => gen_random_uuid(), msg => 'それな', reply => :m1)).id as r1 \gset
select pg_temp.expect((select reply_to = :m1 from public.group_messages where id = :r1), 'reply kept');

-- a quote of a message from another group, or one that does not exist, is dropped
select (public.send_message(:'other', gen_random_uuid(), '別の班の発言')).id as o1 \gset
select (public.send_message(gid => :'gid', cid => gen_random_uuid(), msg => 'x', reply => :o1)).id as r2 \gset
select pg_temp.expect((select reply_to is null from public.group_messages where id = :r2), 'other group dropped');
select (public.send_message(gid => :'gid', cid => gen_random_uuid(), msg => 'y', reply => 999999)).id as r3 \gset
select pg_temp.expect((select reply_to is null from public.group_messages where id = :r3), 'missing message dropped');

-- unsending the original keeps the link
select set_config('request.jwt.claim.sub', :'B', false); select public.delete_message(:m1);
select pg_temp.expect((select reply_to = :m1 from public.group_messages where id = :r1), 'link kept after unsend');
