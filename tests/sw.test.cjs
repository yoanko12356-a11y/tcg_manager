const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), vm = require('vm');

function load(wins) {
  const handlers = {}, shown = [], opened = [], posted = [];
  const self = {
    addEventListener: (t, fn) => { handlers[t] = fn; },
    skipWaiting() {}, registration: { scope: 'https://example.github.io/tcg_manager/', showNotification: async (title, opts) => shown.push({ title, opts }) },
    clients: { claim: async () => {}, matchAll: async () => wins.map(url => ({ url, focus: async () => {}, postMessage: m => posted.push({ url, m }) })), openWindow: async url => opened.push(url) }
  };
  vm.runInNewContext(fs.readFileSync(__dirname + '/../sw.js', 'utf8'), { self, URL });
  const fire = async (type, event) => { let p; handlers[type]({ ...event, waitUntil: x => { p = x; } }); await p; };
  return { fire, shown, opened, posted };
}

test('a push shows the notification with an absolute link inside the site', async () => {
  const sw = load([]);
  await sw.fire('push', { data: { json: () => ({ title: 'てすと', body: '川内：こんにちは', url: '?group=g1', tag: 'group-g1' }) } });
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].title, 'てすと');
  assert.equal(sw.shown[0].opts.body, '川内：こんにちは');
  assert.equal(sw.shown[0].opts.tag, 'group-g1');
  assert.equal(sw.shown[0].opts.data.url, 'https://example.github.io/tcg_manager/?group=g1');
});

test('a push that is not JSON still shows something', async () => {
  const sw = load([]);
  await sw.fire('push', { data: { json: () => { throw new Error('x'); }, text: () => 'hello' } });
  assert.equal(sw.shown[0].title, 'TCG Manager'); assert.equal(sw.shown[0].opts.body, 'hello');
});

test('tapping opens the site, or tells an open window where to go', async () => {
  const closed = { close() {}, data: { url: 'https://example.github.io/tcg_manager/?deck=ABCDEFGHJK' } };
  const none = load(['https://other.example/']);
  await none.fire('notificationclick', { notification: closed });
  assert.deepEqual(none.opened, ['https://example.github.io/tcg_manager/?deck=ABCDEFGHJK']);
  const open = load(['https://example.github.io/tcg_manager/']);
  await open.fire('notificationclick', { notification: closed });
  assert.equal(open.opened.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(open.posted[0].m)), { type: 'tcg-open', url: 'https://example.github.io/tcg_manager/?deck=ABCDEFGHJK' });
});
