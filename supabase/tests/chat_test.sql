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
grant execute on function pg_temp.expect_fail(text,text), pg_temp.expect(boolean,text) to authenticated, anon;

-- A creates a group, B and C join, D stays outside
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('チャット班', 'Aさん') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select set_config('request.jwt.claim.sub', :'B', false); select public.join_group(:'code', 'Bくん');
select set_config('request.jwt.claim.sub', :'C', false); select public.join_group(:'code', 'Cさん');

-- B sends text and a card; resending the same client id stores one message
select set_config('request.jwt.claim.sub', :'B', false);
select (public.send_message(:'gid', 'aaaaaaaa-0000-0000-0000-000000000001', 'こんにちは')).id as m1 \gset
select (public.send_message(:'gid', 'aaaaaaaa-0000-0000-0000-000000000001', 'こんにちは')).id as m1again \gset
select pg_temp.expect(:'m1' = :'m1again', 'resend returns the same message');
select (public.send_message(:'gid', 'aaaaaaaa-0000-0000-0000-000000000002', '', '[{"key":"k1","name":"ボルシャック","code":"DM01 1/1","image":"https://example.com/a.jpg","evil":"x"},{"key":"k2","image":"javascript:alert(1)"},{"name":"no key"}]')).id as m2 \gset
select pg_temp.expect((select count(*) from public.group_messages) = 2, 'two messages stored');
select pg_temp.expect((select cards from public.group_messages where id = :'m2') = '[{"key":"k1","name":"ボルシャック","code":"DM01 1/1","image":"https://example.com/a.jpg"},{"key":"k2"}]'::jsonb, 'cards cleaned (extra fields, bad image, no key dropped)');
select pg_temp.expect_fail(format('select public.send_message(%L, %L, %L)', :'gid', 'aaaaaaaa-0000-0000-0000-000000000003', '   '), 'empty message');
select pg_temp.expect_fail(format('select public.send_message(%L, %L, %L)', :'gid', 'aaaaaaaa-0000-0000-0000-000000000004', repeat('あ', 2001)), 'too long');
select pg_temp.expect_fail(format('insert into public.group_messages (group_id, sender_id, client_id, body) values (%L, %L, gen_random_uuid(), %L)', :'gid', :'A', 'なりすまし'), 'direct insert');
select pg_temp.expect((select last_read_id from public.group_reads where user_id = :'B') = :'m2'::bigint, 'own message counts as read');

-- D (outsider) sees and sends nothing
select set_config('request.jwt.claim.sub', :'D', false);
select pg_temp.expect((select count(*) from public.group_messages) = 0, 'outsider sees no messages');
select pg_temp.expect((select count(*) from public.group_reads) = 0, 'outsider sees no reads');
select pg_temp.expect_fail(format('select public.send_message(%L, gen_random_uuid(), %L)', :'gid', 'やあ'), 'outsider send');
select pg_temp.expect_fail(format('select public.mark_read(%L, 1)', :'gid'), 'outsider mark read');

-- unread counts and reads
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect((select unread from public.my_unread_counts() where group_id = :'gid') = 2, 'A has 2 unread');
select public.mark_read(:'gid', :'m1');
select pg_temp.expect((select unread from public.my_unread_counts() where group_id = :'gid') = 1, 'A has 1 unread after reading m1');
select public.mark_read(:'gid', 0);
select pg_temp.expect((select last_read_id from public.group_reads where user_id = :'A') = :'m1'::bigint, 'read position never moves back');
select pg_temp.expect((select count(*) from public.group_reads r where r.user_id <> :'B' and r.last_read_id >= :'m1') = 1, 'read count of m1 is 1');
select pg_temp.expect_fail(format('update public.group_reads set last_read_id = 999 where user_id = %L', :'C'), 'direct read update');

-- C cannot remove B's message; B unsends own; A (owner) removes; C with permission removes
select set_config('request.jwt.claim.sub', :'C', false);
select (public.send_message(:'gid', 'cccccccc-0000-0000-0000-000000000001', 'Cの発言')).id as m3 \gset
select pg_temp.expect_fail(format('select public.delete_message(%s)', :'m1'), 'member removes others message');
select set_config('request.jwt.claim.sub', :'B', false);
select public.delete_message(:'m1');
select pg_temp.expect((select body = '' and cards = '[]'::jsonb and deleted_by = :'B'::uuid from public.group_messages where id = :'m1'), 'unsend erases text');
select set_config('request.jwt.claim.sub', :'A', false);
select public.delete_message(:'m3');
select pg_temp.expect((select deleted_by = :'A'::uuid from public.group_messages where id = :'m3'), 'owner removes message');
select pg_temp.expect_fail(format('select public.set_member_permissions(%L, %L, %L)', :'gid', :'C', '{delete_everything}'), 'unknown permission');
select public.set_member_permissions(:'gid', :'C', '{delete_messages}');
select set_config('request.jwt.claim.sub', :'C', false);
select public.delete_message(:'m2');
select pg_temp.expect((select deleted_by = :'C'::uuid from public.group_messages where id = :'m2'), 'permitted member removes message');
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect(coalesce((select unread from public.my_unread_counts() where group_id = :'gid'), 0) = 0, 'removed messages are not unread');

-- B leaves: cannot read or send; old messages stay for others
select set_config('request.jwt.claim.sub', :'B', false);
select public.leave_group(:'gid');
select pg_temp.expect((select count(*) from public.group_messages) = 0, 'left member sees no messages');
select pg_temp.expect_fail(format('select public.send_message(%L, gen_random_uuid(), %L)', :'gid', 'まだいる？'), 'left member send');
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect((select count(*) from public.group_messages where sender_id = :'B') = 2, 'left member messages remain');

-- deleting the group deletes its chat
select set_config('request.jwt.claim.sub', :'A', false);
select public.delete_group(:'gid');
reset role;
select pg_temp.expect((select count(*) from public.group_messages) = 0 and (select count(*) from public.group_reads) = 0, 'group delete removes chat');

-- anon gets nothing
set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect_fail('select * from public.group_messages', 'anon read messages');
select pg_temp.expect_fail('select public.my_unread_counts()', 'anon unread');
\echo ALL_DONE
