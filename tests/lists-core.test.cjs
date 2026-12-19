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
