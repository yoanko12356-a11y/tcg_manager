const { test } = require('node:test'); const assert = require('node:assert/strict'); const M = require('../mentions');
const names = ['タロ', 'タロウ', 'Ken (東京)'], hit = s => M.parse(s, names).filter(p => p.name).map(p => p.name);
test('who is mentioned', () => {
  assert.deepEqual(hit('@タロ これ'), ['タロ']); assert.deepEqual(hit('＠タロウと@タロ'), ['タロウ', 'タロ']);
  assert.deepEqual(hit('ねえ@Ken (東京) @全員'), ['Ken (東京)', '全員']); assert.deepEqual(hit('a@タロ x/@タロ @だれ'), []);
  assert.equal(M.parse('前 @タロ\n後', names).map(p => p.text).join(''), '前 @タロ\n後');
  assert.equal(M.mentions('@タロウ', names, 'タロ'), false); assert.equal(M.mentions('@全員', names, 'タロ'), true); assert.equal(M.mentions('', names, 'タロ'), false);
});
test('while typing', () => {
  assert.deepEqual(M.typing('今日 @た', 5), { start: 3, query: 'た' }); assert.deepEqual(M.typing('＠', 1), { start: 0, query: '' });
  assert.equal(M.typing('a@b', 3), null); assert.equal(M.typing('@た\nえ', 4), null); assert.equal(M.typing('なし', 2), null);
  assert.deepEqual(M.suggest('たろ', names), ['タロ', 'タロウ']); assert.deepEqual(M.suggest('東', names), ['Ken (東京)']); assert.equal(M.suggest('', names).length, 3);
});
