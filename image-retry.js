/* Card pictures come one by one from the official site, which sometimes turns some down.
   While a picture loads, and when it failed, a stand-in card drawn from the card data is shown
   (proxy-card.js; the card back if the card is not known). A failed one is tried again on its own a couple of times.
   Pulling the screen down from the very top also asks again for every card picture that failed or has not arrived yet. */
(function () {
  'use strict';
  const BACK = 'images/card-back.jpg', PULL = 70;
  const isCard = src => /dm\.takaratomy\.co\.jp/.test(src || '') || !!window.TCGImageMirror?.isMirror(src);
  const plain = src => (src || '').replace(/([?&])tcgretry=\d+$/, '').replace(/[?&]$/, '');
  let round = 0;

  // A picture that failed shows the card back, then is asked for again on its own (WAIT.length times).
  // Only after the last try do the screen's own error handlers run.
  const WAIT = [1500, 5000];
  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const src = img.getAttribute('src');
    if (!isCard(src)) return;
    const base = plain(src);
    if (img.dataset.cardSrc !== base) { img.dataset.cardSrc = base; img.dataset.tries = '0'; }
    const tries = Number(img.dataset.tries || 0);
    img.classList.add('img-failed');
    img.style.background = '';
    img.src = proxy(base) || BACK; // the screen's own handler may still swap in another picture
    if (tries < WAIT.length) {
      e.stopImmediatePropagation();
      img.dataset.tries = String(tries + 1);
      setTimeout(() => {
        if (img.isConnected && img.dataset.cardSrc === base && img.classList.contains('img-failed')) load(img, base);
      }, WAIT[tries]);
    }
  }, true);

  document.addEventListener('load', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !isCard(img.getAttribute('src'))) return;
    img.classList.add('img-ready'); img.classList.remove('img-failed', 'deck-image-missing');
    img.style.background = '';
  }, true);

  const proxy = src => (window.TCGProxyCard ? window.TCGProxyCard.forImage(window.TCGImageMirror ? window.TCGImageMirror.official(src) : src) : '');
  // While a card picture loads, the stand-in card shows behind it (the picture covers it once it arrives).
  function behind(img) {
    const src = img.getAttribute('src');
    if (!isCard(src) || (img.complete && img.naturalWidth) || img.style.backgroundImage) return;
    const url = proxy(plain(src));
    if (url) img.style.background = `url("${url}") center / contain no-repeat`;
  }
  new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(node => {
    if (!(node instanceof Element)) return;
    if (node.tagName === 'IMG') behind(node); else node.querySelectorAll('img').forEach(behind);
  }))).observe(document.documentElement, { childList: true, subtree: true });

  function load(img, base) {
    img.classList.remove('img-failed', 'deck-image-missing', 'img-ready');
    const url = proxy(base); if (url) img.style.background = `url("${url}") center / contain no-repeat`;
    img.src = base + (base.includes('?') ? '&' : '?') + 'tcgretry=' + (++round); // a fresh request, not the failed one again
  }

  // Asks again for every card picture that failed or is still on its way. Returns how many.
  function reloadAll() {
    let n = 0;
    for (const img of document.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      const failed = img.dataset.cardSrc && (img.classList.contains('img-failed') || img.classList.contains('deck-image-missing'));
      const waiting = isCard(src) && !(img.complete && img.naturalWidth);
      if (!failed && !waiting) continue;
      const base = failed ? img.dataset.cardSrc : plain(src);
      img.dataset.cardSrc = base; img.dataset.tries = '0';
      load(img, base);
      n++;
    }
    return n;
  }

  // Pull to reload (touch screens): start at the very top of whatever is being scrolled, drag down.
  const tip = document.createElement('div');
  tip.className = 'pull-reload';
  tip.setAttribute('aria-hidden', 'true');
  let startY = null, pulled = 0;
  function atTop(el) {
    if ((document.scrollingElement || document.documentElement).scrollTop > 0) return false;
    for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.scrollTop > 0) return false;
      if (el.matches && el.matches('.modal, dialog, [role="dialog"]')) return false; // not inside pop-ups
    }
    return true;
  }
  function show(text, dy) {
    if (!tip.isConnected) document.body.appendChild(tip);
    tip.textContent = text;
    tip.style.transform = `translate(-50%, ${Math.min(dy, PULL * 1.4) - 50}px)`;
    tip.classList.add('on');
  }
  function hide(delay) { setTimeout(() => tip.classList.remove('on'), delay || 0); }

  document.addEventListener('touchstart', e => {
    startY = e.touches.length === 1 && atTop(e.target) ? e.touches[0].clientY : null;
    pulled = 0;
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (startY === null) return;
    // a long press on a card (sliding it up / down) or a drag is not a pull
    if (e.defaultPrevented || document.querySelector('.is-swipe-held, .deck-touch-dragging')) { startY = null; hide(); return; }
    pulled = e.touches[0].clientY - startY;
    if (pulled < 15) { hide(); return; }
    show(pulled >= PULL ? '↻ 離して画像を再読み込み' : '↓ 引っぱって画像を再読み込み', pulled);
  }, { passive: true });
  document.addEventListener('touchend', () => {
    if (startY === null) return;
    startY = null;
    if (pulled >= PULL) {
      const n = reloadAll();
      show(n ? `↻ ${n}枚を読み込み直し中` : '✓ 画像は全部読み込めてるよ', PULL);
      hide(1400);
    } else hide();
  }, { passive: true });
  document.addEventListener('touchcancel', () => { startY = null; hide(); }, { passive: true });

  window.TCGImageRetry = { reloadAll, plain };
})();
