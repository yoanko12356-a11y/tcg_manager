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
