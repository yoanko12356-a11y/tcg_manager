const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../sync-core.js');
const C = require('../deck-core.js');

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3600 * 1000;
const card = (n) => ({ id: n, name: 'カード' + n, detail_url: 'https://example.com/' + n, cost: 3, civilizations: [['火']], card_type: [['クリーチャー']], image: '' });
function deck(name, cards = [], at = T0) {
  const d = C.create(name);
  cards.forEach(n => C.add(d, card(n)));
  d.createdAt = d.updatedAt = new Date(at).toISOString();
  return d;
}
// Simulates one device: localStorage-like data + sync state; push() applies rows to a shared cloud.
function device(cloud, userId = 'u1') {
  return {
    state: S.emptyState(userId), decks: [], collection: {}, favorite: {},
    sync(now) {
      const local = { decks: this.decks, collection: this.collection, favorite: this.favorite };
      this.state = S.scan(this.state, local, now);
      const r = S.merge(this.state, local, { decks: [...cloud.decks.values()], lists: [...cloud.lists.values()] }, now, C.validate);
      if (r.decks) this.decks = JSON.parse(JSON.stringify(r.decks));
      if (r.collection) this.collection = r.collection;
      if (r.favorite) this.favorite = r.favorite;
      // The database returns jsonb with keys in its own order; reverse to make sure that does not matter.
      const reorder = v => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)])) : Array.isArray(v) ? v.map(reorder) : v;
      for (const row of r.deckRows) cloud.decks.set(row.deck_id, reorder(JSON.parse(JSON.stringify(row))));
      for (const row of r.listRows) cloud.lists.set(row.kind, JSON.parse(JSON.stringify(row)));
      this.state = r.state;
      return r;
    }
  };
}
const newCloud = () => ({ decks: new Map(), lists: new Map() });
const names = d => d.decks.map(x => x.name).sort();

test('first device uploads everything; a second device gets it all', () => {
  const cloud = newCloud(), pc = device(cloud), sp = device(cloud);
  pc.decks = [deck('赤単', [1, 2]), deck('青黒', [3])];
  pc.collection = { A: 2, B: 1 };
  pc.sync(T0 + H);
  assert.equal(cloud.decks.size, 2);
  assert.deepEqual(cloud.lists.get('collection').data, { A: 2, B: 1 });
  sp.decks = [deck('ドラゴン', [4])];
  sp.sync(T0 + 2 * H);
  assert.deepEqual(names(sp), ['ドラゴン', '赤単', '青黒']);
  pc.sync(T0 + 3 * H);
  assert.deepEqual(names(pc), ['ドラゴン', '赤単', '青黒']);
  // Nothing more to send once both match.
  const again = pc.sync(T0 + 4 * H);
  assert.equal(again.deckRows.length + again.listRows.length, 0);
});

test('duplicates (same name and cards) are merged into one, keeping the newest', () => {
  const cloud = newCloud(), pc = device(cloud), sp = device(cloud);
  pc.decks = [deck('赤単', [1, 2], T0)];
  pc.sync(T0 + H);
  const copy = deck('赤単', [2, 1], T0 + 2 * H);
  sp.decks = [copy, deck('赤単', [1], T0)];   // same name, different cards: not a duplicate
  const r = sp.sync(T0 + 3 * H);
  assert.equal(sp.decks.filter(d => d.name === '赤単').length, 2);
  assert.ok(sp.decks.some(d => d.id === copy.id), 'the newer copy is kept');
  assert.deepEqual(r.removedDuplicates, ['赤単']);
  pc.sync(T0 + 4 * H);
  assert.equal(pc.decks.length, 2);
});

test('the deck edited last wins, and edits made on one device reach the other', () => {
  const cloud = newCloud(), pc = device(cloud), sp = device(cloud);
  pc.decks = [deck('赤単', [1])];
  pc.sync(T0 + H); sp.sync(T0 + H + 1);
  sp.decks[0].name = '赤単改';
  sp.sync(T0 + 2 * H);
  pc.sync(T0 + 3 * H);
  assert.equal(pc.decks[0].name, '赤単改');
  // Both edit; the later edit wins.
  pc.decks[0].name = 'PC版'; pc.sync(T0 + 4 * H);
  sp.decks[0].name = 'スマホ版';
  sp.sync(T0 + 5 * H);
  pc.sync(T0 + 6 * H);
  assert.equal(pc.decks[0].name, 'スマホ版');
  assert.equal(sp.decks[0].name, 'スマホ版');
});

