/* Service worker: shows notifications (supabase/007_push.sql, supabase/functions/push) and opens
   the right screen when one is tapped. It does not cache anything, so site updates work as before. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  const scope = self.registration.scope;
  const url = new URL(data.url || './', scope).href;
  event.waitUntil(self.registration.showNotification(data.title || 'TCG Manager', {
    body: data.body || '',
    icon: new URL('images/icons/logo-192.png', scope).href,
    badge: new URL('images/icons/logo-192.png', scope).href,
    tag: data.tag || undefined,
    // quiet: an update of an earlier notification ("あと1枚", "揃いました") replaces it without sound
    renotify: Boolean(data.tag) && !data.quiet,
    silent: Boolean(data.quiet),
    data: { url }
  }));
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
