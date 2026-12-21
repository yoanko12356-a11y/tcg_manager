/* Card pictures come one by one from the official site, which turns some down when many are asked
   for at once. So they are loaded through a small queue:
   - a card picture put on the page waits (showing the card back) until it is on screen or close to it,
   - at most ACTIVE pictures are loaded at a time, the ones on screen first, from the top down,
   - a picture that failed waits a little and goes back into the queue (up to RETRIES times);
     only then do the screen's own error handlers run, and it shows the card back – tap it to try again.
   Pictures whose src is changed later (turning a twin card over, the detail view) load at once. */
(function () {
  'use strict';
  const ACTIVE = 5, RETRIES = 3, WAIT = [600, 2000, 5000], STUCK = 20000;
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const BACK = 'images/card-back.jpg';
  const isCard = src => /dm\.takaratomy\.co\.jp/.test(src || '');
  const plain = src => (src || '').replace(/([?&])tcgretry=\d+$/, '').replace(/[?&]$/, '');
  const withTry = (src, n) => n ? src + (src.includes('?') ? '&' : '?') + 'tcgretry=' + n : src;

  const near = new Set();      // waiting pictures on screen or close to it
  const loading = new Map();   // picture → timer that frees its place if it never answers
  const seen = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) near.add(e.target); else near.delete(e.target); });
    pump();
  }, { rootMargin: '250px 0px' });

  function wait(img, src) {
    img.dataset.cardSrc = plain(src);
    img.classList.add('img-queued'); img.classList.remove('img-ready');
    img.src = BLANK; // stops the request the browser may have started; no broken-picture mark
    if (seen) seen.observe(img); else start(img);
  }
  function start(img) {
    near.delete(img); if (seen) seen.unobserve(img);
    img.classList.remove('img-queued', 'img-failed');
    img.loading = 'eager'; img.decoding = 'async';
    loading.set(img, setTimeout(() => done(img), STUCK));
    img.src = withTry(img.dataset.cardSrc, Number(img.dataset.tries || 0));
  }
  function done(img) {
    if (!loading.has(img)) return;
    clearTimeout(loading.get(img)); loading.delete(img); pump();
  }
  function pump() {
    for (const img of [...near]) if (!img.isConnected) { near.delete(img); seen && seen.unobserve(img); }
    for (const img of [...loading.keys()]) // taken off the page or given another picture: its request is dropped
      if (!img.isConnected || plain(img.getAttribute('src')) !== img.dataset.cardSrc) { clearTimeout(loading.get(img)); loading.delete(img); }
    if (loading.size >= ACTIVE || !near.size) return;
    const h = innerHeight, rank = img => { const r = img.getBoundingClientRect(); return (r.bottom > 0 && r.top < h ? 0 : 1e6) + r.top + r.left / 1e4; };
    const next = [...near].sort((a, b) => rank(a) - rank(b)); // on screen first, top down
    for (const img of next) { if (loading.size >= ACTIVE) break; start(img); }
  }
  let pending = 0;
  const repump = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; pump(); }); };
  addEventListener('scroll', repump, { capture: true, passive: true });

  // New card pictures on the page join the queue (ones already loaded, e.g. kept by keep-images.js, do not).
  function added(node) {
    if (!(node instanceof Element)) return;
    const list = node.tagName === 'IMG' ? [node] : node.querySelectorAll('img');
    for (const img of list) {
      const src = img.getAttribute('src');
      if (isCard(src) && !(img.complete && img.naturalWidth) && !loading.has(img)) wait(img, src);
    }
  }
  new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(added)))
    .observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const src = img.getAttribute('src');
    if (!isCard(src)) return;
    done(img);
    const base = plain(src);
    if (img.dataset.cardSrc !== base) { img.dataset.cardSrc = base; img.dataset.tries = '0'; }
    const tries = Number(img.dataset.tries || 0);
    if (tries < RETRIES) {
      e.stopImmediatePropagation(); // the screen's own handler waits until the last try
      img.dataset.tries = String(tries + 1);
      img.classList.add('img-queued'); img.src = BLANK;
      setTimeout(() => { if (img.isConnected && img.dataset.cardSrc === base && img.getAttribute('src') === BLANK) { if (seen) seen.observe(img); else start(img); } }, WAIT[tries]);
      return;
    }
    img.classList.remove('img-queued'); img.classList.add('img-failed');
    img.src = BACK; // the screen's own handler may still swap in another picture
  }, true);

  document.addEventListener('load', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !isCard(img.getAttribute('src'))) return;
    done(img);
    img.classList.add('img-ready'); img.classList.remove('img-failed', 'img-queued', 'deck-image-missing');
  }, true);

  // Tapping a picture that failed asks for it again instead of opening the card.
  function tapped(e) {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.cardSrc) return;
    if (!img.classList.contains('img-failed') && !img.classList.contains('deck-image-missing')) return;
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'click') { img.classList.remove('deck-image-missing'); img.dataset.tries = '1'; start(img); }
  }
  document.addEventListener('click', tapped, true);
  document.addEventListener('pointerdown', tapped, true);

  window.TCGImageRetry = { plain, pump };
})();
