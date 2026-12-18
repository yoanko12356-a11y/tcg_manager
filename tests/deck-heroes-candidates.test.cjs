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

test('candidates are independent of adoption and keep their own snapshot', () => {
  const d = C.create();
  assert.equal(C.toggleCandidate(d, b), true);
  assert.equal(C.isCandidate(d, 'url:u:b'), true);
  assert.equal(C.count(d, 'url:u:b'), 0);
  assert.equal(d.candidates[0].snapshot.name, b.name);
  C.add(d, b); C.setQuantity(d, b, 0);
  assert.equal(C.isCandidate(d, 'url:u:b'), true, 'removing adopted copies does not drop the candidate');
  C.validate(d);
  assert.equal(C.toggleCandidate(d, b), false);
  assert.deepEqual(C.candidates(d), []);
});

test('broken hero or candidate data is rejected instead of being overwritten', () => {
  const base = () => { const d = C.create(); C.add(d, a); C.toggleHero(d, 'url:u:a'); C.toggleCandidate(d, b); return d; };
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
