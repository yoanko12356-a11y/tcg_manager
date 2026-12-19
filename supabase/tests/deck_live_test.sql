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
\set deck '{"schemaVersion":1,"id":"d1","name":"x","cards":[{"id":"c1","cardKey":"k1"}],"cardSnapshots":{"k1":{"name":"ボルシャック(DM01 1/1)"}},"layout":{"order":["c1"],"positions":{}},"sort":"cost-asc"}'

-- A, B and C in one group; A shares with B and C as co-editors
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('ライブ班', 'Aさん') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select set_config('request.jwt.claim.sub', :'B', false); select public.join_group(:'code', 'Bくん');
select set_config('request.jwt.claim.sub', :'C', false); select public.join_group(:'code', 'Cさん');
select set_config('request.jwt.claim.sub', :'A', false);
select (public.share_deck('d1', '赤単', :'deck', 'link', '{}', true, 'Aさん'))->>'code' as dcode \gset
select (public.get_shared_deck(:'dcode'))->>'id' as sid \gset
select (public.set_deck_editors(:'sid', array[:'B', :'C']::uuid[]))->>'live_key' as key1 \gset
select pg_temp.expect(:'key1' <> '', 'owner gets the live key');

-- a link viewer (and anon) never gets the key or the history
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect((public.get_shared_deck(:'dcode'))->>'live_key' is null and (public.get_shared_deck(:'dcode'))->'activity' = '[]', 'anon sees no key or history');
reset role; set role authenticated;

-- B (co-editor) gets the key and saves with a change summary
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect((public.get_shared_deck(:'dcode'))->>'live_key' = :'key1', 'co-editor gets the same key');
select public.save_shared_deck(:'sid', '赤単', :'deck', 1, '{"cards":[{"key":"k1","name":"ボルシャック","d":2},{"name":"x","d":0},{"name":"y","d":"bad"}]}', 'Bくん') as saved \gset
select pg_temp.expect((:'saved'::jsonb)->'activity'->0->>'name' = 'Bくん' and (:'saved'::jsonb)->'activity'->0->'cards' = '[{"name":"ボルシャック","d":2}]', 'history keeps who and what (bad items dropped)');
select pg_temp.expect(((:'saved'::jsonb)->'activity'->0->>'version')::int = 2 and (:'saved'::jsonb)->'activity'->0->>'by' = :'B', 'history has the version and author id');
-- the old 4-argument call still works and adds no history
select pg_temp.expect(jsonb_array_length((public.save_shared_deck(:'sid', '赤単', :'deck', 2))->'activity') = 1, 'save without a summary adds no history');
select pg_temp.expect_fail(format('select public.save_shared_deck(%L, %L, %L, 1, %L, %L)', :'sid', 'x', :'deck', '{}', 'B'), 'stale save still refused');
select pg_temp.expect_fail('select public.tcg_activity_entry(''{}'', null, ''x'', 1)', 'helper not callable');

-- history is capped at 30, newest kept
select set_config('t.sid', :'sid', false), set_config('t.code', :'dcode', false);
do $$ declare v int; begin
  for i in 1..35 loop
    v := ((public.get_shared_deck(current_setting('t.code')))->>'version')::int;
    perform public.save_shared_deck(current_setting('t.sid')::uuid, '赤単', '{"schemaVersion":1,"id":"d1","name":"x","cards":[],"cardSnapshots":{},"layout":{"order":[],"positions":{}},"sort":"cost-asc"}'::jsonb, v,
      jsonb_build_object('renamed', 'n' || i), 'B');
  end loop; end $$;
select pg_temp.expect(jsonb_array_length((public.get_shared_deck(:'dcode'))->'activity') = 30 and (public.get_shared_deck(:'dcode'))->'activity'->29->>'renamed' = 'n35', 'history capped at 30, newest last');

-- removing C changes the key; keeping the same people does not
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect((public.set_deck_editors(:'sid', array[:'B', :'C']::uuid[]))->>'live_key' = :'key1', 'same editors keep the key');
select (public.set_deck_editors(:'sid', array[:'B']::uuid[]))->>'live_key' as key2 \gset
select pg_temp.expect(:'key2' <> :'key1', 'removing a co-editor changes the key');
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect((public.get_shared_deck(:'dcode'))->>'live_key' is null, 'removed co-editor no longer gets the key');
select pg_temp.expect_fail(format('select public.save_shared_deck(%L, %L, %L, 1)', :'sid', 'x', :'deck'), 'removed co-editor cannot save');
reset role;
select 'deck live tests done';
