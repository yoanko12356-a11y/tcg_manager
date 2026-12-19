const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../deck-core.js');

const A = { id: 1, name: 'ボルシャック(DM1 1/1)' }, B = { id: 2, name: 'アクア(DM1 2/2)' }, X = { id: 3, name: 'ゼロ(DM1 3/3)' };
function deckWith(list) { const d = C.create('元'); list.forEach(([card, n]) => { for (let i = 0; i < n; i++) C.add(d, card); }); return d; }
const n = (d, card) => C.count(d, C.cardKey(card));

test('merge adds up both sides card changes', () => {
  const base = deckWith([[A, 2], [B, 4]]);
  const mine = C.clone(base); C.add(mine, A); C.add(mine, X);           // +1 A, +1 X
  const theirs = C.clone(base); C.setQuantity(theirs, B, 2); C.add(theirs, A); // -2 B, +1 A
  const out = C.merge(base, mine, theirs);
  assert.equal(n(out, A), 4); assert.equal(n(out, B), 2); assert.equal(n(out, X), 1);
  assert.doesNotThrow(() => C.validate(out));
});

test('merge never goes below zero and drops snapshots of removed cards', () => {
  const base = deckWith([[A, 1]]);
  const mine = C.clone(base); C.setQuantity(mine, A, 0);
  const theirs = C.clone(base); C.setQuantity(theirs, A, 0);
  const out = C.merge(base, mine, theirs);
  assert.equal(n(out, A), 0); assert.equal(out.cardSnapshots[C.cardKey(A)], undefined);
  C.validate(out);
});

test('merge keeps my rename only if I renamed, and keeps heroes valid', () => {
  const base = deckWith([[A, 1], [B, 1]]);
  const mine = C.clone(base); mine.name = '新しい名前'; C.toggleHero(mine, C.cardKey(B));
  const theirs = C.clone(base); theirs.name = '元'; C.setQuantity(theirs, B, 0);
  const out = C.merge(base, mine, theirs);
  assert.equal(out.name, '新しい名前');
  assert.deepEqual(out.heroCardKeys, []); assert.equal(out.coverCardKey, null); // B is gone, so it cannot be a hero
  C.validate(out);
  const theirs2 = C.clone(base); theirs2.name = '相手の名前';
  assert.equal(C.merge(base, C.clone(base), theirs2).name, '相手の名前');
});

test('changes lists count differences and renames, and reads as Japanese', () => {
  const before = deckWith([[A, 2]]); const after = C.clone(before); C.add(after, B); C.add(after, B); C.setQuantity(after, A, 1); after.name = 'X';
  const ch = C.changes(before, after);
  assert.equal(ch.renamed, 'X');
  assert.deepEqual(ch.cards.map(c => [c.name, c.d]).sort(), [['アクア', 2], ['ボルシャック', -1]]);
  assert.equal(C.describeChange({ cards: [{ name: 'アクア', d: 2 }, { name: 'ボルシャック', d: -1 }] }), 'アクアを2枚追加、ボルシャックを1枚削除');
});
