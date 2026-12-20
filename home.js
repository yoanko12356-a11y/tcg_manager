/* Home: my groups (with unread chat counts), decks, collection and wishlist.
   Read-only: nothing here writes storage. */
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
  // Things the user may want to finish: card count, and anything the deck rules do not allow.
  function deckIssues(deck) {
    const C = window.TCGDeckCore, s = C.status(deck), issues = [];
    if (s.count < s.max) issues.push(`あと${s.max - s.count}枚`);
    if (s.excess) issues.push(`${s.excess}枚超過`);
    issues.push(...C.ruleIssues(deck));
    return { count: s.count, max: s.max, issues };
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
      const meta = el('span', 'home-deck-meta', `${info.count}/${info.max}枚`);
      const name = el('span', 'home-deck-name', deck.name);
      tile.append(art, name, meta);
      if (info.issues.length) tile.append(el('span', 'home-deck-todo', info.issues.join('・')));
      else tile.append(el('span', 'home-deck-done', `${info.max}枚そろっています`));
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

  function drawGroups() {
    const box = $('home-group-list'); if (!box) return;
    box.replaceChildren();
    const G = window.TCGGroups, st = G ? G.state() : null;
    if (!st || !st.authKnown) { box.append(el('p', 'home-empty', '読み込み中…')); return; }
    if (!st.user) {
      box.append(el('p', 'home-empty', 'ログインすると、友達とグループを作ってチャットできます。カードを添付して相談もできます。'));
      const login = el('button', 'home-group-action', 'Googleでログイン'); login.type = 'button';
      login.addEventListener('click', () => window.TCGAccount?.open());
      box.append(login);
      return;
    }
    if (st.loadError) { box.append(el('p', 'home-empty', st.loadError)); return; }
    if (!st.groups.length) {
      box.append(el('p', 'home-empty', st.loading ? '読み込み中…' : 'まだグループがありません。グループを作って、招待リンクを友達に送ってみましょう。'));
      if (!st.loading) { const make = el('button', 'home-group-action', '＋ グループを作る'); make.type = 'button'; make.addEventListener('click', () => G.create()); box.append(make); }
      return;
    }
    byLatest(st.groups).slice(0, 4).forEach(g => box.append(talkRow(g, () => G.open(g.id))));
  }
  // Groups and friends' one-to-one chats in one list, newest message first, like a messenger app.
  // Used here and on the talk screen (groups.js).
  const latest = id => (window.TCGChat && window.TCGChat.latestFor ? window.TCGChat.latestFor(id) : null);
  const unreadOf = id => (window.TCGChat ? window.TCGChat.unreadFor(id) : 0);
  function byLatest(list) {
    const when = g => { const m = latest(g.id); return m ? Date.parse(m.created_at) || 0 : 0; };
    return list.slice().sort((a, b) => when(b) - when(a) || (unreadOf(b.id) > 0) - (unreadOf(a.id) > 0));
  }
  function talkRow(g, onClick) {
    const G = window.TCGGroups, row = el('button', 'home-group'); row.type = 'button'; row.dataset.group = g.id;
    row.addEventListener('click', onClick);
    const n = unreadOf(g.id), m = latest(g.id), dm = g.kind === 'dm', active = g.members.filter(x => !x.left_at).length;
    // A friend has a round picture, a group a square one with the number of members after its name.
    if (G.icon) row.append(dm ? G.avatar(g.icon_url, g.name) : G.icon(g, 'home-group-icon'));
    const text = el('span', 'home-group-text'), head = el('span', 'home-group-head'), name = el('strong', 'home-group-name', g.name);
    head.append(name);
    if (!dm) head.append(el('span', 'home-group-size', `(${active})`));
    if (m) head.append(el('span', 'home-group-time', timeText(m.created_at)));
    const meta = el('span', 'home-group-meta' + (n ? ' is-unread' : '')), myId = G.state().user.id, mine = g.members.find(x => x.user_id === myId);
    if (n && m && !dm && !m.deleted_at && m.sender_id !== myId && mine && window.TCGMentions && window.TCGMentions.mentions(m.body, g.members.map(x => x.display_name), mine.display_name)) {
      meta.append(el('b', 'home-group-mention', '@あなた '));
    }
    meta.append(m ? preview(g, m, myId) : 'まだメッセージはありません');
    text.append(head, meta);
    row.append(text);
    if (n) row.append(el('span', 'group-unread', n > 99 ? '99+' : String(n)));
    return row;
  }
  function preview(g, m, myId) {
    const member = g.members.find(x => x.user_id === m.sender_id);
    if (g.kind === 'dm' && m.sender_id !== myId && !m.deleted_at) return previewText(m) || (m.cards ? `カードを${m.cards}枚送信しました` : 'メッセージ');
    const who = m.sender_id === myId ? 'あなた' : member ? member.display_name : '退会したメンバー';
    if (m.deleted_at) return `${who}：メッセージの送信が取り消されました`;
    const body = previewText(m);
    if (body) return `${who}：${body}`;
    return m.cards ? `${who}：カードを${m.cards}枚送信しました` : `${who}：メッセージ`;
  }
  // A shared deck or hand-over link reads as its message only (the URL is long and says nothing).
  function previewText(m) { return String(m.body || '').replace(/https?:\/\/\S*[?&](?:deck|trade)=[A-Za-z0-9-]+\S*/g, '').replace(/\s+/g, ' ').trim(); }
  function timeText(iso) {
    const d = new Date(iso); if (isNaN(d)) return '';
    const now = new Date(), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (diff === 1) return '昨日';
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }
  // Loaded pictures are kept when a part is drawn again, so nothing blinks (keep-images.js).
  function kept(box, draw) { const back = window.TCGKeepImages?.(box); draw(); back?.(); }
  function render() { kept($('home-view'), () => { renderCollection(renderDecks()); drawGroups(); window.TCGFriends?.renderHome(); }); }
  function renderGroups() { kept($('home-view'), drawGroups); }

  window.TCGHome = { render, byLatest, talkRow };
  document.addEventListener('tcg:cards-loaded', render);
  ['tcg:data-synced', 'tcg:lists-changed'].forEach(name => document.addEventListener(name, () => { if (document.body.classList.contains('home-mode')) render(); }));
  ['tcg:groups', 'tcg:unread', 'tcg:auth'].forEach(name => document.addEventListener(name, () => setTimeout(renderGroups, 0)));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();
})();
