const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const app = read('app.js'), cut = (a, b) => app.slice(app.indexOf(a), app.indexOf(b));
const ctx = vm.createContext({ window: {} });
vm.runInContext(read('card-faces.js') + cut('function asArray(', 'async function loadCards(') + cut('function normalizeQuery(', 'function shiftIsoDate(') + cut('function matchedFaceIndex(', 'function matchesUnifiedSearch('), ctx);
const cards = JSON.parse(read('all_cards.json')), names = JSON.parse(read('data/face_names.json')).names;
function load(start) {
  const raw = cards.find(c => c.name.startsWith(start)), faces = ctx.buildCardFaces(raw), base = raw.name.split('(')[0].trim();
  faces.forEach((f, i) => { f.name = (names[base] || [])[i] || (i ? '' : base); });
  return { ...raw, _faces: faces };
}
const find = (card, q) => ctx.matchedFaceIndex(card, q.split(' ').map(ctx.normalizeQuery));

test('power and race go to the creature face when the official data leaves gaps', () => {
  const f = load('無敵王剣 ギガハート(')._faces;
  assert.deepEqual([f[0].power, f[1].power, f[0].race, f[1].race], [undefined, '15000', undefined, 'ガイアール・コマンド・ドラゴン']);
  assert.deepEqual([...load('爆熱剣 バトライ刃(')._faces].map(x => x.power), [undefined, undefined, '12000']);
});
test('search shows the side that matched; the front when both or neither match', () => {
  const c = load('轟く覚醒 レッドゾーン・バスター(');
  assert.equal(find(c, 'ドギラゴンX'), 1);
  assert.equal(find(c, 'レッドゾーン'), 0);
  assert.equal(find(c, 'P革命チェンジ'), 1, 'ability text of the back');
  assert.equal(find(c, 'T・ブレイカー'), 0, 'both sides have it');
});
test('twinpacts are one side and never switch to a back image', () => {
  const tp = cards.find(c => c.card_type.join() === 'クリーチャー,呪文');
  assert.equal(ctx.window.TCGCardFaces.isDouble(tp), false);
  assert.equal(ctx.window.TCGCardFaces.faceImage({ image_url: 'https://x/dm-001a.jpg' }, 1), 'https://x/dm-001b.jpg');
});
