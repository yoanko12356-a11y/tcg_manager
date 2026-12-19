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
\set deck '{"schemaVersion":1,"id":"d1","name":"x","cards":[{"id":"c1","cardKey":"k1"},{"id":"c2","cardKey":"k1"}],"cardSnapshots":{"k1":{"name":"ボルシャック(DM01 1/1)","image_url":"https://img/x.jpg"}},"layout":{"order":["c1","c2"],"positions":{}},"sort":"cost-asc","candidates":[{"cardKey":"k9"}]}'

-- A and B in group G; C in no group with A; D outside everything
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.create_group('デッキ班', 'Aさん') as gid \gset
select invite_code as code from public.groups where id = :'gid' \gset
select public.create_group('別', 'Aさん') as gid2 \gset
select set_config('request.jwt.claim.sub', :'B', false); select public.join_group(:'code', 'Bくん');

-- A shares privately
select set_config('request.jwt.claim.sub', :'A', false);
select (public.share_deck('d1', '赤単', :'deck', 'private', '{}', true, 'Aさん'))->>'code' as dcode \gset
select (public.get_shared_deck(:'dcode'))->>'id' as sid \gset
select pg_temp.expect((public.get_shared_deck(:'dcode'))->>'role' = 'owner', 'owner opens own deck');
select pg_temp.expect((public.get_shared_deck(:'dcode'))->'data'->'candidates' is null, 'candidates are not shared');
select pg_temp.expect(((public.get_shared_deck(:'dcode'))->>'card_count')::int = 2 and (public.get_shared_deck(:'dcode'))->>'cover_image' = 'https://img/x.jpg', 'count and cover worked out');
select pg_temp.expect_fail('select * from public.shared_decks', 'direct table read');
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect_fail(format('select public.get_shared_deck(%L)', :'dcode'), 'private deck hidden from group member');
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect_fail(format('select public.get_shared_deck(%L)', :'dcode'), 'private deck hidden from anon');
reset role; set role authenticated;

-- groups
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect_fail(format('select public.share_deck(%L, %L, %L, %L, %L, true, %L)', 'd1', '赤単', :'deck', 'groups', '{}', 'A'), 'groups with no group');
select pg_temp.expect_fail(format('select public.share_deck(%L, %L, %L, %L, array[%L]::uuid[], true, %L)', 'd1', '赤単', :'deck', 'groups', gen_random_uuid(), 'A'), 'group I am not in');
select public.share_deck('d1', '赤単', :'deck', 'groups', array[:'gid']::uuid[], true, 'Aさん');
select pg_temp.expect(((public.share_deck('d1', '赤単', :'deck', 'groups', array[:'gid']::uuid[], true, 'Aさん'))->>'code') = :'dcode', 'resharing keeps the code');
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect((public.get_shared_deck(:'dcode'))->>'role' = 'viewer', 'group member can view');
select pg_temp.expect((public.get_shared_deck(:'dcode'))->>'deck_id' is null and (public.get_shared_deck(:'dcode'))->'group_ids' = '[]', 'viewer does not see owner details');
select pg_temp.expect((select count(*) from public.group_decks(:'gid')) = 1, 'listed in the group');
select set_config('request.jwt.claim.sub', :'C', false);
select pg_temp.expect_fail(format('select public.get_shared_deck(%L)', :'dcode'), 'non-member cannot view group deck');
select pg_temp.expect_fail(format('select public.group_decks(%L)', :'gid'), 'non-member cannot list group decks');

-- co-editing with versions
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect_fail(format('select public.save_shared_deck(%L, %L, %L, 1)', :'sid', 'x', :'deck'), 'viewer cannot save');
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect_fail(format('select public.set_deck_editors(%L, array[%L]::uuid[])', :'sid', :'C'), 'editor must share a group');
select public.set_deck_editors(:'sid', array[:'B']::uuid[]);
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect_fail(format('select public.set_deck_editors(%L, %L)', :'sid', '{}'), 'editor cannot change editors');
select pg_temp.expect(((public.save_shared_deck(:'sid', '赤単改', :'deck', 1))->>'version')::int = 2, 'editor saves version 2');
select set_config('request.jwt.claim.sub', :'A', false);
select pg_temp.expect_fail(format('select public.save_shared_deck(%L, %L, %L, 1)', :'sid', 'x', :'deck'), 'stale save is refused');
select pg_temp.expect(((public.save_shared_deck(:'sid', '赤単改2', :'deck', 2))->>'version')::int = 3, 'owner saves on the latest version');
select pg_temp.expect((select count(*) from public.my_shared_decks()) = 1, 'owner lists own shares');
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect((select count(*) from public.my_shared_decks()) = 1, 'editor lists decks they co-edit');
select pg_temp.expect_fail(format('select public.save_shared_deck(%L, %L, %L, 3)', :'sid', 'x', '{"cards":"bad"}'), 'bad deck data');

