const { test } = require('node:test'); const assert = require('node:assert/strict'); const V = require('../versions'), C = require('../deck-core');
const all = require('../all_cards.json');
const pick = name => V.code(V.unique(all.filter(c => C.title(c) === name), all)[0]);
test('grouping shows the oldest ordinary printing, not promos, early decks or secrets', () => {
  assert.equal(pick('ボルシャック・ドラゴン'), 'DM1 8/110'); assert.equal(pick('デーモン・ハンド'), 'DM1 27/110');
  assert.equal(pick('アクア・サーファー'), 'DM5 24/55'); assert.equal(pick('フェアリー・ライフ'), 'DM6 110/110');
  assert.equal(pick('王闘竜皇 ボルシャック・ドラゴン'), 'DM25RP1 DM1/DM1'); assert.equal(pick('ボルシャック・ドギラゴン'), 'DMR19 L2/L2');
  assert.equal(pick('禁断 ～封印されしX～'), 'DMR19 FL1/FL1'); assert.equal(pick('時空の支配者ディアボロス Z'), 'DM39 S5a/s5');
  assert.equal(pick('霞み妖精ジャスミン').includes('m/'), false);
});
test('one card per name, and a secret only when nothing else is left', () => {
  const u = V.unique(all, all); assert.equal(u.length, new Set(all.map(C.title).filter(Boolean)).size);
  const names = new Map(); for (const c of all) if (V.isPlain(c)) names.set(C.title(c), true);
  assert.equal(u.filter(c => /㊙|秘/.test(V.code(c)) && names.has(C.title(c))).length, 0);
  const only = all.filter(c => V.code(c) === 'DM25RP1 DM1㊙/DM1'); assert.equal(V.unique(only, all).length, 1, 'a search for that number still finds it');
});
test('switching the version keeps copies, place, hero and note; joins copies already there', () => {
  const [a, b] = V.of(all.find(c => C.title(c) === 'ボルシャック・ドラゴン'), all), other = all.find(c => C.title(c) === 'デーモン・ハンド');
  const d = C.create(); C.setQuantity(d, b, 2); C.add(d, other); C.add(d, a); C.toggleHero(d, C.cardKey(b)); C.setHeroNote(d, C.cardKey(b), '主役');
  const order = d.layout.order.slice(); C.switchVersion(d, C.cardKey(b), a, null);
  assert.equal(C.count(d, C.cardKey(a)), 3); assert.equal(C.count(d, C.cardKey(b)), 0); assert.deepEqual(d.layout.order, order);
  assert.deepEqual(C.heroes(d), [C.cardKey(a)]); assert.equal(C.heroNote(d, C.cardKey(a)), '主役'); C.validate(d);
  assert.throws(() => C.switchVersion(d, C.cardKey(a), other, null));
});
