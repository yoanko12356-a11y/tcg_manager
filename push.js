/* Notifications on this device for new chat messages and build suggestions (supabase/007_push.sql).
   The switch is in the account dialog. iPhone: only from the app added to the home screen (iOS
   16.4+). Apps' in-app browsers (LINE, X, Instagram…) cannot receive notifications.
   Tapping a notification opens the group chat (?group=ID) or the shared deck (?deck=CODE). */
(function () {
  'use strict';
  const ENABLED_KEY = 'tcg_push_on_v1'; // this device turned notifications on (so a new login re-links it)
  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const inApp = /\bLine\/|FBAN|FBAV|Instagram|Twitter|MicroMessenger|KAKAOTALK/i.test(ua);
  const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let user = null, busy = false;
  // App icon badge = unread count (chat.js calls this). Also kept for the service worker, which adds
  // one for each notification that arrives while the app is closed.
  let lastBadge = -1;
  async function setBadge(n) {
    n = Math.max(0, Number(n) || 0);
    if (n === lastBadge) return; lastBadge = n;
    try {
      if ('caches' in window) await (await caches.open('tcg-badge')).put(new Request(new URL('__badge', location.href).href), new Response(String(n)));
    } catch (e) { /* ignore */ }
    try { if (n) await navigator.setAppBadge?.(n); else await navigator.clearAppBadge?.(); } catch (e) { /* not supported */ }
  }
  // Android has no number badge: the icon shows a dot while a notification is left in the shade.
  // So when a chat has been read in the app, its notifications are closed too (they open ?group=ID).
  async function clearRead(unread) {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (!reg || !reg.getNotifications) return;
      for (const n of await reg.getNotifications()) {
        const m = String(n.data?.url || '').match(/[?&]group=([^&#]+)/);
        if (m && !(Number(unread[decodeURIComponent(m[1])]) > 0)) n.close();
      }
    } catch (e) { /* ignore */ }
  }
  // A shared deck was opened: its notifications (build suggestions, shares: ?deck=CODE) go too.
  async function clearDeck(code) {
    if (!code) return;
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (!reg || !reg.getNotifications) return;
      for (const n of await reg.getNotifications()) {
        const m = String(n.data?.url || '').match(/[?&]deck=([^&#]+)/);
        if (m && decodeURIComponent(m[1]) === code) n.close();
      }
    } catch (e) { /* ignore */ }
  }
  window.TCGBadge = { set: setBadge, clearRead, clearDeck };

  function storedOn() { try { return localStorage.getItem(ENABLED_KEY) === '1'; } catch (e) { return false; } }
  function setStoredOn(on) { try { if (on) localStorage.setItem(ENABLED_KEY, '1'); else localStorage.removeItem(ENABLED_KEY); } catch (e) { /* ignore */ } }
  function b64ToBytes(s) {
    const pad = '='.repeat((4 - s.length % 4) % 4), raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  async function registration() { return navigator.serviceWorker.register('sw.js'); }
  async function currentSub() {
    if (!supported()) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }
  async function publicKey() {
    const cfg = window.TCG_SUPABASE;
    const res = await fetch(cfg.url + '/functions/v1/push', { method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.publishableKey }, body: JSON.stringify({ type: 'key' }) });
    if (!res.ok) throw new Error('通知の準備ができていません（サーバー側の設定待ち）。');
    const data = await res.json();
    if (!data.publicKey) throw new Error('通知の準備ができていません（サーバー側の設定待ち）。');
    return data.publicKey;
  }
  async function saveSub(sub) {
    const j = sub.toJSON(), c = await window.TCGCloud.client();
    const { error } = await c.rpc('save_push_subscription', { sub_endpoint: j.endpoint, sub_p256dh: j.keys.p256dh, sub_auth: j.keys.auth });
    if (error) throw error;
  }
  function friendly(e) {
    const t = String((e && e.message) || e || '');
    if (/schema cache|does not exist|PGRST202/i.test(t + (e && e.code))) return '通知の準備ができていません（データベースの初期設定待ち）。';
    if (/fetch|network/i.test(t)) return '通信できませんでした。電波のよい所で、もう一度お試しください。';
    return t || 'うまくいきませんでした。';
  }

  async function turnOn() {
    if (Notification.permission === 'denied') throw new Error('通知がブロックされています。設定で、このサイト（アプリ）の通知を許可してください。');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('通知が許可されませんでした。');
    const reg = await registration();
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(await publicKey()) });
    await saveSub(sub);
    setStoredOn(true);
  }
  async function turnOff() {
    const sub = await currentSub();
    if (sub) {
      try { const c = await window.TCGCloud.client(); await c.rpc('delete_push_subscription', { sub_endpoint: sub.endpoint }); } catch (e) { /* the server forgets it when the browser drops it */ }
      await sub.unsubscribe().catch(() => {});
    }
    setStoredOn(false);
  }
  // Before logging out: this device stops getting this person's notifications.
  async function beforeSignOut() {
    const sub = await currentSub().catch(() => null);
    if (!sub) return;
    try { const c = await window.TCGCloud.client(); await c.rpc('delete_push_subscription', { sub_endpoint: sub.endpoint }); } catch (e) { /* ignore */ }
  }
  // After logging in on a device that had notifications on: link it to the new login.
  async function relink() {
    if (!user || !storedOn() || !supported() || Notification.permission !== 'granted') return;
    try { const sub = await currentSub(); if (sub) await saveSub(sub); } catch (e) { /* tried again next time */ }
  }

  // ---------- account dialog section ----------
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  async function render(box) {
    box.replaceChildren();
    box.className = 'account-push';
    box.append(el('strong', '', '通知'));
    const state = el('p', 'account-sync-state'); state.setAttribute('role', 'status');
    const note = el('p', 'account-note');
    const row = el('div', 'account-sync-actions');
    box.append(state, note, row);
    const button = (text, onClick) => { const b = el('button', 'account-secondary', text); b.type = 'button'; b.addEventListener('click', onClick); row.append(b); return b; };
    note.textContent = 'チャットの新しいメッセージ（メンションされたときは、そのことがわかる通知になります）、あなたのデッキへの構築提案、フレンド申請（承認されたときも）、譲渡の連絡、共有したデッキに足りないカードの募集（あなたが持っているとき）が届いたときに、この端末に通知します。';
    if (inApp) { state.textContent = 'アプリの中のブラウザでは通知を受け取れません。'; note.textContent = 'Safari や Chrome でこのページを開いてから、通知をオンにしてください。'; return; }
    if (isIOS && !standalone()) {
      state.textContent = 'iPhone では、ホーム画面に追加したアプリから通知をオンにできます。';
      note.textContent = 'Safari の共有ボタン（□に↑）→「ホーム画面に追加」→ ホーム画面のアイコンから開いて、ここで「通知をオンにする」を押してください。ホーム画面のアプリでは、最初に一度ログインし直す必要があります。';
      return;
    }
    if (!supported()) { state.textContent = 'このブラウザは通知に対応していません。'; return; }
    if (Notification.permission === 'denied') { state.textContent = '通知がブロックされています。'; note.textContent = 'スマホやブラウザの設定で、このサイト（アプリ）の通知を許可してから、もう一度開いてください。'; return; }
    state.textContent = '確認しています…';
    let on = false;
    try {
      const sub = await currentSub();
      if (sub && Notification.permission === 'granted') {
        const c = await window.TCGCloud.client();
        const { data, error } = await c.rpc('has_push_subscription', { sub_endpoint: sub.endpoint });
        if (error) throw error;
        on = Boolean(data);
        if (!on && storedOn()) { await saveSub(sub); on = true; }
      }
    } catch (e) { state.textContent = friendly(e); }
    if (on) {
      state.textContent = 'この端末で通知を受け取っています。';
      button('通知をオフにする', async e => { if (busy) return; busy = true; e.currentTarget.disabled = true; try { await turnOff(); } catch (err) { /* ignore */ } busy = false; render(box); });
    } else {
      if (state.textContent === '確認しています…') state.textContent = 'この端末では通知を受け取っていません。';
      button('通知をオンにする', async e => {
        if (busy) return; busy = true; const b = e.currentTarget; b.disabled = true; state.textContent = '設定しています…';
        try { await turnOn(); busy = false; render(box); }
        catch (err) { busy = false; b.disabled = false; state.textContent = friendly(err); state.classList.add('is-error'); }
      });
    }
  }

  // ---------- opening what a notification points to ----------
  function openTarget(href) {
    let u; try { u = new URL(href, location.href); } catch (e) { return; }
    const group = u.searchParams.get('group'), deck = u.searchParams.get('deck');
    if (deck && window.TCGDeckShare) { window.TCGDeckShare.open(deck.toUpperCase()); return; }
    if (group) openGroupWhenReady(group);
    const trade = u.searchParams.get('trade');
    if (trade && window.TCGFriends) window.TCGFriends.openTrade(trade);
    const request = u.searchParams.get('request');
    if (request && window.TCGFriends) window.TCGFriends.openRequest(request);
    if (u.searchParams.get('friends') && window.TCGGroups) window.TCGGroups.showFriends();
  }
  function openGroupWhenReady(id) {
    const G = window.TCGGroups;
    const tryOpen = () => {
      const st = G && G.state();
      if (st && st.groups.some(g => g.id === id)) { G.open(id); return true; }
      return false;
    };
    if (tryOpen()) return;
    const onGroups = () => { if (tryOpen()) document.removeEventListener('tcg:groups', onGroups); };
    document.addEventListener('tcg:groups', onGroups);
    setTimeout(() => document.removeEventListener('tcg:groups', onGroups), 20000);
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'tcg-open') openTarget(e.data.url); });
  }
  function start() {
    const params = new URLSearchParams(location.search);
    const group = params.get('group');
    if (group && /^[0-9a-f-]{36}$/i.test(group)) {
      openGroupWhenReady(group);
      params.delete('group');
      history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
    }
    // keep the worker up to date on devices that use notifications
    if (storedOn() && supported()) registration().catch(() => {});
  }
  document.addEventListener('tcg:auth', e => {
    const next = e.detail && e.detail.user ? e.detail.user : null;
    const changed = (next && next.id) !== (user && user.id);
    user = next;
    if (changed && user) relink();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.TCGPush = { render, beforeSignOut, turnOn, turnOff, openTarget };
})();
