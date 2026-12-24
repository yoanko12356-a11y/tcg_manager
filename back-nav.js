/* スマホ（Android）の「戻る」：アプリを閉じずに、ひとつ前に戻る。
   開いているものを上から1つ閉じる（説明 → 拡大画像 → ダイアログ → カード詳細 → 絞り込み → ドロワー →
   トーク・デッキ編集の中 → 前の画面）。何もなければ普段どおり戻る（アプリを閉じる）。
   しくみ：深い所にいる間は履歴に1つ「しおり」を積んでおき、戻るで消えたら上のどれかを閉じて積み直す。 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const visible = el => Boolean(el && el.isConnected && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const views = []; // screens visited, newest last
  let current = 'home', guard = false, leaving = false, restoring = false;

  function shown(id, cls) { const el = $(id); return el && el.classList.contains(cls) ? el : null; }
  function backButton() {
    // the 〈 back buttons of a chat room / the deck editor / anything else that says 戻る
    const list = document.querySelectorAll('.group-back, #deck-back, [data-back-nav], button[aria-label*="戻る"]');
    for (const b of list) if (visible(b) && !b.disabled && !b.closest('dialog:not([open])')) return b;
    return null;
  }
  // One step back. Returns true when something was closed or left.
  function step() {
    if (document.querySelector('.kw-pop')) { window.TCGKeywords?.close(); return true; }
    const zoom = shown('image-zoom-modal', 'active'); if (zoom) { zoom.classList.remove('active'); return true; }
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    if (dialogs.length) {
      const d = dialogs[dialogs.length - 1], ev = new Event('cancel', { cancelable: true });
      if (d.dispatchEvent(ev)) d.close();
      return true;
    }
    const modal = shown('card-modal', 'active'); if (modal) { modal.classList.remove('active'); return true; }
    for (const [pop, back] of [['options-popup', 'options-backdrop'], ['drawer-options-popup', 'drawer-options-backdrop']]) {
      if (shown(pop, 'show')) { $(pop).classList.remove('show'); $(back)?.classList.remove('show'); return true; }
    }
    if (shown('search-drawer', 'show')) { ($('search-drawer-close') || $('search-drawer-backdrop'))?.click(); $('search-drawer')?.classList.remove('show'); return true; }
    const b = backButton(); if (b) { b.click(); return true; }
    if (current !== 'home') {
      let prev = views.pop();
      while (prev === current) prev = views.pop();
      restoring = true;
      try { window.switchView(prev || 'home'); } finally { restoring = false; }
      return true;
    }
    return false;
  }
  // Is there anything the back button would close or leave?
  function deep() {
    return Boolean(document.querySelector('.kw-pop, dialog[open], #card-modal.active, #image-zoom-modal.active, #options-popup.show, #drawer-options-popup.show, #search-drawer.show')
      || backButton() || current !== 'home');
  }
  let queued = false;
  function later() { if (queued) return; queued = true; setTimeout(() => { queued = false; sync(); }, 80); }
  function sync() {
    if (leaving) return;
    if (deep() && !guard) { history.pushState({ tcgBack: true }, ''); guard = true; }
  }
  window.addEventListener('popstate', () => {
    if (!guard) return; // a page of our own history (?deck= etc.), not the guard
    guard = false;
    if (step()) { later(); return; }
    // nothing to close: leave as usual
    leaving = true; history.back(); setTimeout(() => { leaving = false; }, 800);
  });
  // keep track of screens
  function wrap() {
    const orig = window.switchView; if (typeof orig !== 'function' || orig.tcgBackWrapped) return;
    const wrapped = function (name) {
      const before = current, r = orig.apply(this, arguments);
      const now = document.body.classList; // switchView may refuse (unsaved deck): check the screen it shows
      const mode = ['home', 'search', 'collection', 'favorite', 'market', 'group', 'deck'].find(m => now.contains(m + '-mode')) || name;
      if (mode !== before) { if (!restoring) views.push(before); if (views.length > 30) views.shift(); current = mode; }
      later();
      return r;
    };
    wrapped.tcgBackWrapped = true;
    window.switchView = wrapped;
  }
  wrap(); document.addEventListener('DOMContentLoaded', wrap);
  // something may have opened after any tap or key
  ['click', 'keyup', 'touchend'].forEach(t => document.addEventListener(t, later, true));
  new MutationObserver(later).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open', 'class'] });
  window.TCGBackNav = { step, deep };
})();