test('a deleted deck stays deleted on the other device', () => {
  const cloud = newCloud(), pc = device(cloud), sp = device(cloud);
  pc.decks = [deck('赤単', [1]), deck('青', [2])];
  pc.sync(T0 + H); sp.sync(T0 + H + 1);
  pc.decks = pc.decks.filter(d => d.name !== '青');
  pc.sync(T0 + 2 * H);
  assert.equal(cloud.decks.get([...cloud.decks.keys()].find(k => cloud.decks.get(k).deleted)).deleted, true);
  sp.sync(T0 + 3 * H);
  assert.deepEqual(names(sp), ['赤単']);
  pc.sync(T0 + 4 * H);
  assert.deepEqual(names(pc), ['赤単']);
});

test('counts: the newer change wins per card, including setting a card to 0', () => {
  const cloud = newCloud(), pc = device(cloud), sp = device(cloud);
  pc.collection = { A: 3, B: 1 };
  pc.sync(T0 + H); sp.sync(T0 + H + 1);
  assert.deepEqual(sp.collection, { A: 3, B: 1 });
  pc.collection = { A: 1, B: 1 };              // lowered on PC
  pc.sync(T0 + 2 * H);
  sp.collection = { A: 3, B: 1, C: 2 };          // new card on phone, A untouched
  sp.sync(T0 + 3 * H);
  assert.deepEqual(sp.collection, { A: 1, B: 1, C: 2 }, 'lower count from PC is kept, not the larger one');
  sp.collection = { A: 1, C: 2 };                // B removed on phone
  sp.sync(T0 + 4 * H);
  pc.sync(T0 + 5 * H);
  assert.deepEqual(pc.collection, { A: 1, C: 2 });
});

test('counts from before tracking (no times anywhere) keep the larger number, never the sum', () => {
  const cloud = newCloud(), pc = device(cloud), sp = device(cloud);
  pc.favorite = { A: 2, B: 1 };
  sp.favorite = { A: 1, C: 4 };
  pc.sync(T0 + H); sp.sync(T0 + 2 * H); pc.sync(T0 + 3 * H);
  assert.deepEqual(sp.favorite, { A: 2, B: 1, C: 4 });
  assert.deepEqual(pc.favorite, { A: 2, B: 1, C: 4 });
});

test('a broken deck in the cloud is skipped and does not replace local data', () => {
  const cloud = newCloud(), pc = device(cloud);
  cloud.decks.set('bad', { deck_id: 'bad', data: { id: 'bad', name: 'x' }, updated_at: new Date(T0).toISOString(), deleted: false });
  pc.decks = [deck('赤単', [1])];
  const r = pc.sync(T0 + H);
  assert.deepEqual(r.skipped, ['bad']);
  assert.deepEqual(names(pc), ['赤単']);
});

test('rows not yet confirmed by the cloud are sent again next time', () => {
  const cloud = newCloud(), pc = device(cloud);
  pc.decks = [deck('赤単', [1])];
  pc.collection = { A: 1 };
  const local = { decks: pc.decks, collection: pc.collection, favorite: {} };
  let st = S.scan(pc.state, local, T0 + H);
  const r = S.merge(st, local, { decks: [], lists: [] }, T0 + H, C.validate);
  const kept = S.markUnsent(r.state, r);       // upload failed: cloud is still empty
  const r2 = S.merge(S.scan(kept, local, T0 + 2 * H), local, { decks: [], lists: [] }, T0 + 2 * H, C.validate);
  assert.equal(r2.deckRows.length, 1);
  assert.ok(r2.listRows.some(x => x.kind === 'collection'));
});

test('canon ignores key order', () => {
  assert.equal(S.hash({ a: 1, b: [1, { c: 2, d: 3 }] }), S.hash({ b: [1, { d: 3, c: 2 }], a: 1 }));
});
