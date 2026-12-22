/* Card pictures from our own copy (image-config.js) instead of the official site:
   lists use the small WebP copy (thumb/<name>.webp), the card detail and zoom use the full one (full/<name>).
   Every card picture put on the page – or given a new src – is pointed at the copy. If the copy fails,
   that picture goes back to the official site (and image-retry.js takes over from there). */
(function () {
  'use strict';
  const BASE = String(window.TCG_IMAGE_BASE || '').replace(/\/+$/, '');
  const OFFICIAL = 'https://dm.takaratomy.co.jp/wp-content/card/cardimage/';
  const BIG = '#modal-card-img, #deck-dialog-image, #zoomed-card-img';
  const officialRe = /^https:\/\/dm\.takaratomy\.co\.jp\/wp-content\/card\/cardimage\/([^/?#]+)$/;
  const isMirror = src => !!BASE && String(src || '').startsWith(BASE + '/');

  function mirrored(src, big) {
    const m = officialRe.exec(String(src || ''));
    if (!m) return '';
    return big ? `${BASE}/full/${m[1]}` : `${BASE}/thumb/${m[1].replace(/\.\w+$/, '.webp')}`;
  }
  // The official address of a picture (from a copy's address; others are returned as they are).
  function official(src) {
    const s = String(src || '');
    if (!isMirror(s)) return s;
    const m = /\/(?:full|thumb)\/([^/?#]+)$/.exec(s);
    if (!m) return s;
    const name = m[1];
    if (/\/thumb\//.test(s)) return OFFICIAL + name.replace(/\.webp$/, '.' + extOf(name));
    return OFFICIAL + name;
  }
  // The original file type of a thumb (most are .jpg; a few cards are .png).
  const exts = new Map();
  function extOf(webpName) {
    if (!exts.size && typeof allCards !== 'undefined') for (const c of allCards) {
      const m = officialRe.exec(c.image_url || ''); if (m) exts.set(m[1].replace(/\.\w+$/, '.webp'), m[1].split('.').pop());
    }
    return exts.get(webpName) || 'jpg';
  }

  function point(img) {
    if (!BASE || img.dataset.mirrorFailed) return;
    const src = img.getAttribute('src');
    const to = mirrored(src, img.matches(BIG));
    if (to && to !== src) img.setAttribute('src', to);
  }
  if (BASE) {
    new MutationObserver(records => records.forEach(r => {
      if (r.type === 'attributes') { if (r.target.tagName === 'IMG') point(r.target); return; }
      r.addedNodes.forEach(node => {
        if (!(node instanceof Element)) return;
        if (node.tagName === 'IMG') point(node); else node.querySelectorAll('img').forEach(point);
      });
    })).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

    // A copy that is missing or broken: use the official picture for this one.
    document.addEventListener('error', e => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !isMirror(img.getAttribute('src'))) return;
      e.stopImmediatePropagation();
      img.dataset.mirrorFailed = '1';
      img.src = official(img.getAttribute('src'));
    }, true);
  }

  window.TCGImageMirror = { enabled: !!BASE, mirrored, official, isMirror, extOf };
})();
