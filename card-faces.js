/* Flip double-sided cards (サイキック, ドラグハート, 禁断 etc.) in the card detail views.
   The official images use "...a.jpg" for the front and "...b.jpg", "...c.jpg" for further sides.
   Twinpact cards also end in "a.jpg" but have no back, so a side is shown only if its image loads.
   3D龍解 (three faces, two printed sides): when no third image exists, the third face is the
   back turned 180°, which is how the creature side is read on the physical card. */
(function () {
  'use strict';
  const probes = new Map();
  const LETTERS = ['a', 'b', 'c', 'd'];

  function probe(src) {
    src = (window.TCGImageMirror && window.TCGImageMirror.mirrored(src, false)) || src; // our copy, when there is one
    if (!probes.has(src)) {
      probes.set(src, new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth > 0);
        img.onerror = () => resolve(false);
        img.src = src;
      }));
    }
    return probes.get(src);
  }
  function faceTypes(card) {
    const t = card && card.card_type;
    return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
  }

  // True for cards with a printed back (サイキック, ドラグハート, 禁断, 零龍). Twinpacts have two faces on one side.
  const BACKED = /サイキック|ドラグハート|禁断|零龍/;
  function isDouble(card) { const t = faceTypes(card); return t.length > 1 && t.some(x => BACKED.test(x)); }
  // Image for one face, for lists. A third face is the back read upside down, so it uses the back image.
  function faceImage(card, index) {
    const front = card && (card.image_url || card.image || card.img || '');
    if (!index) return front;
    return String(front).replace(/a(\.(?:jpg|jpeg|png|webp)(?:\?.*)?)$/i, (index % 4 === 3 ? 'a' : 'b') + '$1');
  }

  // Resolves the list of views: [{ src, rotate, label }]
  async function views(card) {
    const front = card && (card.image_url || card.image || card.img || '');
    const m = String(front).match(/^(.*)a(\.(?:jpg|jpeg|png|webp))(\?.*)?$/i);
    const types = faceTypes(card);
    if (!m) return [{ src: front, rotate: false, label: types[0] || '' }];
    const at = letter => `${m[1]}${letter}${m[2]}${m[3] || ''}`;
    const wanted = Math.min(Math.max(types.length, 2), LETTERS.length);
    const list = [{ src: front, rotate: false, label: types[0] || '表' }];
    for (let i = 1; i < wanted; i++) {
      if (!(await probe(at(LETTERS[i])))) break;
      list.push({ src: at(LETTERS[i]), rotate: false, label: types[i] || '裏' });
    }
    // More faces than printed sides (3D龍解 etc.): read the last side upside down.
    // e.g. 3 faces, 2 sides → [a, b, b turned]; 4 faces → [a, b, b turned, a turned]
    if (list.length >= 2) {
      const printed = list.slice();
      for (let i = printed.length; i < types.length; i++) {
        const base = printed[printed.length - 1 - (i - printed.length)] || printed[0];
        list.push({ src: base.src, rotate: true, label: `${types[i]}（逆さに読む面）` });
      }
    }
    return list;
  }

  // opts.start: face to open with. opts.onFace(index): called when the shown face changes
  // (null = the card turned out to have one side only, so show everything together).
  function attach(img, card, opts = {}) {
    if (!img) return;
    const state = img._cardFaces || (img._cardFaces = { token: 0 });
    state.token++;
    const token = state.token;
    state.views = null; state.index = 0; state.onFace = opts.onFace || null;
    const double = isDouble(card), start = double ? Math.max(0, opts.start || 0) : 0;
    if (double && state.onFace) state.onFace(start);
    img.classList.remove('is-flipping');
    img.style.setProperty('--face-rotate', '0deg');
    img.dataset.faceRotated = '0';
    let bar = img.nextElementSibling;
    if (!bar || !bar.classList.contains('card-flip-bar')) {
      bar = document.createElement('div');
      bar.className = 'card-flip-bar';
      bar.hidden = true;
      img.insertAdjacentElement('afterend', bar);
      bindGestures(img);
    }
    bar.hidden = true; bar.replaceChildren();
    views(card).then(list => {
      if (state.token !== token) return;
      if (list.length < 2) { if (double && state.onFace) state.onFace(null); return; }
      state.views = list;
      img.classList.add('card-flippable');
      renderBar(img, bar);
      if (start && list[start]) show(img, start, true); else if (double && start && state.onFace) state.onFace(0);
    });
  }

  function renderBar(img, bar) {
    const state = img._cardFaces, list = state.views;
    bar.replaceChildren();
    const prev = document.createElement('button');
    prev.type = 'button'; prev.className = 'card-flip-btn'; prev.textContent = '‹';
    prev.setAttribute('aria-label', '前の面');
    prev.addEventListener('click', () => show(img, state.index - 1));
    const next = document.createElement('button');
    next.type = 'button'; next.className = 'card-flip-btn'; next.textContent = '›';
    next.setAttribute('aria-label', '次の面（裏返す）');
    next.addEventListener('click', () => show(img, state.index + 1));
    const info = document.createElement('span');
    info.className = 'card-flip-info';
    info.setAttribute('aria-live', 'polite');
    info.textContent = `${state.index + 1}/${list.length} ${list[state.index].label}`;
    const hint = document.createElement('span');
    hint.className = 'card-flip-hint';
    hint.textContent = 'スワイプで裏返す';
    const row = document.createElement('div');
    row.className = 'card-flip-row';
    row.append(prev, info, next);
    bar.append(row, hint);
    bar.hidden = false;
  }

  function isDoubleViews(state) { return state.views && state.views.length > 1; }
  function show(img, index, instant) {
    const state = img._cardFaces;
    if (!state || !state.views) return;
    const n = state.views.length;
    state.index = ((index % n) + n) % n;
    const view = state.views[state.index];
    const token = state.token;
    if (!instant) img.classList.add('is-flipping');
    setTimeout(() => {
      if (state.token !== token) return; // another card was opened meanwhile
      img.src = view.src;
      img.style.setProperty('--face-rotate', view.rotate ? '180deg' : '0deg');
      img.dataset.faceRotated = view.rotate ? '1' : '0';
      img.classList.remove('is-flipping');
    }, instant ? 0 : 140);
    if (state.onFace && isDoubleViews(state)) state.onFace(state.index);
    const bar = img.nextElementSibling;
    if (bar && bar.classList.contains('card-flip-bar')) renderBar(img, bar);
  }

  function bindGestures(img) {
    let start = null;
    img.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY }; });
    img.addEventListener('pointerup', e => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      start = null;
      const state = img._cardFaces;
      if (!state || !state.views || Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      state.suppressClick = true;
      show(img, state.index + (dx < 0 ? 1 : -1));
    });
    img.addEventListener('pointercancel', () => { start = null; });
    // A swipe must not also count as a click (which zooms the image).
    img.addEventListener('click', e => {
      const state = img._cardFaces;
      if (state && state.suppressClick) { state.suppressClick = false; e.stopImmediatePropagation(); e.preventDefault(); }
    }, true);
  }

  window.TCGCardFaces = { attach, show, views, isDouble, faceImage };
})();
