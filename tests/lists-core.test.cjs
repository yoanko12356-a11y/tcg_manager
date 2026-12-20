const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lists-core.js');
const A = 'カード(DM01 1/10)', A2 = 'カード(DM99 5/10)', B = '別(DM01 2/10)';

test('wanted only for what is missing, counting every printing', () => {
  const wanted = {};
  assert.equal(L.wantMissing(wanted, { [A2]: 2 }, A, 4), 2);
  assert.deepEqual(wanted, { [A]: 2 });
  assert.equal(L.wantMissing(wanted, { [A2]: 2 }, A, 4), 0, 'not added twice');
  assert.equal(L.wantMissing(wanted, { [A2]: 2 }, A, 3), 0, 'never lowered');
});
test('an arrival takes off the same number and leaves the rest', () => {
  const wanted = { [A]: 2, [B]: 1 };
  assert.deepEqual(L.settle(wanted, {}, { [A2]: 1 }), [A]);
  assert.deepEqual(wanted, { [A]: 1, [B]: 1 });
  L.settle(wanted, { [A2]: 1 }, { [A2]: 3 });
  assert.deepEqual(wanted, { [B]: 1 });
});
test('losing cards or swapping a printing is not an arrival', () => {
  const wanted = { [A]: 2 };
  assert.deepEqual(L.settle(wanted, { [A]: 2 }, { [A]: 1 }), []);
  assert.deepEqual(L.settle(wanted, { [A]: 1 }, { [A2]: 1 }), []);
  assert.deepEqual(wanted, { [A]: 2 });
});

test('a whole deck: adds only what neither the collection nor the wanted list covers', () => {
  const L2 = require('../lists-core'), wanted = { 'A(1)': 1 }, owned = { 'A(2)': 1, 'B(1)': 4 };
  const names = ['A(1)', 'A(1)', 'A(1)', 'A(3)', 'B(1)', 'B(1)', 'C(1)', 'C(2)', 'C(2)'];
  assert.equal(L2.wantAllMissing(wanted, owned, names), 5); assert.deepEqual(wanted, { 'A(1)': 3, 'C(2)': 3 });
  assert.equal(L2.wantAllMissing(wanted, owned, names), 0);
});
