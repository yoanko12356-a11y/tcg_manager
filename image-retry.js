/* Card pictures come one by one from the official site, which sometimes drops a few when many are
   asked for at once. A picture that failed is asked for again a little later (up to RETRIES times);
   only then do the screen's own error handlers run. A picture that still failed shows the card back,
   and tapping it tries again. While loading, the card back is shown behind it (see style.css). */
(function () {
  'use strict';
  const RETRIES = 3, WAIT = [800, 2500, 6000];
  const isCard = src => /dm\.takaratomy\.co\.jp/.test(src || '');
  const plain = src => (src || '').replace(/([?&])tcgretry=\d+$/, '').replace(/[?&]$/, '');
  const withTry = (src, n) => src + (src.includes('?') ? '&' : '?') + 'tcgretry=' + n;

  function retry(img, n) {
    const src = img.dataset.cardSrc;
    img.classList.remove('img-failed', 'img-ready');
    img.dataset.tries = String(n);
    img.loading = 'eager'; // it was already in view once
    img.src = n ? withTry(src, n) : src;
  }

  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const src = img.getAttribute('src');
    if (!isCard(src)) return;
    const base = plain(src);
    if (img.dataset.cardSrc !== base) { img.dataset.cardSrc = base; img.dataset.tries = '0'; }
    const tries = Number(img.dataset.tries || 0);
    if (tries < RETRIES) {
      e.stopImmediatePropagation(); // the screen's own handler waits until the last try
      setTimeout(() => { if (img.isConnected && plain(img.getAttribute('src')) === base) retry(img, tries + 1); }, WAIT[tries]);
      return;
    }
    img.classList.add('img-failed'); // shows the card back; tap to try again
    img.src = 'images/card-back.jpg'; // the screen's own handler may still swap in another picture
  }, true);

  document.addEventListener('load', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !isCard(img.getAttribute('src'))) return;
    img.classList.add('img-ready'); img.classList.remove('img-failed', 'deck-image-missing');
  }, true);

  // Tapping a picture that failed asks for it again instead of opening the card.
  function tapped(e) {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.cardSrc) return;
    if (!img.classList.contains('img-failed') && !img.classList.contains('deck-image-missing')) return;
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'click') { img.classList.remove('deck-image-missing'); retry(img, 1); }
  }
  document.addEventListener('click', tapped, true);
  document.addEventListener('pointerdown', tapped, true);

  window.TCGImageRetry = { retry, plain };
})();
