/* Service worker: shows notifications (supabase/007_push.sql, supabase/functions/push) and opens
   the right screen when one is tapped. It does not cache anything, so site updates work as before. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// App icon badge (iPhone home-screen app iOS 16.4+, Android, desktop). The app writes the real unread
// count here whenever it knows it; a notification that arrives while the app is closed adds one.
const BADGE_CACHE = 'tcg-badge';
const badgeKey = () => new Request(new URL('__badge', self.registration.scope).href);
async function readBadge() {
  try { const r = await (await caches.open(BADGE_CACHE)).match(badgeKey()); return r ? Number(await r.text()) || 0 : 0; } catch (e) { return 0; }
}
async function showBadge(data) {
  if (data.quiet || !self.navigator.setAppBadge) return; // an update of an earlier notification is not a new message
  try {
    const n = Number.isFinite(data.badge) ? data.badge : (await readBadge()) + 1;
    await (await caches.open(BADGE_CACHE)).put(badgeKey(), new Response(String(n)));
    await self.navigator.setAppBadge(n);
  } catch (e) { /* no badge on this device */ }
}

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  const scope = self.registration.scope;
  const url = new URL(data.url || './', scope).href;
  event.waitUntil(Promise.all([showBadge(data), self.registration.showNotification(data.title || 'TCG Manager', {
    body: data.body || '',
    icon: new URL('images/icons/logo-192.png', scope).href,
    badge: new URL('images/icons/logo-192.png', scope).href,
    tag: data.tag || undefined,
    // quiet: an update of an earlier notification ("あと1枚", "揃いました") replaces it without sound
    renotify: Boolean(data.tag) && !data.quiet,
    silent: Boolean(data.quiet),
    data: { url }
  })]));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => w.url.startsWith(self.registration.scope));
    if (win) {
      await win.focus();
      win.postMessage({ type: 'tcg-open', url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
