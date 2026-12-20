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
  for (const text of ['26RP2 U 35/77', '-- - 26RP235/77\n', 'AT\n\n26RP235/77\n', '26RP2 UC 35/77 W'])
    assert.deepEqual(names(S.match(i2, text)), want, text);
  // "D" glued to the number may be the rarity box, so 5/77 is offered too
  assert.deepEqual(names(S.match(i2, 'N\nT 26RP2D35/77 041\n')).sort(), ['別(DM26RP2 5/77)', ...want].sort());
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
const deck = [
  { name: 'アルカディアス・モモキング(DM26SD1 2F/11)', detail_url: 'https://dm.takaratomy.co.jp/card/detail/?id=dm26sd1-o002F' },
  { name: '地封龍 ギャイア(DM26SD1 2F/11)', detail_url: 'https://dm.takaratomy.co.jp/card/detail/?id=dm26sd1-y002F' },
  { name: '超竜ヴァルキリアス(DM26SD1 2F/11)', detail_url: 'https://dm.takaratomy.co.jp/card/detail/?id=dm26sd1-g002F' },
  { name: '轟く革命 レッドギラゾーン(DM26SD1 2F/10)', detail_url: 'https://dm.takaratomy.co.jp/card/detail/?id=dm26sd1-k002F' },
  { name: '別セット(DM25RP1 2F/11)', detail_url: 'https://dm.takaratomy.co.jp/card/detail/?id=dm25rp1-002F' }
];
test('scanner: the deck letter after the set tells apart decks that share a number (26SD1O 2F/11)', () => {
  const i = S.buildIndex(deck);
  assert.deepEqual(names(S.match(i, '26SD1O SR 2F/11')), ['アルカディアス・モモキング(DM26SD1 2F/11)']);
  assert.deepEqual(names(S.match(i, '26SD1Y 2F/11')), ['地封龍 ギャイア(DM26SD1 2F/11)']);
  // readings of a real photo of 26SD1K SR 2F/10 (the boxed SR comes out as letters)
  for (const text of ['26SD1KED2F/10', '26SD1KG2F/10', '265D1K32F/10', 'X 26SD1\n2F/10'])
    assert.deepEqual(names(S.match(i, text)), ['轟く革命 レッドギラゾーン(DM26SD1 2F/10)'], text);
  assert.equal(S.match(i, '26SD1 2F/11').cards.length, 3); // no letter: still ambiguous
});
test('scanner: guesses likely cards from a partial or misread code', () => {
  const i = S.buildIndex(deck.concat([{ name: 'フェアリー・Re:ライフ(DM23BD5 57/60)' }, { name: '別(DM24RP1 57/60)' }]));
  const top = (t, n = 1) => S.guess(i, t, 5).slice(0, n).map(x => x.card.name);
  // "10" misread as "11": the deck letter K still points at the right card, ahead of decks O, Y, G
  assert.deepEqual(top('26SD1K SR 2F/11'), ['轟く革命 レッドギラゾーン(DM26SD1 2F/10)']);
  // the number cut off at the edge
  assert.deepEqual(top('238D5 [3 57/6'), ['フェアリー・Re:ライフ(DM23BD5 57/60)']);
  // ranked, and a number with no set behind it guesses nothing
  const g = S.guess(i, '26SD1K SR 2F/11', 5);
  for (let k = 1; k < g.length; k++) assert.ok(g[k - 1].score >= g[k].score);
  assert.deepEqual(S.guess(i, '2F/11', 5), []);
  assert.deepEqual(S.guess(i, '', 5), []);
});
test('scanner: numbers with a mark the reader cannot read (超37/超47, ㊙2/㊙24)', () => {
  const i = S.buildIndex([{ name: 'セルリアン(DM24EX2 超37/超47)' }, { name: '別(DM24EX2 37/47)' }, { name: '秘カード(DM26RP3 ㊙2/㊙24)' }, { name: '普通(DM26RP3 2/24)' }]);
  // readings of a real phone photo of 24EX2 Ⓤ 超37/超47: 超 comes out as E, 8, 33 or 38
  for (const text of ['L 24EX21DE37/E47', '24EX2E37/E47', '24EX21DE37/3347', '24EX2IDE37/3847', '24EX2DE37/847'])
    assert.deepEqual(names(S.match(i, text)), ['セルリアン(DM24EX2 超37/超47)'], text);
  assert.deepEqual(names(S.match(i, '26RP3 SR E2/E24')), ['秘カード(DM26RP3 ㊙2/㊙24)']);
  // read without the marks: both numbers fit, so it stays a choice
  assert.equal(S.match(i, '24EX2 U 37/47').cards.length, 2);
  // stray characters are only skipped for cards that print a mark
  assert.equal(S.match(i, '24EX2 U 37/E47').cards.length, 1);
});

