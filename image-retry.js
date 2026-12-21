/* Card pictures come one by one from the official site, which sometimes turns some down.
   A picture that failed shows the card back (style.css). Pulling the screen down from the very top
   asks again for every card picture that failed or has not arrived yet. */
(function () {
  'use strict';
  const BACK = 'images/card-back.jpg', PULL = 70;
  const isCard = src => /dm\.takaratomy\.co\.jp/.test(src || '');
  const plain = src => (src || '').replace(/([?&])tcgretry=\d+$/, '').replace(/[?&]$/, '');
  let round = 0;

  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const src = img.getAttribute('src');
    if (!isCard(src)) return;
    img.dataset.cardSrc = plain(src);
    img.classList.add('img-failed');
    img.src = BACK; // the screen's own handler may still swap in another picture
  }, true);

  document.addEventListener('load', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !isCard(img.getAttribute('src'))) return;
    img.classList.add('img-ready'); img.classList.remove('img-failed', 'deck-image-missing');
  }, true);

  // Asks again for every card picture that failed or is still on its way. Returns how many.
  function reloadAll() {
    round++;
    let n = 0;
    for (const img of document.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      const failed = img.dataset.cardSrc && (img.classList.contains('img-failed') || img.classList.contains('deck-image-missing'));
      const waiting = isCard(src) && !(img.complete && img.naturalWidth);
      if (!failed && !waiting) continue;
      const base = failed ? img.dataset.cardSrc : plain(src);
      img.dataset.cardSrc = base;
      img.classList.remove('img-failed', 'deck-image-missing', 'img-ready');
      img.src = base + (base.includes('?') ? '&' : '?') + 'tcgretry=' + round; // a fresh request, not the failed one again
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
