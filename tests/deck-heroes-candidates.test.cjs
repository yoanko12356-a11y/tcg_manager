const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../deck-core.js');
const a = { id: 10, detail_url: 'u:a', name: 'カードA(DM01 1/10)', cost: ['3'], image_url: 'a.jpg' };
const b = { id: 11, detail_url: 'u:b', name: 'カードB(DM01 2/10)', cost: ['5'], image_url: 'b.jpg' };
const memory = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), data }; };

test('several heroes can be set; coverCardKey mirrors the first hero', () => {
  const d = C.create(); C.setQuantity(d, a, 2); C.setQuantity(d, b, 1);
  assert.equal(C.toggleHero(d, C.cardKey(a)), true);
  assert.equal(C.toggleHero(d, C.cardKey(b)), true);
  assert.deepEqual(C.heroes(d), ['url:u:a', 'url:u:b']);
  assert.equal(d.coverCardKey, 'url:u:a');
  assert.equal(C.cover(d).name, a.name);
  C.validate(d);
  assert.equal(C.toggleHero(d, C.cardKey(a)), false);
  assert.deepEqual(C.heroes(d), ['url:u:b']);
  assert.equal(d.coverCardKey, 'url:u:b');
});

test('a card that is not adopted cannot become a hero', () => {
  const d = C.create(); C.add(d, a);
  assert.throws(() => C.toggleHero(d, C.cardKey(b)), /採用していない/);
  assert.deepEqual(C.heroes(d), []);
});

test('removing the last copy of a hero drops it and moves the cover to the next hero', () => {
  const d = C.create(); C.setQuantity(d, a, 1); C.setQuantity(d, b, 2);
  C.toggleHero(d, C.cardKey(a)); C.toggleHero(d, C.cardKey(b));
  C.setQuantity(d, a, 0);
  assert.deepEqual(C.heroes(d), ['url:u:b']);
  assert.equal(d.coverCardKey, 'url:u:b');
  C.setQuantity(d, b, 1);
  assert.deepEqual(C.heroes(d), ['url:u:b'], 'still adopted, still a hero');
  C.setQuantity(d, b, 0);
  assert.deepEqual(C.heroes(d), []); assert.equal(d.coverCardKey, null); C.validate(d);
});

test('a deck saved before heroes existed reads its single cover as the hero and can gain more', () => {
  const s = memory(), d = C.create(); C.add(d, a); C.add(d, b); d.coverCardKey = 'url:u:b';
  assert.equal('heroCardKeys' in d, false);
  C.write(s, [d]);
  const [loaded] = C.read(s);
  assert.deepEqual(C.heroes(loaded), ['url:u:b']);
  C.toggleHero(loaded, 'url:u:a');
  assert.deepEqual(C.heroes(loaded), ['url:u:b', 'url:u:a']);
  assert.equal(loaded.coverCardKey, 'url:u:b');
  C.write(s, [loaded]);
  assert.deepEqual(C.heroes(C.read(s)[0]), ['url:u:b', 'url:u:a']);
});

test('a deck saved with the removed shortlist still loads and keeps its data', () => {
  const s = memory(), d = C.create(); C.add(d, a);
  d.candidates = [{ cardKey: 'url:u:b', snapshot: C.snapshot(b), addedAt: 'x' }];
  C.write(s, [d]);
  assert.equal(C.read(s)[0].candidates.length, 1);
});

test('concept and hero notes: saved, limited, merged, and dropped with the card', () => {
  const d = C.create(); C.add(d, a); C.add(d, b); C.toggleHero(d, 'url:u:a');
  C.setConcept(d, 'x'.repeat(3000)); C.setHeroNote(d, 'url:u:a', '理由');
  assert.equal(C.concept(d).length, C.CONCEPT_MAX); C.validate(d);
  const mine = C.clone(d), theirs = C.clone(d);
  C.setConcept(mine, '自分の変更'); C.setHeroNote(theirs, 'url:u:a', '相手の変更');
  const m = C.merge(d, mine, theirs);
  assert.equal(C.concept(m), '自分の変更'); assert.equal(C.heroNote(m, 'url:u:a'), '相手の変更');
  C.setQuantity(d, a, 0); assert.equal(C.heroNote(d, 'url:u:a'), '');
  assert.throws(() => C.validate({ ...d, heroNotes: { k: 1 } }));
});

test('zones: 超次元 and 超GR are counted apart from the 40 cards, with their own limits', () => {
  const d = C.create(), card = (n, type) => ({ id: n, name: `${type}${n}(X ${n})`, card_type: [type] });
  for (let i = 0; i < 40; i++) C.add(d, card(i, 'クリーチャー'));
  C.add(d, card(50, 'ドラグハート・ウエポン')); C.add(d, card(51, 'サイキック・クリーチャー')); C.add(d, card(52, '最終禁断フィールド'));
  assert.equal(C.status(d).isFull, true);
  assert.deepEqual(C.zones(d).map(z => [z.id, z.count]), [['main', 40], ['hyper', 2], ['start', 1]]);
  assert.deepEqual(C.ruleIssues(d), []);
  for (let i = 0; i < 3; i++) C.add(d, card(60, 'GRクリーチャー'));
  assert.equal(C.ruleIssues(d).length, 2, 'GR needs exactly 12 and at most 2 of a name');
  for (let i = 0; i < 7; i++) C.add(d, card(70 + i, 'サイキック・クリーチャー'));
  assert.match(C.ruleIssues(d).join(), /超次元ゾーンが1枚超過/);
  // decks saved before zones: the card list decides
  const old = C.clone(d); Object.values(old.cardSnapshots).forEach(s => delete s.zone);
  assert.equal(C.zones(old).length, 1);
  C.setTypeLookup(key => (key === 'id:51' ? ['サイキック・クリーチャー'] : ['クリーチャー']));
  assert.equal(C.zoneOf(old, 'id:51'), 'hyper'); C.setTypeLookup(null);
});