-- link / public
select set_config('request.jwt.claim.sub', :'A', false);
select public.share_deck('d1', '赤単', :'deck', 'link', '{}', true, 'Aさん');
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect((public.get_shared_deck(lower(:'dcode')))->>'role' = 'viewer', 'anyone with the link can view (any case)');
select pg_temp.expect((select count(*) from public.list_public_decks()) = 0, 'link deck not listed');
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select public.share_deck('d1', '赤単', :'deck', 'public', '{}', false, 'Aさん');
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect((select count(*) from public.list_public_decks()) = 1, 'public deck listed');
select pg_temp.expect((select count(*) from public.list_public_decks('赤')) = 1 and (select count(*) from public.list_public_decks('青')) = 0, 'search by name');
select pg_temp.expect_fail(format('select public.suggest_cards(%L, %L, %L, %L, %L)', :'dcode', '[]', '[{"key":"k2"}]', 'x', 'x'), 'anon cannot suggest');

-- suggestions
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'D', false);
select pg_temp.expect_fail(format('select public.suggest_cards(%L, %L, %L, %L, %L)', :'dcode', '[]', '[{"key":"k2"}]', 'x', 'D'), 'suggestions off');
select set_config('request.jwt.claim.sub', :'A', false);
select public.share_deck('d1', '赤単', :'deck', 'public', '{}', true, 'Aさん');
select set_config('request.jwt.claim.sub', :'D', false);
select public.suggest_cards(:'dcode', '[{"key":"k1","count":2,"name":"ボルシャック","image":"javascript:x","evil":1}]', '[{"key":"k2","count":2,"name":"新カード","image":"https://img/y.jpg"}]', '速度が上がる', 'Dさん') as s1 \gset
select pg_temp.expect((select (x->'outs'->0) = '{"key":"k1","count":2,"name":"ボルシャック"}'::jsonb from public.deck_suggestions_for(:'dcode') x), 'suggestion cards cleaned');
select pg_temp.expect_fail(format('select public.suggest_cards(%L, %L, %L, %L, %L)', :'dcode', '[]', '[]', 'x', 'D'), 'empty suggestion');
select pg_temp.expect_fail(format('select public.suggest_cards(%L, %L, %L, %L, %L)', :'dcode', '[]', '[{"key":"k2","count":0}]', 'x', 'D'), 'zero count');
select pg_temp.expect_fail(format('select public.decide_suggestion(%s, true)', :'s1'), 'author cannot adopt own suggestion');
select set_config('request.jwt.claim.sub', :'C', false);
select public.suggest_cards(:'dcode', '[]', '[{"key":"k3"}]', '', 'Cさん');
select pg_temp.expect((select count(*) from public.deck_suggestions_for(:'dcode')) = 1, 'others see only their own suggestions');
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect((select count(*) from public.deck_suggestions_for(:'dcode')) = 2, 'co-editor sees all suggestions');
select public.decide_suggestion(:'s1', true);
select pg_temp.expect((select x->>'status' from public.deck_suggestions_for(:'dcode') x where (x->>'id')::bigint = :'s1') = 'accepted', 'co-editor adopts');
select set_config('request.jwt.claim.sub', :'D', false);
select pg_temp.expect_fail(format('select public.withdraw_suggestion(%s)', :'s1'), 'decided suggestion cannot be withdrawn');

-- changing a past decision (008_suggest_redecide.sql; skipped when it is not loaded)
reset role; select to_regprocedure('public.redecide_suggestion(bigint,boolean)') is not null as has_redecide \gset
set role authenticated;
\if :has_redecide
select pg_temp.expect_fail(format('select public.redecide_suggestion(%s, false)', :'s1'), 'author cannot change the decision');
select set_config('request.jwt.claim.sub', :'C', false);
select s.id as s3 from public.deck_suggestions_for(:'dcode') x, lateral (select (x->>'id')::bigint as id) s limit 1 \gset
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect_fail(format('select public.redecide_suggestion(%s, true)', :'s3'), 'open suggestion is not re-decided');
select pg_temp.expect_fail(format('select public.redecide_suggestion(%s, true)', :'s1'), 'already accepted cannot be accepted again');
select public.redecide_suggestion(:'s1', false);
select pg_temp.expect((select x->>'status' from public.deck_suggestions_for(:'dcode') x where (x->>'id')::bigint = :'s1') = 'declined', 'accepted changed to declined');
select public.redecide_suggestion(:'s1', true);
select pg_temp.expect((select x->>'status' from public.deck_suggestions_for(:'dcode') x where (x->>'id')::bigint = :'s1') = 'accepted', 'declined changed back to accepted');
reset role; set role anon;
select pg_temp.expect_fail(format('select public.redecide_suggestion(%s, false)', :'s1'), 'anon cannot change the decision');
reset role; set role authenticated;
\endif

-- unshare
select set_config('request.jwt.claim.sub', :'B', false);
select pg_temp.expect_fail(format('select public.unshare_deck(%L)', :'sid'), 'editor cannot unshare');
select set_config('request.jwt.claim.sub', :'A', false);
select public.unshare_deck(:'sid');
select pg_temp.expect_fail(format('select public.get_shared_deck(%L)', :'dcode'), 'gone after unshare');
reset role;
select pg_temp.expect((select count(*) from public.deck_suggestions) = 0, 'suggestions removed with the deck');
select 'deck share tests done';
