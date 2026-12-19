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
select pg_temp.expect((select public and file_size_limit = 262144 from storage.buckets where id = 'icons'), 'public icons bucket with size limit');

-- A owns a group; B has rename permission; C is a plain member; D is outside
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('アイコン班', 'Aさん', 'https://lh3.googleusercontent.com/a') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select public.create_group('別の班', 'Aさん') as gid2 \gset
select invite_code as code2 from public.groups where id = :'gid2' \gset
select set_config('request.jwt.claim.sub', :'B', false); select public.join_group(:'code', 'Bくん');
select set_config('request.jwt.claim.sub', :'C', false); select public.join_group(:'code', 'Cさん'); select public.join_group(:'code2', 'Cさん');
select set_config('request.jwt.claim.sub', :'A', false); select public.set_member_permissions(:'gid', :'B', array['rename']);

-- storage: own folder only; group folder needs rename permission; file names are checked
\set url 'https://x.supabase.co/storage/v1/object/public/icons/groups/'
select set_config('request.jwt.claim.sub', :'C', false);
insert into storage.objects (bucket_id, name) values ('icons', 'users/' || :'C' || '/abcdefgh12.jpg');
select pg_temp.expect((select count(*) from storage.objects) = 1, 'upload to own folder');
select pg_temp.expect_fail(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'icons', 'users/' || :'A' || '/abcdefgh12.jpg'), 'upload to someone else''s folder');
select pg_temp.expect_fail(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'icons', 'groups/' || :'gid' || '/abcdefgh12.jpg'), 'plain member uploads group icon');
select pg_temp.expect_fail(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'icons', 'users/' || :'C' || '/x.svg'), 'bad file name');
select pg_temp.expect_fail(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'icons', 'users/' || :'C' || '/a/b/abcdefgh12.jpg'), 'nested path');
select pg_temp.expect_fail(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'other', 'users/' || :'C' || '/abcdefgh12.jpg'), 'other bucket');
select set_config('request.jwt.claim.sub', :'B', false);
insert into storage.objects (bucket_id, name) values ('icons', 'groups/' || :'gid' || '/abcdefgh34.jpg');
select pg_temp.expect((select count(*) from storage.objects where name like 'groups/%') = 1, 'member with rename uploads group icon');
delete from storage.objects where name = 'users/' || :'C' || '/abcdefgh12.jpg';
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect((select count(*) from storage.objects) = 1, 'C sees only own files');
delete from storage.objects where name like 'groups/%';
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect((select count(*) from storage.objects where name like 'groups/%') = 1, 'others cannot delete the group icon');

-- set_group_icon
select public.set_group_icon(:'gid', :'url' || :'gid' || '/abcdefgh34.jpg');
select pg_temp.expect((select icon_url from public.groups where id = :'gid') like '%/abcdefgh34.jpg', 'rename member sets icon');
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect((select icon_url from public.groups where id = :'gid') like '%/abcdefgh34.jpg', 'members see the icon');
select pg_temp.expect_fail(format('select public.set_group_icon(%L, null)', :'gid'), 'plain member removes icon');
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect_fail(format('select public.set_group_icon(%L, %L)', :'gid', 'https://evil.example.com/a.jpg'), 'icon from elsewhere');
select pg_temp.expect_fail(format('select public.set_group_icon(%L, %L)', :'gid', :'url' || :'gid2' || '/abcdefgh34.jpg'), 'icon from another group''s folder');
select pg_temp.expect_fail('update public.groups set icon_url = null', 'direct update');
select public.set_group_icon(:'gid', null);
select pg_temp.expect((select icon_url from public.groups where id = :'gid') is null, 'owner removes icon');
select set_config('request.jwt.claim.sub', :'D', false);
select pg_temp.expect_fail(format('select public.set_group_icon(%L, null)', :'gid'), 'outsider');

-- set_my_avatar changes my picture in every group, and nobody else's
select set_config('request.jwt.claim.sub', :'C', false);
select public.set_my_avatar('https://x.supabase.co/storage/v1/object/public/icons/users/' || :'C' || '/abcdefgh56.jpg');
select pg_temp.expect((select count(*) from public.group_members where user_id = :'C' and avatar_url like '%abcdefgh56.jpg') = 2, 'my icon in both groups');
select pg_temp.expect((select avatar_url from public.group_members where user_id = :'A' and group_id = :'gid') = 'https://lh3.googleusercontent.com/a', 'others unchanged');
select pg_temp.expect_fail('select public.set_my_avatar(''javascript:alert(1)'')', 'bad url');
select public.set_my_avatar(null);
select pg_temp.expect((select count(*) from public.group_members where user_id = :'C' and avatar_url is null) = 2, 'icon removed');
reset role;
select 'icons tests done';