test('deck rules: ドキンダムX is one of the 40, 13番目の計画 adds 5 each, copies stop at the limit', () => {
  const c = (id, name, type = 'クリーチャー', text = '') => ({ id, name: `${name}(X ${id})`, card_type: [type], text: [text] });
  const x = c(1, '禁断 ～封印されしX～', '禁断の鼓動', 'この鼓動は、ゲーム開始時、封印を６つ付けてバトルゾーンに置く。'), plan = c(2, '13番目の計画', 'ルール・プラス サイキック・クリーチャー');
  const many = c(3, '遊撃師団 ニッカ', 'クリーチャー', '《遊撃師団 ニッカ》は、４枚より多くデッキに入れることができる。'), many2 = c(4, 'O・HA・NA・P', 'クリーチャー', 'このカードは、４枚以上デッキに入れることができる。');
  const one = c(5, '黒ひげ危機一発', 'クリーチャー', 'このカードはデッキに１枚だけ入れることができる。'), gr = c(6, 'メタルポンの助', 'GRクリーチャー', 'このカードは、２枚より多く超GRに入れることができる。');
  const n = c(7, '普通'), n2 = c(8, '普通'), g = c(9, '普通GR', 'GRクリーチャー'), star = c(10, 'FORBIDDEN STAR ～世界最後の日～', '最終禁断フィールド');
  C.setLimits([x, plan, many, many2, one, gr, n, n2, g, star]);
  const d = C.create();
  C.add(d, x); C.add(d, star); assert.equal(C.status(d).count, 1);
  assert.match(C.addProblem(d, x), /1枚まで/); assert.match(C.addProblem(d, star), /1枚まで/);
  const old = C.clone(d); old.cardSnapshots['id:1'].zone = 'start'; assert.equal(C.status(old).count, 1, 'old snapshots too');
  for (let i = 0; i < 3; i++) C.add(d, n);
  assert.equal(C.addProblem(d, n2), ''); C.add(d, n2); assert.match(C.addProblem(d, n), /「普通」は4枚まで/, 'printings count together');
  for (const card of [many, many2]) assert.equal(C.addProblem(d, card, 20), '');
  assert.match(C.addProblem(d, one, 2), /1枚まで/); assert.match(C.addProblem(d, g, 3), /2枚まで/); assert.equal(C.addProblem(d, gr, 12), '');
  for (let i = 0; i < 36; i++) C.add(d, many);
  assert.equal(C.status(d).count, 41); assert.match(C.saveProblem(d), /1枚減らす/);
  C.add(d, plan); assert.equal(C.deckSize(d), 45); assert.equal(C.saveProblem(d), ''); assert.match(C.status(d).label, /あと4枚/);
  C.add(d, plan); assert.equal(C.deckSize(d), 50); assert.match(C.addProblem(d, plan, 3), /4枚まで/);
  C.setQuantity(d, plan, 0); assert.match(C.saveProblem(d), /40枚を超えて/);
  C.setLimits([]);
});

test('the chosen side of a double-sided card stays with the deck and survives a merge', () => {
  const card = { id: 1, name: '蒼き守護神(X 1)', image_url: 'x/1a.jpg', card_type: ['サイキック・クリーチャー'] }, face = { index: 1, image: 'x/1b.jpg', name: 'ドギラゴンX' };
  const d = C.create(); C.add(d, card); const base = C.clone(d);
  C.setFace(d, card, face); C.add(d, card);
  const snap = d.cardSnapshots['id:1'];
  assert.equal(snap.image_url, 'x/1b.jpg'); assert.equal(C.shownTitle(snap), 'ドギラゴンX'); assert.equal(C.title(snap), '蒼き守護神', 'rules still go by the card name');
  const theirs = C.clone(base); theirs.name = '相手が改名';
  const m = C.merge(base, d, theirs); assert.equal(m.name, '相手が改名'); assert.equal(C.faceOf(m, 'id:1').index, 1);
  assert.equal(C.faceOf(C.merge(base, base, d), 'id:1').index, 1, 'their choice stays when I changed nothing');
  C.setFace(d, card, null); assert.equal(C.faceOf(d, 'id:1'), null); assert.equal(d.cardSnapshots['id:1'].image_url, 'x/1a.jpg'); C.validate(d);
});

test('broken hero or old shortlist data is rejected instead of being overwritten', () => {
  const base = () => { const d = C.create(); C.add(d, a); C.toggleHero(d, 'url:u:a'); d.candidates = [{ cardKey: 'url:u:b', snapshot: C.snapshot(b) }]; return d; };
  for (const alter of [
    d => { d.heroCardKeys = ['url:u:b']; },
    d => { d.heroCardKeys = ['url:u:a', 'url:u:a']; },
    d => { d.coverCardKey = null; },
    d => { d.heroCardKeys = 'url:u:a'; },
    d => { d.candidates = [{ cardKey: 'url:u:b' }]; },
    d => { d.candidates.push({ ...d.candidates[0] }); },
  ]) {
    const d = base(); alter(d);
    assert.throws(() => C.validate(d));
  }
  C.validate(base());
});
