/* Home: personal summary built from local data only (decks, collection, wishlist).
   Community items (group chat, proposals, trades) arrive with Stage 2+. Read-only: nothing here writes storage. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const DECK_LIMIT = 8, WANTED_LIMIT = 12;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function img(src, alt) {
    const node = el('img');
    node.alt = alt; node.loading = 'lazy'; node.draggable = false;
    if (src) node.src = src; else node.classList.add('is-missing');
    node.addEventListener('error', () => { node.removeAttribute('src'); node.classList.add('is-missing'); }, { once: true });
    return node;
  }
  function readDecks() {
    const C = window.TCGDeckCore;
    if (!C) return { decks: [], error: '' };
    try { return { decks: C.read(localStorage), error: '' }; }
    catch (e) { return { decks: [], error: 'デッキの保存データを読み込めません。' }; }
  }
  // Things the user may want to finish: card count, and more than 4 copies of one name.
  function deckIssues(deck) {
    const C = window.TCGDeckCore, s = C.status(deck), issues = [];
    if (s.count < 40) issues.push(`あと${40 - s.count}枚`);
    if (s.count > 40) issues.push(`${s.count - 40}枚超過`);
    const byName = new Map();
    deck.cards.forEach(c => { const t = C.title(deck.cardSnapshots[c.cardKey] || {}); byName.set(t, (byName.get(t) || 0) + 1); });
    if ([...byName.values()].some(n => n > 4)) issues.push('同名5枚以上');
    const candidates = C.candidates(deck).length;
    return { count: s.count, issues, candidates };
  }

  function renderDecks() {
    const row = $('home-deck-row'); if (!row) return 0;
    row.replaceChildren();
    const C = window.TCGDeckCore, { decks, error } = readDecks();
    const create = el('button', 'home-deck home-deck-new');
    create.type = 'button';
    create.append(el('span', 'home-deck-plus', '＋'), el('span', 'home-deck-name', '新しいデッキ'));
    create.addEventListener('click', () => window.TCGDeckUI?.createDeck());
    create.disabled = Boolean(error);
    row.append(create);
    if (error) { row.append(el('p', 'home-empty', error)); return 0; }
    if (!decks.length) { row.append(el('p', 'home-empty', 'まだデッキがありません。カード画像を並べて40枚のデッキを作れます。')); return 0; }
    decks.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, DECK_LIMIT).forEach(deck => {
      const tile = el('button', 'home-deck');
      tile.type = 'button';
      tile.setAttribute('aria-label', `${deck.name}を編集`);
      const cover = C.cover(deck), art = el('span', 'home-deck-art');
      if (cover) art.append(img(cover.image_url, ''));
      else art.append(el('span', 'home-deck-plus', '＋'));
      const info = deckIssues(deck);
      const meta = el('span', 'home-deck-meta', `${info.count}/40枚`);
      const name = el('span', 'home-deck-name', deck.name);
      tile.append(art, name, meta);
      if (info.issues.length) tile.append(el('span', 'home-deck-todo', info.issues.join('・')));
      else tile.append(el('span', 'home-deck-done', '40枚そろっています'));
      if (info.candidates) tile.append(el('span', 'home-deck-cand', `採用候補 ${info.candidates}枚`));
      tile.addEventListener('click', () => window.TCGDeckUI?.openDeck(deck.id));
      row.append(tile);
    });
    return decks.length;
  }

  function sum(store) { return Object.values(store || {}).reduce((n, v) => n + (Number(v) > 0 ? Number(v) : 0), 0); }
  function kinds(store) { return Object.values(store || {}).filter(v => Number(v) > 0).length; }

  function renderCollection(deckCount) {
    const owned = typeof userCollection !== 'undefined' ? userCollection : {};
    const wanted = typeof userFavorite !== 'undefined' ? userFavorite : {};
    if ($('home-owned-count')) $('home-owned-count').textContent = `${kinds(owned)}種 ${sum(owned)}枚`;
    if ($('home-wanted-count')) $('home-wanted-count').textContent = `${kinds(wanted)}種 ${sum(wanted)}枚`;
    if ($('home-deck-count')) $('home-deck-count').textContent = `${deckCount}個`;
    const row = $('home-wanted-row'); if (!row) return;
    row.replaceChildren();
    const names = Object.keys(wanted).filter(n => Number(wanted[n]) > 0);
    if (!names.length) { row.append(el('p', 'home-empty', 'カード詳細の「ほしいもの」に追加すると、ここに並びます。')); return; }
    const cards = typeof allCards !== 'undefined' ? allCards : [];
    const byName = new Map(cards.map(c => [c.name, c]));
    names.slice(0, WANTED_LIMIT).forEach(n => {
      const card = byName.get(n);
      const tile = el('button', 'home-card');
      tile.type = 'button';
      tile.title = n;
      const art = el('span', 'home-card-art');
      art.append(img(card && (card.image_url || card.image || card.img), ''));
      if (Number(wanted[n]) > 1) art.append(el('span', 'home-card-qty', `×${wanted[n]}`));
      tile.append(art, el('span', 'home-card-name', n.split(/[(（]/)[0].trim()));
      tile.addEventListener('click', () => {
        if (card && typeof openCardModal === 'function') {
          openCardModal({ image: card.image_url || card.image || card.img || '', name: card.name, code: card.product_code || '', price: '¥—', cardData: card });
        } else if (typeof switchView === 'function') switchView('favorite');
      });
      row.append(tile);
    });
    if (names.length > WANTED_LIMIT) {
      const more = el('button', 'home-card home-card-more', `ほか${names.length - WANTED_LIMIT}種 ›`);
      more.type = 'button';
      more.addEventListener('click', () => switchView('favorite'));
      row.append(more);
    }
  }

  function render() { renderCollection(renderDecks()); }

  window.TCGHome = { render };
  document.addEventListener('tcg:cards-loaded', render);
  document.addEventListener('tcg:data-synced', () => { if (document.body.classList.contains('home-mode')) render(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();
})();
