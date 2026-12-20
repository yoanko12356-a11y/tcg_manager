const { test } = require('node:test'); const assert = require('node:assert/strict');
const S = require('../scanner.js');
const cards = [
  { name: 'ボルシャック・ドラゴン(DM24RP1 12/77)' }, { name: 'ほかのカード(DM24RP1 2/77)' },
  { name: '秘カード(DM26RP3 ㊙2/㊙24)' }, { name: '普通(DM26RP3 2/24)' },
  { name: 'スーパー(DMEX01 S1/S11)' }, { name: '番号なし(DMSI /)' }, { name: '名前だけ' }
];
const idx = S.buildIndex(cards);
const names = r => r.cards.map(c => c.name);
test('scanner: reads set code and number with hyphen and spaces', () => {
  assert.deepEqual(names(S.match(idx, 'ILLUS. TARO\nDM24-RP1 12/77 C')), ['ボルシャック・ドラゴン(DM24RP1 12/77)']);
});
test('scanner: does not mistake 12/77 for 2/77', () => {
  assert.deepEqual(names(S.match(idx, 'DM24RP1 2/77')), ['ほかのカード(DM24RP1 2/77)']);
  assert.deepEqual(names(S.match(idx, 'DM24RP112/77')), ['ボルシャック・ドラゴン(DM24RP1 12/77)']);
});
test('scanner: tolerates O/0, I/1, S/5 confusions', () => {
  assert.deepEqual(names(S.match(idx, 'DM24RPI I2/77')), ['ボルシャック・ドラゴン(DM24RP1 12/77)']);
  assert.deepEqual(names(S.match(idx, 'DMEXO1 51/511')), ['スーパー(DMEX01 S1/S11)']);
});
test('scanner: symbols it cannot read make the reading ambiguous instead of guessing', () => {
  assert.deepEqual(names(S.match(idx, 'DM26RP3 2/24')).sort(), ['普通(DM26RP3 2/24)', '秘カード(DM26RP3 ㊙2/㊙24)'].sort());
});
test('scanner: number alone or noise matches nothing', () => {
  assert.equal(S.match(idx, '12/77').cards.length, 0);
  assert.equal(S.match(idx, '').cards.length, 0);
  assert.equal(S.match(idx, 'DMSI /').cards.length, 0);
});
test('scanner: real card list builds and finds a known card', () => {
  const all = require('../all_cards.json'), big = S.buildIndex(all);
  const sample = all.filter(c => /\(DM\w+ \d+\/\d+\)$/.test(c.name)).slice(0, 200);
  let ok = 0;
  for (const c of sample) { const r = S.match(big, S.codeOf(c.name).replace(/^(DM)(\d+)(RP|EX|BD|SD)/, '$1$2-$3')); if (r.cards.length === 1 && r.cards[0].name === c.name) ok++; }
  assert.ok(ok >= 190, `matched ${ok}/200`);
});
test('scanner: newer cards print the set without DM and the rarity in between (26RP2 U 35/77)', () => {
  const i2 = S.buildIndex([{ name: '極智秘伝ローゼス・チューン(DM26RP2 35/77)' }, { name: 'スコール＝シャコル(DM25RP2 35/77)' }, { name: '別(DM26RP2 5/77)' }]);
  const want = ['極智秘伝ローゼス・チューン(DM26RP2 35/77)'];
  // readings taken from a real phone photo of the card
  for (const text of ['26RP2 U 35/77', '-- - 26RP235/77\n', 'N\nT 26RP2D35/77 041\n', 'AT\n\n26RP235/77\n', '26RP2 UC 35/77 W'])
    assert.deepEqual(names(S.match(i2, text)), want, text);
  assert.deepEqual(names(S.match(i2, '25RP2 U 35/77')), ['スコール＝シャコル(DM25RP2 35/77)']);
  assert.equal(S.match(i2, '26RP2 123 35/77').cards.length, 0); // digits between are not a rarity
  assert.equal(S.match(i2, '35/77').cards.length, 0);
});
test('scanner: D read as 0 and the boxed rarity read as a digit (23BD5 Ⓒ 57/60)', () => {
  const i3 = S.buildIndex([{ name: 'フェアリー・Re:ライフ(DM23BD5 57/60)' }, { name: 'フェアリー・Re:ライフ(DM23BD4 57/60)' }, { name: '別(DM23BD5 7/60)' }]);
  const want = ['フェアリー・Re:ライフ(DM23BD5 57/60)'];
  // readings of a real phone screenshot of the card
  for (const text of ['S18 > 238D5 [@ 57/60', '23805 [3 57/60 SU', '$15 > 23805 [3 57/60', '238D5 3 57/60 T', '15 2 23805 57/60'])
    assert.deepEqual(names(S.match(i3, text)), want, text);
  assert.deepEqual(names(S.match(i3, '23BD4 C 57/60')), ['フェアリー・Re:ライフ(DM23BD4 57/60)']);
  assert.equal(S.match(i3, '57/60').cards.length, 0);
  assert.equal(S.match(i3, '23805 123 57/60').cards.length, 0);
});
test('scanner: advice when nothing is read (values measured from test photos)', () => {
  const base = { mean: 140, glare: 0, std: 45, sharp: 60, inkH: 0.3, charH: 0, edge: false, numberOnly: false };
  const key = m => S.advise({ ...base, ...m }).key;
  assert.equal(key({ mean: 29, std: 10, sharp: 17 }), 'dark');
  assert.equal(key({ glare: 0.53 }), 'glare');
  assert.equal(key({ sharp: 14, inkH: 0 }), 'blur');
  assert.equal(key({ std: 15, sharp: 3, inkH: 0.18 }), 'small');
  assert.equal(key({ charH: 0.39, numberOnly: true }), 'big');
  assert.equal(key({ charH: 0.19, edge: true }), 'cut');
  assert.equal(key({ std: 8.6, sharp: 9 }), 'none');
  assert.equal(key({ numberOnly: true }), 'setPart');
  assert.equal(key({ charH: 0.2 }), 'tilt');
  assert.equal(S.advise(null), null);
});
test('scanner: the number part is noticed even with letters stuck to it', () => {
  const i4 = S.buildIndex([{ name: 'フェアリー・Re:ライフ(DM23BD5 57/60)' }]);
  assert.ok(S.numberSeen(i4, 'B57/60 EE TL'));
  assert.ok(S.numberSeen(i4, '3805357/60'));
  assert.ok(!S.numberSeen(i4, 'RE EX'));
  assert.ok(!S.numberSeen(i4, '12/77'));
});
