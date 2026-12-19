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

-- A creates a group
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('テストグループ', 'Aさん', 'https://example.com/a.png') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select pg_temp.expect((select count(*) from public.group_members where group_id = :'gid') = 1, 'owner sees own group');

-- B (not a member) cannot see it, can preview by code, then joins with lowercase/dashed code
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect((select count(*) from public.groups) = 0, 'non-member sees no groups');
select pg_temp.expect((select count(*) from public.group_members) = 0, 'non-member sees no members');
select pg_temp.expect((select group_name from public.preview_invite(lower(substr(:'code',1,4)) || '-' || substr(:'code',5))) = 'テストグループ', 'preview by code');
select pg_temp.expect(public.join_group(:'code', 'Bくん') = :'gid'::uuid, 'join by code');
select pg_temp.expect((select count(*) from public.group_members where group_id = :'gid') = 2, 'member sees member list');
select pg_temp.expect_fail('select public.join_group(''ZZZZZZZZ'', ''x'')', 'join with wrong code');

-- B edits own name; cannot edit A's row, role or permissions; cannot rename / renew / remove / delete
update public.group_members set display_name = 'Bです' where group_id = :'gid' and user_id = :'B';
select pg_temp.expect((select display_name from public.group_members where user_id = :'B') = 'Bです', 'edit own display name');
update public.group_members set display_name = '乗っ取り' where group_id = :'gid' and user_id = :'A';
select pg_temp.expect((select display_name from public.group_members where user_id = :'A') = 'Aさん', 'cannot edit others name (0 rows)');
select pg_temp.expect_fail(format('update public.group_members set role = %L where user_id = %L', 'owner', :'B'), 'change own role');
select pg_temp.expect_fail(format('update public.group_members set permissions = %L where user_id = %L', '{remove}', :'B'), 'grant self permission');
select pg_temp.expect_fail(format('select public.rename_group(%L, %L)', :'gid', 'x'), 'member rename');
select pg_temp.expect_fail(format('select public.renew_invite(%L)', :'gid'), 'member renew invite');
select pg_temp.expect_fail(format('select public.remove_member(%L, %L)', :'gid', :'A'), 'member remove owner');
select pg_temp.expect_fail(format('select public.delete_group(%L)', :'gid'), 'member delete group');
select pg_temp.expect_fail(format('select public.set_member_permissions(%L, %L, %L)', :'gid', :'B', '{remove}'), 'member grants permission');
select pg_temp.expect_fail('insert into public.groups (name, owner_id, invite_code) values (''x'', auth.uid(), ''ABCDEFGH'')', 'direct insert group');

-- C joins; A grants B rename+remove
select set_config('request.jwt.claim.sub', :'C', false);
select public.join_group(:'code', 'Cちゃん');
select set_config('request.jwt.claim.sub', :'A', false);
select public.set_member_permissions(:'gid', :'B', '{rename,remove}');
select pg_temp.expect_fail(format('select public.set_member_permissions(%L, %L, %L)', :'gid', :'B', '{admin}'), 'unknown permission');
select set_config('request.jwt.claim.sub', :'B', false);
select public.rename_group(:'gid', '新しい名前');
select pg_temp.expect((select name from public.groups where id = :'gid') = '新しい名前', 'B renames with permission');
select pg_temp.expect_fail(format('select public.renew_invite(%L)', :'gid'), 'B renew without invite permission');
select pg_temp.expect_fail(format('select public.remove_member(%L, %L)', :'gid', :'A'), 'B cannot remove owner');
select public.remove_member(:'gid', :'C');

-- C was removed: sees nothing, row kept with left_at for message history
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect((select count(*) from public.groups) = 0, 'removed member sees no group');
update public.group_members set display_name = 'x' where user_id = :'C';
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect((select display_name from public.group_members where user_id = :'C') = 'Cちゃん', 'removed member cannot rename self');
select pg_temp.expect((select left_at is not null from public.group_members where user_id = :'C'), 'removed row kept with left_at');

-- A renews invite: old code no longer works; C rejoins with the new one
select public.renew_invite(:'gid') as newcode \gset
select set_config('request.jwt.claim.sub', :'D', false);
select pg_temp.expect((select count(*) from public.preview_invite(:'code')) = 0, 'old code invalid');
select set_config('request.jwt.claim.sub', :'C', false);
select public.join_group(:'newcode', 'Cちゃん2');
select pg_temp.expect((select left_at is null from public.group_members where user_id = :'C'), 'rejoin clears left_at');

-- owner cannot leave; B leaves; owner deletes group
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect_fail(format('select public.leave_group(%L)', :'gid'), 'owner leave');
select set_config('request.jwt.claim.sub', :'B', false);
select public.leave_group(:'gid');
select pg_temp.expect((select count(*) from public.groups) = 0, 'left member sees no group');
select set_config('request.jwt.claim.sub', :'A', false);
select public.delete_group(:'gid');
select pg_temp.expect((select count(*) from public.groups) = 0, 'deleted');

-- anon gets nothing
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect_fail('select * from public.groups', 'anon read groups');
select pg_temp.expect_fail('select public.preview_invite(''ABCDEFGH'')', 'anon preview');
\echo ALL_DONE