test('scanner: a boxed rarity read as digits offers both numbers (RP01 VR 8/93)', () => {
  const idx = S.buildIndex([{ name: '神出鬼没 ピットデル(DMRP01 18/93)' }, { name: 'ブロック・キング(DMRP01 8/93)' }, { name: 'ほかのカード(DMRP01 88/93)' }]);
  const n = t => S.match(idx, t).cards.map(c => c.name).sort();
  assert.deepEqual(n('RP01118/93'), ['ブロック・キング(DMRP01 8/93)', '神出鬼没 ピットデル(DMRP01 18/93)']);
  assert.deepEqual(n('RPO1 318/93'), ['ブロック・キング(DMRP01 8/93)', '神出鬼没 ピットデル(DMRP01 18/93)']);
  assert.deepEqual(n('RPO1 RJ 8/93 1'), ['ブロック・キング(DMRP01 8/93)']);
  assert.deepEqual(n('RP01 VR 18/93'), ['神出鬼没 ピットデル(DMRP01 18/93)']);
});

test('scanner: a secret version missing from the data is read as its card (M1㊙2/M1)', () => {
  const idx = S.buildIndex([{ name: '“轟轟轟”ブランド(DMRP06 M1/M1)' }, { name: 'ほかのカード(DMRP06 12/93)' }]);
  const n = t => S.match(idx, t).cards.map(c => c.name);
  assert.deepEqual(n('RP06IBM1 2/MIES'), ['“轟轟轟”ブランド(DMRP06 M1/M1)']);
  assert.deepEqual(n('RP06 MAS M12/M1'), ['“轟轟轟”ブランド(DMRP06 M1/M1)']);
  assert.deepEqual(n('RP06 R 12/93'), ['ほかのカード(DMRP06 12/93)']);
  assert.deepEqual(n('RP07 M12/M1'), []);
});

test('scanner: set and number read in different frames (23RP1 U T7/T10)', () => {
  const idx = S.buildIndex([{ name: 'シンカゲリュウ・柳生・ドラゴン(DM23RP1 T7/T10)' }, { name: 'シンカゲリュウ・柳生・ドラゴン(DM23RP1 TF7/TF10)' },
    { name: '天災 デドダム(DM23RP2 T7/T10)' }, { name: '月光電人オボロカゲロウ(DM26RP1 T7/T10)' }]);
  const n = texts => S.matchAcross(idx, texts).cards.map(c => c.name);
  // readings of a real phone screenshot of the card
  assert.equal(S.match(idx, '7X4T7/T10 K LY').cards.length, 0);
  assert.deepEqual(n(['23RP18UB/ K LY', '7X4T7/T10 K LY']), ['シンカゲリュウ・柳生・ドラゴン(DM23RP1 T7/T10)']);
  assert.deepEqual(n(['DENN 1 I 23RP1U RL', 'PENN L', 'PXLA1T7/T10']), ['シンカゲリュウ・柳生・ドラゴン(DM23RP1 T7/T10)']);
  assert.deepEqual(n(['PXLA1T7/T10', '23RP18UB/ D']), ['シンカゲリュウ・柳生・ドラゴン(DM23RP1 T7/T10)']);
  assert.deepEqual(n(['PENN L', '7X4T7/T10']), []); // no set read
  assert.deepEqual(n(['23RP2 R 5/', 'XT7/T10']), ['天災 デドダム(DM23RP2 T7/T10)']);
});

test('scanner: secret versions from data/secrets.json (RP14 ㊙12/㊙15)', () => {
  const cards = [{ name: 'ファビュラス一番ドリップ(DMRP14 S8/S11)' }, { name: '爆龍皇 ダイナボルト(DMRP14 KM1/KM3)' }, { name: 'ほかのカード(DMRP13 12/15)' }];
  const list = Array(15).fill(null); list[0] = '爆龍皇 ダイナボルト(DMRP14 KM1/KM3)'; list[11] = 'ファビュラス一番ドリップ(DMRP14 S8/S11)';
  const idx = S.buildIndex(cards, { DMRP14: { total: 15, cards: list } });
  const n = t => S.match(idx, t).cards.map(c => c.name);
  for (const t of ['RP14 SR ㊙12/㊙15', 'RP14 SR 812/815', 'RP14 5R B12/B15 X', 'RP14 SR 12/15'])
    assert.deepEqual(n(t), ['ファビュラス一番ドリップ(DMRP14 S8/S11)'], t);
  assert.deepEqual(n('RP14 SR ㊙1/㊙15'), ['爆龍皇 ダイナボルト(DMRP14 KM1/KM3)']);
  assert.deepEqual(n('RP13 R 12/15'), ['ほかのカード(DMRP13 12/15)']);
  assert.deepEqual(S.buildIndex(cards).get('12/15').length, 1); // without the table nothing changes
});

test('scanner: older frames alone are not paired', () => {
  const idx = S.buildIndex([{ name: 'シンカゲリュウ・柳生・ドラゴン(DM23RP1 T7/T10)' }]);
  assert.equal(S.matchAcross(idx, ['23RP18UB/', '7X4T7/T10', '']).cards.length, 0);
  assert.equal(S.matchAcross(idx, ['23RP1', 'XT7/T10', 'PENN']).cards.length, 0);
  assert.equal(S.matchAcross(idx, ['XT7/T10', 'PENN', '23RP1 U']).cards.length, 1);
});
