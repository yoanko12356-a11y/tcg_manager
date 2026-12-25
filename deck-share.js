/* Deck sharing (supabase/005_deck_share.sql).
   - In the deck editor: 「公開範囲」 (自分だけ / グループ / リンクを知っている人 / 全体公開), 「共同編集」 (pick
     co-editors from people in my groups), and the 構築提案 panel (OUT ⇄ IN suggestions to adopt or decline).
   - A shared deck has a link (?deck=CODE) that opens a read-only view: copy to my decks, suggest
     cards, or edit (co-editors). Link and public decks open without logging in.
   - 「チャットに送る」 posts the link in a group chat, where it shows as a deck card.
   - 「みんなのデッキ」 lists public decks.
   The owner's deck stays in their own deck list; the shared copy follows it on every save. A save
   carries the version it started from, so a co-editor's newer change is never overwritten silently.
   With co-editors, editing is live (supabase/006_deck_live.sql): see "live co-editing" below. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const BASE_KEY = 'tcg_deck_share_base_v1'; // local deck id -> shared version it was last in step with
  const VIS = { private: '自分だけ', groups: 'グループ', link: 'リンクを知っている人', public: '全体公開' };
  let user = null, shares = new Map(); // local deck id -> shared deck (json from the server)
  let openShare = null, conflict = false;
  const previews = new Map();

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(text, cls, onClick, label) {
    const b = el('button', cls, text); b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const C = () => window.TCGDeckCore;
  const UI = () => window.TCGDeckUI;
  async function rpc(name, args) {
    const c = await window.TCGCloud.client();
    const { data, error } = await c.rpc(name, args || {});
    if (error) throw error;
    return data;
  }
  function friendly(e) {
    const text = String((e && e.message) || e || '');
    if (/schema cache|does not exist|PGRST202/i.test(text + (e && e.code))) return 'デッキ共有の準備ができていません（データベースの初期設定待ち）。';
    if (/fetch|network|Failed to load/i.test(text)) return '通信できませんでした。電波のよい所で、もう一度お試しください。';
    return text || 'うまくいきませんでした。';
  }
  const isConflict = e => e && (e.code === '40001' || /deck_conflict/.test(String(e.hint || '')));
  const deckUrl = code => location.origin + location.pathname + '?deck=' + code;
  // The name others see is the one I chose in a group (the given groups first), or my friend profile's.
  // The Google name is never sent: with neither of those, the deck shows 「名前なし」.
  function myName(gids) {
    const mine = g => (g.members || []).find(m => user && m.user_id === user.id && !m.left_at);
    const groups = myGroups().filter(mine), prefer = gids || [];
    const g = groups.find(x => prefer.includes(x.id)) || groups.find(x => x.kind !== 'dm') || groups[0];
    return String((g && mine(g).display_name) || window.TCGFriends?.profileName?.() || '').slice(0, 30);
  }
  const namesFor = row => (row ? [...(row.group_ids || []), ...(row.my_group_ids || [])] : []);
  const myAvatar = () => window.TCGAccount?.avatarUrl(user) || null;
  const myGroups = () => (window.TCGGroups && window.TCGGroups.state().groups) || [];
  function readBase() { try { return JSON.parse(localStorage.getItem(BASE_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function setBase(localId, version) { const b = readBase(); if (version == null) delete b[localId]; else b[localId] = version; try { localStorage.setItem(BASE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ } }
  function uuid() { return crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)); }
  // What goes to the server: the deck without data that only concerns me.
  function sharable(deck) { const d = C().clone(deck); delete d.candidates; return d; }
  // The local copy of a shared deck: the server's cards with my own id and dates.
  function localFrom(row, local, id) {
    const data = row.data || {};
    const deck = { ...(local || {}), schemaVersion: 1, id, name: row.name, format: data.format || 'standard',
      cards: data.cards || [], cardSnapshots: data.cardSnapshots || {}, layout: data.layout || { order: [], positions: {} },
      sort: data.sort || 'cost-asc', coverCardKey: data.coverCardKey ?? null,
      createdAt: (local && local.createdAt) || row.updated_at, updatedAt: row.updated_at };
    if (Array.isArray(data.heroCardKeys)) deck.heroCardKeys = data.heroCardKeys; else delete deck.heroCardKeys;
    // Before supabase/009 is run the server drops these two, so my own copy is kept.
    if (typeof data.concept === 'string') deck.concept = data.concept; else if (!local || !local.concept) delete deck.concept;
    if (data.heroNotes) deck.heroNotes = data.heroNotes; else if (!local || !local.heroNotes) delete deck.heroNotes;
    if (local && local.candidates) deck.candidates = local.candidates;
    if (!local || !local.candidates) delete deck.candidates;
    deck.sharedFrom = row.role === 'owner' ? undefined : { id: row.id, code: row.code, owner: row.owner_name };
    if (!deck.sharedFrom) delete deck.sharedFrom;
    return C().validate(deck);
  }
  const localIdOf = row => (row.role === 'owner' ? row.deck_id : 'co-' + row.id);

  async function refreshMine() {
    shares = new Map();
    if (!user) return;
    try { (await rpc('my_shared_decks') || []).forEach(row => shares.set(localIdOf(row), row)); }
    catch (e) { /* not set up yet: sharing buttons explain when pressed */ }
    UI()?.renderList?.();
    const cur = UI()?.current();
    if (cur) { drawBar(cur); drawPanel(); }
    fixNames(); sendMissingNotes(); addCoDecks();
  }
  // Decks I was added to as a co-editor go into my deck list by themselves. One that I took off my list stays off:
  // the account keeps a mark for deleted decks, so this is asked after the account data is in step.
  let adding = false, askedAt = 0;
  async function addCoDecks() {
    const uid = user && user.id; if (!uid || adding) return;
    adding = true; askedAt = Date.now();
    try {
      const waiting = () => [...shares].filter(([id, row]) => row.role === 'editor' && !UI().stored().some(d => d.id === id));
      if (!waiting().length) return;
      await window.TCGSync?.sync();
      if (!user || user.id !== uid || !window.TCGSync || window.TCGSync.status().phase !== 'ok') return;
      const list = waiting(); if (!list.length) return;
      const c = await window.TCGCloud.client();
      const { data, error } = await c.from('user_decks').select('deck_id,deleted').eq('user_id', uid);
      if (error || !user || user.id !== uid) return;
      const known = new Set((data || []).map(r => r.deck_id)), added = [];
      for (const [id, row] of list) {
        if (known.has(id)) continue;
        try { if (UI().replaceStored(localFrom(row, null, id))) { setBase(id, row.version); added.push(row); } } catch (e) { /* a deck this version cannot read */ }
      }
      if (!added.length) return;
      if (document.body.classList.contains('home-mode')) window.TCGHome?.render();
      UI().feedback(added.length === 1 ? `${added[0].owner_name || 'フレンド'}さんとの共同編集デッキ「${added[0].name}」がデッキ一覧に入りました。` : `共同編集デッキが${added.length}個、デッキ一覧に入りました。`);
    } catch (e) { /* tried again later */ } finally { adding = false; }
  }
  // Was I added to a deck since the last look? Asked when the site comes back or the deck list / home opens.
  async function checkCoDecks() {
    if (!user || adding || Date.now() - askedAt < 10000) return;
    askedAt = Date.now(); const uid = user.id;
    try {
      const rows = (await rpc('my_shared_decks')) || [];
      if (!user || user.id !== uid) return;
      let fresh = false;
      rows.forEach(row => { if (row.role === 'editor' && !shares.has(localIdOf(row))) { shares.set(localIdOf(row), row); fresh = true; } });
      if (fresh) { UI()?.renderList?.(); addCoDecks(); }
    } catch (e) { /* asked again next time */ }
  }
  // A concept or reasons saved before supabase/009 was run never reached the server: send them once.
  const resent = new Set();
  async function sendMissingNotes() {
    let decks = []; try { decks = C().read(localStorage); } catch (e) { return; }
    for (const [localId, row] of [...shares]) {
      const deck = decks.find(x => x.id === localId), data = row.data || {}, cur = UI()?.current();
      if (!deck || row.role !== 'owner' || resent.has(row.id) || (cur && cur.id === localId)) continue;
      const lost = (typeof data.concept !== 'string' && C().concept(deck).trim()) || (!data.heroNotes && Object.values(deck.heroNotes || {}).some(v => v.trim()));
      if (!lost || (readBase()[localId] ?? row.version) !== row.version) continue;
      resent.add(row.id); await push(deck, row.version);
    }
  }
  // Decks shared before this version carry my Google name: replace it once my group names are known.
  const fixed = new Set();
  async function fixNames() {
    if (!user || !myGroups().length) return;
    for (const [localId, row] of shares) {
      const want = row.role === 'owner' ? myName(row.group_ids) : '';
      if (!want || row.owner_name === want || fixed.has(row.id)) continue;
      fixed.add(row.id);
      try {
        const next = await rpc('share_deck', { my_deck_id: localId, deck_name: row.name, deck: row.data, vis: row.visibility, groups: row.group_ids,
          accept: row.accept_suggestions, my_name: want, my_avatar: myAvatar() });
        const now = shares.get(localId); if (now) shares.set(localId, { ...now, owner_name: next.owner_name });
      } catch (e) { /* tried again on the next visit */ }
    }
  }

  // ---------- keeping the shared copy in step ----------
  async function onOpened(deck) {
    if (live && live.localId !== deck.id) stopLive();
    openShare = null; conflict = false; drawBar(deck); drawPanel();
    const row = shares.get(deck.id); if (!row) return;
    try {
      const fresh = await rpc('get_shared_deck', { deck_code: row.code });
      shares.set(deck.id, fresh); openShare = fresh;
      const cur = UI().current(); if (!cur || cur.id !== deck.id) return;
      const base = readBase()[deck.id];
      if (fresh.version !== base) {
        if (base == null && Date.parse(cur.updatedAt) > Date.parse(fresh.updated_at)) await push(cur, fresh.version);
        else if (!UI().isDirty()) {
          UI().replaceStored(localFrom(fresh, cur, deck.id)); setBase(deck.id, fresh.version);
          if (base != null) UI().feedback('共同編集で更新された最新の内容を読み込みました。');
        }
      }
      drawBar(UI().current()); drawPanel();
      const now = shares.get(deck.id);
      if (isLive(now) && UI().current()?.id === deck.id) startLive(deck.id, now);
    } catch (e) { if (/権限|見つから/.test(friendly(e))) { shares.delete(deck.id); drawBar(deck); } }
  }
  async function push(deck, base) {
    const row = shares.get(deck.id); if (!row) return;
    try {
      const change = C().changes(serverDeck(row), sharable(deck));
      const saved = await rpc('save_shared_deck', { sid: row.id, deck_name: deck.name, deck: sharable(deck), base_version: base,
        change: hasChange(change) ? change : null, my_name: myName(namesFor(row)) });
      shares.set(deck.id, saved); setBase(deck.id, saved.version); openShare = saved; conflict = false;
    } catch (e) {
      if (isConflict(e)) { conflict = true; UI().feedback('ほかの人が先にこのデッキを更新しました。共有されているのは相手の内容のままです。「最新を読み込む」で相手の内容に切り替えられます。', true); }
      else UI().feedback('共有中のデッキに反映できませんでした。' + friendly(e), true);
    }
    drawBar(UI().current());
  }
  async function onSaved(deck) {
    if (live && live.localId === deck.id) { pushLive(deck); return; }
    if (!shares.has(deck.id)) return;
    const base = readBase()[deck.id] ?? shares.get(deck.id).version;
    await push(deck, base);
  }
  async function loadLatest() {
    const cur = UI().current(); const row = cur && shares.get(cur.id); if (!row) return;
    if (UI().isDirty() && !window.confirm('保存していない変更は消えます。最新の内容を読み込みますか？')) return;
    if (!UI().isDirty() && conflict && !window.confirm('あなたが保存した変更は、共有されている内容には入っていません。相手の最新の内容に切り替えますか？')) return;
    try {
      const fresh = await rpc('get_shared_deck', { deck_code: row.code });
      shares.set(cur.id, fresh); conflict = false;
      UI().replaceStored(localFrom(fresh, UI().stored().find(d => d.id === cur.id) || cur, cur.id)); setBase(cur.id, fresh.version);
      if (UI().isDirty()) { UI().openStored(cur.id); }
      UI().feedback('最新の内容を読み込みました。'); drawBar(UI().current()); drawPanel();
    } catch (e) { UI().feedback(friendly(e), true); }
  }


  // ---------- live co-editing (supabase/006_deck_live.sql) ----------
  // A shared deck with co-editors is edited live. The people editing it meet on a Realtime channel
  // named by a secret key that only the owner and co-editors get: presence shows who has it open,
  // and a "saved" message tells the others to load the new version. Every change is saved within
  // about a second. A save based on an older version is refused by the server; the newer version is
  // then merged with mine (card counts add up, nothing is dropped) and saved again. The deck itself
  // is only ever read and written through the permission-checked functions.
  const LIVE_DELAY = 800;
  let live = null; // { localId, sid, key, channel, synced, version, seen, others, state, timer, saving, again, pullAgain, stopAfter }
  const isLive = row => Boolean(row && row.live_key && (row.role === 'editor' || (row.editor_ids || []).length));
  const serverDeck = row => ({ ...((row && row.data) || {}), name: row ? row.name : '' });
  const hasChange = ch => Boolean(ch && (ch.cards.length || ch.renamed != null));
  // What matters for the shared copy (not ids or dates).
  const shape = d => JSON.stringify([d.name, d.sort, d.format, d.coverCardKey ?? null, d.heroCardKeys ?? null, d.concept || '',
    Object.entries(d.heroNotes || {}).filter(e => e[1]).sort(),
    Object.entries(d.cardSnapshots || {}).filter(e => e[1] && e[1].face).map(e => e[0] + ':' + e[1].face).sort(),
    (d.cards || []).map(c => c.id + ':' + c.cardKey), (d.layout && d.layout.order) || []]);
  const openDeckFor = me => { const cur = UI()?.current(); return cur && cur.id === me.localId ? cur : null; };

  async function startLive(localId, row, inStep) {
    if (live && live.localId === localId && live.key === row.live_key) return;
    stopLive();
    const me = live = { localId, sid: row.id, code: row.code, key: row.live_key, synced: serverDeck(row), version: row.version,
      seen: row.version, others: [], state: 'connecting' };
    drawBar(UI().current());
    // The merge needs to know which server version my copy is based on.
    const base = readBase()[localId];
    if (!inStep && base !== row.version) {
      const cur = openDeckFor(me);
      if (cur && base != null && !UI().isDirty()) { UI().applyMerged(localFrom(row, cur, localId)); setBase(localId, row.version); }
      else if (cur) pushLive(cur);
    } else setBase(localId, row.version);
    try {
      const c = await window.TCGCloud.client();
      if (live !== me) return;
      const ch = c.channel('deck-live:' + row.live_key, { config: { presence: { key: user.id }, broadcast: { self: false } } });
      me.channel = ch;
      ch.on('presence', { event: 'sync' }, () => { if (live === me) { me.others = othersFrom(ch.presenceState()); drawBar(UI().current()); } });
      ch.on('broadcast', { event: 'saved' }, m => { if (live === me && m.payload && m.payload.version > me.version) pull(); });
      ch.on('broadcast', { event: 'rekey' }, () => { if (live === me) pull(); });
      ch.subscribe(status => {
        if (live !== me) return;
        me.state = status === 'SUBSCRIBED' ? 'online' : 'offline';
        if (status === 'SUBSCRIBED') { ch.track({ name: myName(namesFor(row)) || 'メンバー', avatar: myAvatar() }).catch(() => {}); pull(); }
        drawBar(UI().current());
      });
    } catch (e) { me.state = 'offline'; drawBar(UI().current()); }
  }
  // Sends "rekey" on a channel I am not on (the deck is not open in my editor).
  async function notifyOld(key) {
    try {
      const c = await window.TCGCloud.client();
      const ch = c.channel('deck-live:' + key, { config: { broadcast: { self: false } } });
      ch.subscribe(status => {
        if (status !== 'SUBSCRIBED') return;
        ch.send({ type: 'broadcast', event: 'rekey', payload: {} }).catch(() => {}).finally(() => setTimeout(() => c.removeChannel(ch), 1000));
      });
    } catch (e) { /* they will notice on their next save */ }
  }
  function stopLive() {
    const me = live; if (!me) return;
    if (me.saving) { me.stopAfter = true; return; }
    live = null; clearTimeout(me.timer);
    if (me.channel) window.TCGCloud.client().then(c => c.removeChannel(me.channel)).catch(() => {});
  }
  function othersFrom(state) {
    const out = [];
    for (const [uid, metas] of Object.entries(state || {})) {
      const m = metas && metas[0];
      if (uid !== (user && user.id) && m) out.push({ uid, name: m.name || 'メンバー', avatar: m.avatar || null });
    }
    return out;
  }

  // Someone else saved: load their version and keep whatever I have not saved yet.
  async function pull() {
    const me = live; if (!me) return;
    if (me.saving) { me.pullAgain = true; return; }
    let fresh;
    const dropped = () => {
      stopLive(); shares.delete(me.localId); setBase(me.localId, null);
      UI().feedback('このデッキの共同編集から外れたか、共有が終わりました。手元のデッキはそのまま残っています。', true); drawBar(UI().current()); drawPanel();
    };
    try { fresh = await rpc('get_shared_deck', { deck_code: me.code }); }
    catch (e) { if (live === me && /権限|見つから/.test(friendly(e))) dropped(); return; }
    if (live !== me) return;
    // Still able to view it (link / group deck) but no longer a co-editor.
    if (fresh.role !== 'owner' && fresh.role !== 'editor') { dropped(); return; }
    if (me.saving) { me.pullAgain = true; return; }
    const mine = applyRemote(me, fresh);
    if (!isLive(fresh)) { stopLive(); drawBar(UI().current()); return; }
    if (fresh.live_key !== me.key) { live = null; if (me.channel) window.TCGCloud.client().then(c => c.removeChannel(me.channel)).catch(() => {}); startLive(me.localId, fresh, true); return; }
    if (mine) pushLive(mine);
  }
  // Brings fresh into my copy. Returns my merged deck when it still has changes to save.
  function applyRemote(me, fresh) {
    shares.set(me.localId, fresh); openShare = fresh;
    if (fresh.version === me.version) { drawBar(UI().current()); return null; }
    const theirs = serverDeck(fresh), cur = openDeckFor(me);
    const changedKeys = C().changes(me.synced, theirs).cards.map(c => c.key);
    let result = null;
    if (cur) {
      const mine = sharable(cur), mineChanged = shape(mine) !== shape(me.synced);
      const data = mineChanged ? C().merge(me.synced, mine, theirs) : theirs;
      const merged = localFrom({ ...fresh, name: data.name, data }, cur, me.localId);
      UI().applyMerged(merged);
      if (mineChanged) result = UI().current();
    } else {
      const stored = UI().stored().find(d => d.id === me.localId);
      UI().replaceStored(localFrom(fresh, stored, me.localId));
    }
    setBase(me.localId, fresh.version); me.synced = theirs; me.version = fresh.version;
    announce(me, fresh); flash(changedKeys); drawBar(UI().current()); drawPanel();
    return result;
  }
  function announce(me, row) {
    const news = (row.activity || []).filter(a => a.version > me.seen && a.by !== (user && user.id));
    me.seen = Math.max(me.seen, row.version);
    const last = news[news.length - 1];
    if (last) UI().feedback(`${last.name}さん：${C().describeChange(last) || 'デッキを編集'}` + (news.length > 1 ? `（ほか${news.length - 1}件）` : ''));
  }
  function flash(keys) {
    const grid = $('deck-copies'); if (!grid || !keys.length) return;
    keys.forEach(k => grid.querySelectorAll(`.deck-copy[data-card-key="${CSS.escape(k)}"]`).forEach(t => {
      t.classList.add('is-live-changed'); setTimeout(() => t.classList.remove('is-live-changed'), 2500);
    }));
  }

  // My change: saved automatically shortly after the last edit.
  function autoSave() {
    const ui = UI(); if (!live || !ui.isDirty()) return;
    if (!String(($('deck-name') || {}).value || '').trim()) return;
    ui.save({ quiet: true });
  }
  async function pushLive(deck) {
    const me = live; if (!me) return;
    if (me.saving) { me.again = true; return; }
    me.saving = true; drawBar(UI().current());
    try {
      for (let attempt = 0; attempt < 4 && live === me; attempt++) {
        const mine = sharable(openDeckFor(me) || deck);
        if (shape(mine) === shape(me.synced) && mine.name === me.synced.name) break;
        const change = C().changes(me.synced, mine);
        try {
          const saved = await rpc('save_shared_deck', { sid: me.sid, deck_name: mine.name, deck: mine, base_version: me.version,
            change: hasChange(change) ? change : null, my_name: myName(namesFor(shares.get(me.localId))) });
          me.synced = serverDeck(saved); me.version = saved.version; me.seen = Math.max(me.seen, saved.version);
          shares.set(me.localId, saved); openShare = saved; setBase(me.localId, saved.version);
          if (me.channel) me.channel.send({ type: 'broadcast', event: 'saved', payload: { version: saved.version } }).catch(() => {});
          me.error = false;
          break;
        } catch (e) {
          if (!isConflict(e)) { me.error = true; UI().feedback('共有中のデッキに反映できませんでした。' + friendly(e), true); break; }
          const fresh = await rpc('get_shared_deck', { deck_code: me.code });
          if (live !== me) break;
          applyRemote(me, fresh);
        }
      }
    } catch (e) { me.error = true; UI().feedback('共有中のデッキに反映できませんでした。' + friendly(e), true); }
    finally { me.saving = false; }
    if (me.stopAfter) { me.stopAfter = false; stopLive(); return; }
    if (live !== me) return;
    drawBar(UI().current());
    if (me.again) { me.again = false; const cur = openDeckFor(me); if (cur) pushLive(cur); }
    if (me.pullAgain) { me.pullAgain = false; pull(); }
  }
  document.addEventListener('tcg:deck-edited', e => {
    if (!live || !e.detail || !e.detail.dirty || !openDeckFor(live)) return;
    clearTimeout(live.timer); live.timer = setTimeout(autoSave, LIVE_DELAY);
  });
  document.addEventListener('tcg:deck-closed', () => stopLive());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (live) pull(); checkCoDecks(); } });

  function face(p, cls) {
    if (p.avatar) { const img = el('img', cls); img.src = p.avatar; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.title = p.name; return img; }
    const n = el('span', cls + ' is-letter', String(p.name || '?').charAt(0)); n.title = p.name; return n;
  }
  function liveNode() {
    const box = el('span', 'deck-live');
    const state = live.saving ? 'saving' : live.error ? 'error' : live.state;
    box.append(el('span', 'deck-live-dot is-' + state));
    const faces = el('span', 'deck-live-faces');
    live.others.slice(0, 4).forEach(p => faces.append(face(p, 'deck-live-face')));
    if (live.others.length > 4) faces.append(el('span', 'deck-live-face is-more', '+' + (live.others.length - 4)));
    const names = live.others.map(p => p.name);
    const text = state === 'connecting' ? '接続中…' : state === 'offline' ? 'オフライン（つながると反映されます）'
      : names.length ? `${names.slice(0, 2).map(n => n + 'さん').join('・')}${names.length > 2 ? ` ほか${names.length - 2}人` : ''}が編集中`
      : '共同編集：いまはあなただけ';
    box.append(faces, el('span', 'deck-live-text', text + (state === 'saving' ? '・保存中…' : '')));
    box.append(btn('履歴', 'deck-share-btn deck-live-history', openHistory, '変更履歴'));
    return box;
  }
  function ago(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'たった今'; if (s < 3600) return Math.floor(s / 60) + '分前'; if (s < 86400) return Math.floor(s / 3600) + '時間前';
    const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  function openHistory() {
    const cur = UI().current(); const row = cur && shares.get(cur.id); if (!row) return;
    const { d, body } = dialog('deck-history-dialog', '変更履歴');
    const items = (row.activity || []).slice().reverse();
    if (!items.length) body.append(el('p', 'share-note', 'まだ記録された変更はありません。'));
    const list = el('ol', 'deck-history');
    items.forEach(a => {
      const li = el('li', 'deck-history-item');
      const head = el('div', 'deck-history-head');
      head.append(el('strong', '', a.by === (user && user.id) ? 'あなた' : `${a.name}さん`), el('time', '', ago(a.at)));
      li.append(head, el('p', '', C().describeChange(a) || '並び順などを変更'));
      list.append(li);
    });
    body.append(list);
    if (!d.open) d.showModal();
  }

  // ---------- editor toolbar ----------
  function drawBar(deck) {
    const bar = $('deck-share-bar'); if (!bar) return;
    bar.replaceChildren();
    if (!deck) return;
    // Sharing settings live in the deck list's 「⋯」 menu; the editor only shows the live state.
    if (!user) return;
    const row = shares.get(deck.id);
    if (row && row.role === 'editor') bar.append(el('span', 'deck-share-note', `共同編集中（${row.owner_name || '持ち主'}さんのデッキ）`));
    if (live && live.localId === deck.id) bar.append(liveNode());
    else if (conflict) bar.append(btn('最新を読み込む', 'deck-share-btn is-warn', loadLatest));
  }
  async function copy(text, button) {
    try { await navigator.clipboard.writeText(text); } catch (e) { window.prompt('リンクをコピーしてください', text); return; }
    if (button) { const t = button.textContent; button.textContent = 'コピーしました'; setTimeout(() => { button.textContent = t; }, 1500); }
  }

  // Makes sure the deck is saved and shared (creating a private share when needed).
  async function ensureShared(deck, vis, groups, accept) {
    const ui = UI(), open = ui.current();
    if (open && open.id === deck.id) { if (ui.isDirty() && !ui.save()) throw new Error('先にデッキを保存してください。'); deck = ui.current(); }
    const prev = shares.get(deck.id);
    const row = await rpc('share_deck', { my_deck_id: deck.id, deck_name: deck.name, deck: sharable(deck),
      vis: vis || (prev ? prev.visibility : 'private'), groups: groups || (prev ? prev.group_ids : []),
      accept: accept ?? (prev ? prev.accept_suggestions : true), my_name: myName(groups || (prev ? prev.group_ids : [])), my_avatar: myAvatar() });
    shares.set(deck.id, row);
    if (!prev) setBase(deck.id, row.version);
    else if (readBase()[deck.id] == null) setBase(deck.id, row.version);
    UI().renderList?.();
    return row;
  }

  function dialog(id, title) {
    let d = $(id);
    if (!d) { d = el('dialog', 'share-dialog'); d.id = id; document.body.append(d); d.addEventListener('click', e => { if (e.target === d) d.close(); }); }
    d.replaceChildren();
    const head = el('div', 'share-dialog-head');
    head.append(el('h3', '', title), btn('×', 'share-dialog-close', () => d.close(), '閉じる'));
    const body = el('div', 'share-dialog-body'), msg = el('p', 'share-msg'); msg.setAttribute('role', 'status');
    d.append(head, body, msg);
    return { d, body, msg: (text, error) => { msg.textContent = text || ''; msg.classList.toggle('is-error', Boolean(error)); } };
  }

  const findDeck = id => { const cur = UI().current(); return cur && cur.id === id ? cur : UI().stored().find(d => d.id === id); };
  function afterChange(deck) { const cur = UI().current(); if (cur && cur.id === deck.id) { drawBar(cur); drawPanel(); } UI().renderList?.(); }
  function openShareDialog(deckId) {
    const deck = findDeck(deckId); if (!deck) return;
    const row = shares.get(deck.id);
    const { d, body, msg } = dialog('deck-share-dialog', 'デッキの公開範囲');
    const groups = myGroups();
    let vis = row ? row.visibility : 'private';
    const chosen = new Set(row ? row.group_ids : []);
    const list = el('div', 'share-options');
    const groupBox = el('div', 'share-groups');
    const radios = [];
    for (const [key, label] of Object.entries(VIS)) {
      const lab = el('label', 'share-option'); const r = el('input'); r.type = 'radio'; r.name = 'deck-vis'; r.value = key; r.checked = vis === key;
      r.addEventListener('change', () => { vis = key; groupBox.hidden = key !== 'groups'; });
      const text = el('span'); text.append(el('strong', '', label), el('small', '', {
        private: 'あなたと共同編集者だけが見られます。', groups: '選んだグループのメンバーが見られます。',
        link: 'リンクを開いた人なら誰でも（ログインなしでも）見られます。動画の概要欄などに貼れます。', public: 'リンクに加えて「みんなのデッキ」に載り、誰でも探せます。' }[key]));
      lab.append(r, text); list.append(lab); radios.push(r);
      if (key === 'groups') list.append(groupBox);
    }
    if (!groups.length) groupBox.append(el('p', 'share-note', 'まだグループに参加していません。'));
    groups.forEach(g => {
      const lab = el('label', 'share-group'); const c = el('input'); c.type = 'checkbox'; c.checked = chosen.has(g.id);
      c.addEventListener('change', () => { if (c.checked) chosen.add(g.id); else chosen.delete(g.id); });
      lab.append(c, window.TCGGroups?.icon ? window.TCGGroups.icon(g, 'share-group-icon') : '', el('span', '', g.name)); groupBox.append(lab);
    });
    groupBox.hidden = vis !== 'groups';
    const acceptLab = el('label', 'share-accept'); const accept = el('input'); accept.type = 'checkbox'; accept.checked = row ? row.accept_suggestions : true;
    acceptLab.append(accept, el('span', '', '構築提案を受け付ける'));
    const save = btn('保存', 'share-primary', async () => {
      save.disabled = true; msg('保存しています…');
      try {
        const r = await ensureShared(deck, vis, vis === 'groups' ? [...chosen] : (row ? row.group_ids.filter(id => chosen.has(id)) : []), accept.checked);
        msg('保存しました。'); afterChange(deck); openShareDialog(deck.id); $('deck-share-dialog').querySelector('.share-msg').textContent = r.visibility === 'private' ? '保存しました。' : '保存しました。リンクを送って共有できます。';
      } catch (e) { msg(friendly(e), true); }
      save.disabled = false;
    });
    body.append(list, acceptLab, save);
    if (row) {
      const link = el('div', 'share-link');
      const url = el('input', 'share-url'); url.readOnly = true; url.value = deckUrl(row.code);
      link.append(url, btn('リンクをコピー', 'share-secondary', e => copy(deckUrl(row.code), e.currentTarget)));
      if (navigator.share) link.append(btn('送る…', 'share-secondary', () => navigator.share({ title: row.name, url: deckUrl(row.code) }).catch(() => {})));
      body.append(el('h4', '', 'リンク'), link);
      if (row.visibility === 'private') body.append(el('p', 'share-note', '「自分だけ」の間は、リンクを開いても共同編集者しか見られません。'));
      if (groups.length) {
        const chatRow = el('div', 'share-chat');
        const sel = el('select'); groups.forEach(g => { const o = el('option', '', g.name); o.value = g.id; sel.append(o); });
        chatRow.append(sel, btn('チャットに送る', 'share-secondary', async e => {
          const b = e.currentTarget; b.disabled = true;
          try { await sendToChat(sel.value, deck); msg('チャットに送りました。'); }
          catch (err) { msg(friendly(err), true); }
          b.disabled = false;
        }));
        body.append(el('h4', '', 'グループのチャットに送る'), chatRow,
          el('p', 'share-note', '「自分だけ」のデッキを送ると、送ったグループに公開されます。'));
      }
      body.append(btn('共有をやめる', 'share-danger', async () => {
        if (!window.confirm('共有をやめますか？リンクは使えなくなり、届いた構築提案も消えます。あなたのデッキはそのまま残ります。')) return;
        try {
          await rpc('unshare_deck', { sid: row.id }); shares.delete(deck.id); setBase(deck.id, null); d.close();
          if (live && live.localId === deck.id) stopLive();
          afterChange(deck); UI().feedback('共有をやめました。');
        }
        catch (e) { msg(friendly(e), true); }
      }));
    }
    if (!d.open) d.showModal();
  }

  async function sendToChat(gid, deck) {
    let row = shares.get(deck.id);
    if (!row || row.visibility === 'private') row = await ensureShared(deck, 'groups', [gid]);
    else if (row.visibility === 'groups' && !row.group_ids.includes(gid)) row = await ensureShared(deck, 'groups', [...row.group_ids, gid]);
    else if (UI().current()?.id === deck.id && UI().isDirty()) await ensureShared(deck);
    await rpc('send_message', { gid, cid: uuid(), msg: `デッキ「${row.name}」を共有しました\n${deckUrl(row.code)}`, attached: [] });
    afterChange(deck);
  }

  function openEditorsDialog(deckId) {
    const deck = findDeck(deckId); if (!deck) return;
    const row = shares.get(deck.id);
    const { d, body, msg } = dialog('deck-editors-dialog', '共同編集');
    body.append(el('p', 'share-note', '選んだ人は、このデッキを一緒に編集できます。相手のデッキ一覧にも自動で入ります。同じグループのメンバーから選べます。'));
    const people = new Map();
    myGroups().forEach(g => g.members.filter(m => !m.left_at && m.user_id !== user.id).forEach(m => {
      if (!people.has(m.user_id)) people.set(m.user_id, { ...m, groups: [g.name] }); else people.get(m.user_id).groups.push(g.name);
    }));
    const chosen = new Set(row ? row.editor_ids : []);
    const list = el('div', 'share-people');
    if (!people.size) list.append(el('p', 'share-note', 'グループのメンバーがいません。先にグループに友達を招待してください。'));
    for (const p of people.values()) {
      const lab = el('label', 'share-person'); const c = el('input'); c.type = 'checkbox'; c.checked = chosen.has(p.user_id);
      c.addEventListener('change', () => { if (c.checked) chosen.add(p.user_id); else chosen.delete(p.user_id); });
      const face = p.avatar_url ? Object.assign(el('img', 'share-face'), { src: p.avatar_url, alt: '', referrerPolicy: 'no-referrer' }) : el('span', 'share-face is-letter', String(p.display_name || '?').charAt(0));
      const text = el('span'); text.append(el('strong', '', p.display_name), el('small', '', p.groups.join('・')));
      lab.append(c, face, text); list.append(lab);
    }
    const save = btn('保存', 'share-primary', async () => {
      save.disabled = true; msg('保存しています…');
      try {
        const r0 = row || await ensureShared(deck, 'private', []);
        const r = await rpc('set_deck_editors', { sid: r0.id, editors: [...chosen] });
        shares.set(deck.id, { ...shares.get(deck.id), ...r }); msg('保存しました。');
        // Removing someone changes the key: tell whoever is on the old channel to fetch the new one
        // (a removed person gets refused and stops).
        const oldKey = row && row.live_key;
        if (oldKey && oldKey !== r.live_key) {
          if (live && live.key === oldKey && live.channel) live.channel.send({ type: 'broadcast', event: 'rekey', payload: {} }).catch(() => {});
          else notifyOld(oldKey);
        }
        const editing = UI().current()?.id === deck.id;
        if (editing && isLive(r)) startLive(deck.id, shares.get(deck.id), true); else if (live && live.localId === deck.id) stopLive();
        afterChange(deck);
        if (chosen.size) body.append(el('p', 'share-note', '相手がアプリを開くと、デッキ一覧に入ります。'));
      } catch (e) { msg(friendly(e), true); }
      save.disabled = false;
    });
    body.append(list, save);
    if (!d.open) d.showModal();
  }

  // ---------- 構築提案 panel in the editor ----------
  // Build suggestions have their own section below the card search, shown only for shared decks.
  const DONE_KEY = 'tcg_deck_suggest_show_done_v1';
  const showDone = () => { try { return localStorage.getItem(DONE_KEY) === '1'; } catch (e) { return false; } };
  let panelSeq = 0;
  async function drawPanel() {
    const panel = $('deck-suggest-panel'); if (!panel) return;
    const seq = ++panelSeq;
    const deck = UI()?.current(); const row = deck && shares.get(deck.id);
    if (!row || !user) { panel.hidden = true; panel.replaceChildren(); UI()?.setSuggestionCount?.(0, false); return; }
    panel.hidden = false; UI()?.setSuggestionCount?.(0, true);
    // Open suggestions come first, past ones last behind a toggle.
    // Whether suggestions are accepted is set in the deck list's ⋯ menu (公開範囲).
    const list = el('div', 'suggest-list');
    if (!panel.childElementCount) { list.append(el('p', 'share-note suggest-loading', '提案を読み込み中…')); panel.replaceChildren(list); }
    let items;
    try { items = await rpc('deck_suggestions_for', { deck_code: row.code }); }
    catch (e) { if (seq === panelSeq) { list.replaceChildren(el('p', 'share-note', friendly(e))); panel.replaceChildren(list); } return; }
    if (seq !== panelSeq) return;
    items = items || [];
    const canDecide = row.role === 'owner' || row.role === 'editor';
    const open = items.filter(s => s.status === 'open'), decided = items.filter(s => s.status !== 'open');
    UI().setSuggestionCount?.(open.length, true);
    window.TCGBadge?.clearDeck?.(row.code); // the suggestions are on screen: their notifications go
    if (!items.length) list.replaceChildren(el('p', 'share-note', 'みんなからの構築提案がここに届きます。'));
    if (items.length) list.replaceChildren();
    open.forEach(s => list.append(suggestionNode(s, canDecide)));
    // Past suggestions open and close by tapping their heading (remembered on this device).
    if (decided.length) {
      const shown = showDone();
      const toggle = btn(`採用・見送りした提案（${decided.length}件）`, 'suggest-done-toggle' + (shown ? ' is-open' : ''), () => {
        try { localStorage.setItem(DONE_KEY, shown ? '0' : '1'); } catch (e) { /* ignore */ }
        drawPanel();
      });
      toggle.setAttribute('aria-expanded', String(shown));
      list.append(toggle);
      if (shown) decided.forEach(s => list.append(suggestionNode(s, canDecide, true)));
    }
    panel.replaceChildren(list);
  }
  // Card detail from a suggestion: in the editor the deck's own detail (adopt count,
  // collection / wanted list); elsewhere the regular card detail.
  function openSuggestedCard(item) {
    const ui = UI();
    if (ui && ui.current() && ui.hasCard && ui.hasCard(item.key)) { ui.showCard(item.key); return; }
    openCardInfo(item);
  }
  // The card detail (it is placed above any open dialog). item: { key, name, code, image }
  function openCardInfo(item) {
    const card = typeof allCards !== 'undefined' && allCards.find(c => C().cardKey(c) === item.key);
    if (typeof openCardModal !== 'function') return;
    const snap = card ? C().snapshot(card) : {};
    openCardModal({ image: (card && (card.image_url || card.image || card.img)) || item.image || '', name: card ? card.name : item.name,
      code: snap.product_code || item.code || '', price: '¥—', cardData: card || { name: item.name, image_url: item.image } });
  }
  // Pictures in the suggestion form open the card detail when tapped.
  function tapToOpen(img, item) {
    img.classList.add('suggest-pick-open'); img.tabIndex = 0; img.setAttribute('role', 'button');
    img.setAttribute('aria-label', `${item.name || 'カード'}の詳細`);
    img.addEventListener('click', () => openCardInfo(item));
    img.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCardInfo(item); } });
  }
  function cardThumb(item, tag) {
    const box = btn('', 'suggest-card', () => openSuggestedCard(item), `${item.name || 'カード'}の詳細`);
    const img = el('img'); img.alt = item.name || ''; img.loading = 'lazy'; if (item.image) img.src = item.image;
    img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
    box.append(el('span', 'suggest-tag suggest-' + tag.toLowerCase(), tag), img, el('span', 'suggest-count', '×' + item.count));
    if (item.code) box.append(el('span', 'suggest-code', item.code));
    box.append(el('span', 'suggest-name', (item.name || '').replace(/[(（].*$/, '')));
    box.title = item.name || '';
    return box;
  }
  function suggestionNode(s, canDecide, past) {
    const node = el('article', 'suggest-item' + (past ? ' is-past is-' + s.status : ''));
    const flow = el('div', 'suggest-flow');
    const outs = el('div', 'suggest-side'); (s.outs || []).forEach(o => outs.append(cardThumb(o, 'OUT')));
    const ins = el('div', 'suggest-side');
    (s.ins || []).forEach((o, i) => { if (i) ins.append(el('span', 'suggest-plus', '+')); ins.append(cardThumb(o, 'IN')); });
    const arrow = el('div', 'suggest-arrow'); arrow.append(el('span', 'suggest-swap', '⇄'), el('small', '', `${s.author_name || '誰か'}からの提案`));
    if ((s.outs || []).length) flow.append(outs);
    flow.append(arrow);
    if ((s.ins || []).length) flow.append(ins);
    node.append(flow);
    if (s.reason) node.append(el('p', 'suggest-reason', s.reason));
    const actions = el('div', 'suggest-actions');
    if (canDecide && !past) {
      actions.append(btn('採用', 'share-primary', () => adopt(s)), btn('見送り', 'share-secondary', () => decline(s)));
    } else if (s.mine && s.status === 'open') {
      actions.append(btn('取り下げる', 'share-secondary', async () => {
        try { await rpc('withdraw_suggestion', { sug_id: s.id }); node.remove(); } catch (e) { window.alert(friendly(e)); }
      }));
    } else {
      const when = s.decided_at ? `（${new Date(s.decided_at).getMonth() + 1}/${new Date(s.decided_at).getDate()}）` : '';
      actions.append(el('span', 'share-note suggest-status', (s.status === 'accepted' ? '採用済み' : s.status === 'declined' ? '見送り' : '返事待ち') + (s.status !== 'open' ? when : '')));
      // A past decision can be changed: 見送り → 採用 puts the cards in; 採用 → 見送り takes them back out.
      if (canDecide && past && s.status === 'declined') actions.append(btn('やっぱり採用', 'share-secondary suggest-redecide', () => adopt(s, true)));
      if (canDecide && past && s.status === 'accepted') actions.append(btn('見送りに変更', 'share-secondary suggest-redecide', () => unadopt(s)));
    }
    node.append(actions);
    return node;
  }
  function cardFromKey(key, item, resolved) {
    const known = resolved(key) || (typeof allCards !== 'undefined' && allCards.find(c => C().cardKey(c) === key));
    if (known) return known;
    const card = { name: item.name || '不明なカード', image_url: item.image || '' };
    if (key.startsWith('url:')) card.detail_url = key.slice(4); else if (key.startsWith('id:')) card.id = key.slice(3); else card.name = key.slice(5) || card.name;
    return card;
  }
  async function decline(s) {
    try { await rpc('decide_suggestion', { sug_id: s.id, adopt: false }); drawPanel(); } catch (e) { UI().feedback(friendly(e), true); }
  }
  // Takes `outs` from the deck and puts `ins` in. Returns how many of the outs were not there.
  function swap(d, core, resolved, outs, ins) {
    let missing = 0;
    (outs || []).forEach(o => { for (let i = 0; i < o.count; i++) { const copy = d.cards.findLast(c => c.cardKey === o.key); if (copy) core.remove(d, copy.id); else missing++; } });
    (ins || []).forEach(o => { const card = cardFromKey(o.key, o, resolved); for (let i = 0; i < o.count; i++) core.add(d, card); });
    return missing;
  }
  // Tried on a copy first, so nothing is decided when the result would break the limits (same name, deck size).
  function swapProblem(outs, ins) {
    const core = C(), d = UI().current(); if (!d) return '';
    const none = () => null; swap(d, core, none, outs, []);
    for (const o of ins || []) {
      const card = cardFromKey(o.key, o, none), problem = core.addProblem(d, card, o.count);
      if (problem) return problem;
      swap(d, core, none, [], [o]);
    }
    const over = core.status(d);
    return over.excess ? `変更するとデッキが${over.count}枚になり、${over.max}枚を超えます。先に${over.excess}枚抜いてください。` : '';
  }
  // Undo an adopted suggestion: the IN cards come out of the deck and the OUT cards go back in.
  async function unadopt(s) {
    const ui = UI(), problem = swapProblem(s.ins, s.outs);
    if (problem) { ui.feedback(problem, true); return; }
    if (!window.confirm('この提案を見送りに変更しますか？\n提案で入れたカードをデッキから抜き、抜いたカードを戻します。')) return;
    if (ui.isDirty() && !window.confirm('保存していない変更があります。まとめて保存しますか？')) return;
    // The decision is changed on the server first, so the deck is only touched once that has worked.
    try { await rpc('redecide_suggestion', { sug_id: s.id, adopt: false }); } catch (e) { ui.feedback(friendly(e), true); return; }
    let missing = 0;
    ui.editDraft((d, { C: core, resolved }) => { missing = swap(d, core, resolved, s.ins, s.outs); });
    ui.save();
    ui.feedback(`${s.author_name || ''}さんの提案を見送りに変更し、デッキを戻しました。` + (missing ? `（入れたカードのうち${missing}枚はデッキにありませんでした）` : ''));
    drawPanel();
  }
  async function adopt(s, redo) {
    const ui = UI(), problem = swapProblem(s.outs, s.ins);
    if (problem) { ui.feedback(problem, true); return; }
    if (ui.isDirty() && !window.confirm('保存していない変更があります。提案を入れて、まとめて保存しますか？')) return;
    if (redo) { try { await rpc('redecide_suggestion', { sug_id: s.id, adopt: true }); } catch (e) { ui.feedback(friendly(e), true); return; } }
    let missing = 0;
    ui.editDraft((d, { C: core, resolved }) => { missing = swap(d, core, resolved, s.outs, s.ins); });
    if (!ui.save() && !redo) return;
    if (!redo) { try { await rpc('decide_suggestion', { sug_id: s.id, adopt: true }); } catch (e) { ui.feedback(friendly(e), true); } }
    ui.feedback(`${s.author_name || ''}さんの提案を採用しました。` + (missing ? `（抜くカードのうち${missing}枚はデッキにありませんでした）` : ''));
    drawPanel();
  }

  // ---------- deck view (?deck=CODE) ----------
  function overlay() {
    let box = $('deck-share-view');
    if (!box) {
      box = el('div', 'deck-view'); box.id = 'deck-share-view'; box.hidden = true;
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
      document.body.append(box);
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden && !document.querySelector('dialog[open], #card-modal.active, #image-zoom-modal.active')) closeView(); });
    }
    return box;
  }
  function closeView() {
    const box = $('deck-share-view'); if (box) { box.hidden = true; box.replaceChildren(); }
    document.body.classList.remove('deck-view-open');
    const params = new URLSearchParams(location.search);
    if (params.has('deck')) { params.delete('deck'); history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash); }
  }
  async function openView(code) {
    window.TCGBadge?.clearDeck?.(code); // seen: its notifications go (Android's icon dot too)
    const box = overlay(); box.hidden = false; box.replaceChildren(el('p', 'deck-view-loading', '読み込み中…'));
    document.body.classList.add('deck-view-open');
    let row;
    try { row = await rpc('get_shared_deck', { deck_code: code }); }
    catch (e) {
      box.replaceChildren();
      const card = el('div', 'deck-view-error');
      card.append(el('p', '', /権限|見つから/.test(friendly(e)) ? 'デッキが見つからないか、見る権限がありません。' + (user ? '' : 'グループに共有されたデッキは、ログインすると見られます。') : friendly(e)));
      if (!user) card.append(btn('ログイン', 'share-primary', () => window.TCGAccount?.open()));
      card.append(btn('閉じる', 'share-secondary', closeView));
      box.append(card); return;
    }
    previewRows.set(code, row); previews.set(code, Promise.resolve(row)); // the card in the chat follows what was just loaded
    drawView(row);
  }
  // 「40枚＋超次元8枚」. Old rows and lists without the deck itself fall back to the stored total.
  const deckOf = row => ({ cards: (row.data || {}).cards || [], cardSnapshots: (row.data || {}).cardSnapshots || {}, layout: (row.data || {}).layout || { order: [], positions: {} },
    sort: (row.data || {}).sort || 'cost-asc', heroCardKeys: (row.data || {}).heroCardKeys, coverCardKey: (row.data || {}).coverCardKey, concept: (row.data || {}).concept, heroNotes: (row.data || {}).heroNotes });
  function countText(row) {
    if (!row.data) return `${row.card_count}枚`;
    return C().zones(deckOf(row)).map(z => (z.id === 'main' ? '' : z.label.replace('ゾーン', '')) + z.count + '枚').join('＋');
  }
  function drawView(row) {
    const box = overlay(); box.replaceChildren();
    box.setAttribute('aria-label', row.name);
    const head = el('header', 'deck-view-head');
    head.append(btn('〈', 'deck-view-back', closeView, '閉じる'));
    const title = el('div', 'deck-view-title');
    title.append(el('h2', '', row.name));
    const by = el('span', 'deck-view-owner');
    if (row.owner_avatar) { const img = el('img'); img.src = row.owner_avatar; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.addEventListener('error', () => img.remove(), { once: true }); by.append(img); }
    by.append(el('span', '', `${row.owner_name || '名前なし'}さんのデッキ・${countText(row)}`));
    title.append(by); head.append(title);
    const actions = el('div', 'deck-view-actions');
    if (row.role === 'owner' || row.role === 'editor') actions.append(btn('編集する', 'share-primary', () => editShared(row)));
    actions.append(btn('自分のデッキにコピー', 'share-secondary', () => copyToMine(row)));
    if (row.accept_suggestions && row.role !== 'owner') actions.append(btn('構築提案する', 'share-primary', () => (user ? openSuggest(row) : window.TCGAccount?.open())));
    actions.append(btn('リンクをコピー', 'share-secondary', e => copy(deckUrl(row.code), e.currentTarget)));
    const grid = el('div', 'deck-view-grid');
    const deck = deckOf(row), zones = C().zones(deck), heroes = C().heroes(deck).filter(k => deck.cardSnapshots[k]);
    const about = el('section', 'deck-view-about');
    // Always shown, so that someone giving advice sees what the deck is meant to do (or that it is not written yet).
    const canEdit = row.role === 'owner' || row.role === 'editor', concept = C().concept(deck).trim();
    about.append(el('h3', '', 'コンセプト・やりたい動き'), concept ? el('p', 'deck-view-concept', concept)
      : el('p', 'share-note', canEdit ? 'まだ書かれていません。「編集する」から書くと、見る人にも伝わります。' : 'まだ書かれていません。'));
    about.append(el('h3', '', '主役カード'));
    if (!heroes.length) about.append(el('p', 'share-note', 'まだ設定されていません。' + (canEdit ? 'カード詳細の☆で設定できます。' : '')));
    const heroRow = el('div', 'deck-view-heroes');
    heroes.forEach(k => {
      const snap = deck.cardSnapshots[k], note = C().heroNote(deck, k).trim(), line = el('div', 'deck-view-note');
      const open = btn('', 'deck-view-card', () => showCard(k, snap), `${C().shownTitle(snap)}の詳細`);
      const img = el('img'); img.alt = ''; if (snap.image_url) img.src = snap.image_url; open.append(img);
      const text = el('div'); text.append(el('strong', '', C().shownTitle(snap))); if (note) text.append(el('p', '', note));
      line.append(open, text); heroRow.append(line);
    });
    if (heroes.length) about.append(heroRow);
    const ordered = C().orderedCopies(deck);
    zones.forEach(zone => {
      if (zones.length > 1) grid.append(el('p', 'deck-zone-head', `${zone.label} ${zone.count}枚`));
      ordered.filter(copy => C().zoneOf(deck, copy.cardKey) === zone.id).forEach(copy => {
      const snap = deck.cardSnapshots[copy.cardKey] || {};
      const b = btn('', 'deck-view-card', () => showCard(copy.cardKey, snap), C().shownTitle(snap) + 'の詳細');
      const img = el('img'); img.alt = ''; img.loading = 'lazy'; if (snap.image_url) img.src = snap.image_url;
      img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
      b.append(img); grid.append(b);
      });
    });
    if (!deck.cards.length) grid.append(el('p', 'share-note', 'カードがまだありません。'));
    const mineBox = el('section', 'deck-view-mine');
    box.append(head, actions, about, grid, mineBox);
    if (user && row.accept_suggestions && row.role === 'viewer') drawMySuggestions(row, mineBox);
  }
  async function drawMySuggestions(row, box) {
    try {
      const items = (await rpc('deck_suggestions_for', { deck_code: row.code })) || [];
      box.replaceChildren();
      if (!items.length) return;
      box.append(el('h3', '', 'あなたの構築提案'));
      items.forEach(s => box.append(suggestionNode(s, false)));
    } catch (e) { /* ignore */ }
  }
  function showCard(key, snap) {
    const card = (typeof allCards !== 'undefined' && allCards.find(c => C().cardKey(c) === key)) || null;
    if (typeof openCardModal !== 'function') return;
    openCardModal({ image: (card && card.image_url) || snap.image_url || '', name: (card && card.name) || snap.name || '', code: snap.product_code || '', price: '¥—', cardData: card || snap, face: card ? snap.face || 0 : 0 });
  }
  function copyToMine(row) {
    try {
      const core = C(), deck = localFrom({ ...row, role: 'owner' }, null, core.id());
      deck.name = `${row.name}（コピー）`.slice(0, 100); deck.createdAt = deck.updatedAt = new Date().toISOString();
      if (!UI().replaceStored(deck)) return;
      closeView(); UI().openStored(deck.id); UI().feedback('自分のデッキにコピーしました。自由に編集できます（元のデッキは変わりません）。');
    } catch (e) { window.alert('コピーできませんでした。' + e.message); }
  }
  function editShared(row) {
    const localId = localIdOf(row);
    const existing = UI().stored().find(d => d.id === localId);
    if (!existing) {
      try { if (!UI().replaceStored(localFrom(row, null, localId))) return; setBase(localId, row.version); }
      catch (e) { window.alert('開けませんでした。' + e.message); return; }
    }
    shares.set(localId, row);
    closeView(); UI().openStored(localId);
  }

  // ---------- suggesting ----------
  const TELL_KEY = 'tcg_suggest_tell_chat_v1';
  const cardsText = list => list.slice(0, 4).map(c => `「${C().title(c)}」×${c.count}`).join('、') + (list.length > 4 ? ` ほか${list.length - 4}種` : '');
  // The suggestion itself is already saved, so a failure here is only reported.
  async function tellChat(gid, row, id, outs, ins, why) {
    const lines = ['構築提案したよ'];
    if (outs.length) lines.push('抜く：' + cardsText(outs));
    if (ins.length) lines.push('入れる：' + cardsText(ins));
    if (why.trim()) lines.push('理由：' + why.trim());
    lines.push(`${location.origin + location.pathname}?deck=${row.code}&suggest=${id}`);
    try { await rpc('send_message', { gid, cid: crypto.randomUUID(), msg: lines.join('\n'), attached: [] }); }
    catch (e) { window.alert('提案は届きましたが、チャットには出せませんでした。'); }
  }
  function openSuggest(row) {
    const { d, body, msg } = dialog('deck-suggest-dialog', '構築提案');
    const data = row.data || {}, snaps = data.cardSnapshots || {};
    const counts = new Map(); (data.cards || []).forEach(c => counts.set(c.cardKey, (counts.get(c.cardKey) || 0) + 1));
    const outs = new Map(), ins = new Map();
    const stepper = (get, set, max) => {
      const box = el('div', 'suggest-stepper'); const n = el('span', '', String(get()));
      box.append(btn('−', 'suggest-step', () => { set(Math.max(0, get() - 1)); n.textContent = get(); refresh(); }, '1枚減らす'), n,
        btn('＋', 'suggest-step', () => { set(Math.min(max, get() + 1)); n.textContent = get(); refresh(); }, '1枚増やす'));
      return box;
    };
    body.append(el('h4', '', '抜くカード（OUT）'), el('p', 'share-note', '抜いたほうがいいカードの枚数を選んでください。'));
    const outGrid = el('div', 'suggest-pick-grid');
    // 並べ替え（デッキの中のカード）。並びはこの端末で覚えておく。
    const OUT_SORT_KEY = 'tcg_suggest_out_sort_v1';
    let outOrder = 'cost-asc';
    try { outOrder = localStorage.getItem(OUT_SORT_KEY) || outOrder; } catch (e) { /* default */ }
    const byId = new Map((typeof allCards !== 'undefined' ? allCards : []).map(c => [String(c.id), c]));
    const outEntries = [...counts].map(([key, n]) => { const snap = snaps[key] || {}; return { key, n, snap, card: byId.get(String(snap.id)) || { ...snap, id: snap.id || 0 } }; });
    function drawOut() {
      outGrid.replaceChildren();
      const order = window.TCGCardSort ? window.TCGCardSort.sort(outEntries.map(e => e.card), outOrder) : outEntries.map(e => e.card);
      const rank = new Map(order.map((c, i) => [c, i]));
      outEntries.slice().sort((x, y) => rank.get(x.card) - rank.get(y.card)).forEach(({ key, n }) => {
        const snap = snaps[key] || {}; const tile = el('div', 'suggest-pick');
        const img = el('img'); img.alt = ''; img.loading = 'lazy'; if (snap.image_url) img.src = snap.image_url;
        tapToOpen(img, { key, name: snap.name, code: snap.product_code, image: snap.image_url });
        tile.append(img, el('span', 'suggest-name', C().shownTitle(snap)), stepper(() => outs.get(key)?.count || 0, v => {
          if (v) outs.set(key, { key, count: v, name: snap.name, code: snap.product_code, image: snap.image_url }); else outs.delete(key);
        }, n));
        outGrid.append(tile);
      });
    }
    drawOut();
    if (window.TCGCardSort) {
      const row = el('div', 'suggest-sortrow'); row.append(el('span', 'share-note', `${counts.size}種類`), window.TCGCardSort.select(outOrder, v => {
        outOrder = v; try { localStorage.setItem(OUT_SORT_KEY, v); } catch (e) { /* not kept */ } drawOut(); }));
      body.append(row);
    }
    body.append(outGrid);
    body.append(el('h4', '', '入れるカード（IN）'));
    // Phones: long press a card, slide up for one more, down for one fewer (tapping it opens the detail).
    const holdSteps = grid => window.TCGHoldSwipe?.attach(grid, {
      selector: '.suggest-pick',
      hint: t => { const n = Number(t.querySelector('.suggest-count, .suggest-stepper span')?.textContent) || 0; return { up: '▲ ＋1', down: n ? '▼ −1' : '▼ 0枚', downOff: !n }; },
      step: (t, dir) => t.querySelector(`.suggest-step[aria-label="${dir > 0 ? '1枚増やす' : '1枚減らす'}"]`)?.click()
    });
    const inGrid = el('div', 'suggest-pick-grid');
    const pick = btn('＋ カードを選ぶ', 'share-secondary', () => {
      if (!window.TCGCardPicker) return;
      window.TCGCardPicker.open({ max: 20, title: '入れるカードを選ぶ', holdPick: true, initial: [...ins.values()].map(i => i.info),
        doneLabel: n => `${n}種類を選ぶ`, emptyLabel: '選ばない',
        onDone: list => { const next = new Map(); list.forEach(info => next.set(info.key, ins.get(info.key) || { info, count: 1 })); ins.clear(); next.forEach((v, k) => ins.set(k, v)); drawIns(); refresh(); } });
    });
    function drawIns() {
      inGrid.replaceChildren();
      ins.forEach((v, key) => {
        const tile = el('div', 'suggest-pick'); const img = el('img'); img.alt = ''; if (v.info.image) img.src = v.info.image;
        tapToOpen(img, v.info);
        tile.append(img, el('span', 'suggest-name', v.info.name), stepper(() => v.count, n => { v.count = n; if (!n) { ins.delete(key); drawIns(); } }, 99));
        inGrid.append(tile);
      });
    }
    body.append(inGrid, pick);
    holdSteps(outGrid); holdSteps(inGrid);
    body.querySelectorAll('h4').forEach(h => { if (/（OUT）|（IN）/.test(h.textContent)) h.append(el('span', 'hold-note-inline', '長押し：上下で枚数を増減')); });
    const reason = el('textarea', 'suggest-why'); reason.maxLength = 500; reason.rows = 3; reason.placeholder = '提案の理由（例：序盤の動きを安定させたい）';
    body.append(el('h4', '', '理由'), reason);
    // Also tell the group's chat (the one that is open, else the first group we share the deck in).
    const joined = (row.my_group_ids || []).map(id => myGroups().find(g => g.id === id)).filter(Boolean);
    const openId = window.TCGGroups?.state().currentId, target = joined.find(g => g.id === openId) || joined[0] || null;
    const tellBox = el('label', 'trade-switch'), tell = el('input'); tell.type = 'checkbox';
    try { tell.checked = localStorage.getItem(TELL_KEY) !== '0'; } catch (e) { tell.checked = true; }
    if (target) {
      const t = el('span'); t.append(el('strong', '', `「${target.name}」のチャットにも出す`), el('small', '', 'チャットの人にも、提案の内容と理由が見えます。'));
      tellBox.append(tell, t); body.append(tellBox);
      tell.addEventListener('change', () => { try { localStorage.setItem(TELL_KEY, tell.checked ? '1' : '0'); } catch (e) { /* not remembered */ } });
    }
    const send = btn('提案を送る', 'share-primary', async () => {
      send.disabled = true; msg('送っています…');
      try {
        const pack = m => [...m.values()].map(v => (v.info ? { key: v.info.key, count: v.count, name: v.info.name, code: v.info.code, image: v.info.image } : v));
        const id = await rpc('suggest_cards', { deck_code: row.code, out_cards: pack(outs), in_cards: pack(ins), why: reason.value, my_name: myName(namesFor(row)) });
        if (target && tell.checked) await tellChat(target.id, row, id, pack(outs), pack(ins), reason.value);
        d.close(); const mineBox = document.querySelector('#deck-share-view .deck-view-mine'); if (mineBox) drawMySuggestions(row, mineBox);
      } catch (e) { msg(friendly(e), true); send.disabled = false; }
    });
    function refresh() { send.disabled = !outs.size && !ins.size; }
    body.append(send); refresh();
    if (!d.open) d.showModal();
  }

  // ---------- chat card ----------
  const previewRows = new Map(); // code → the deck, once loaded
  function chatPreview(code, suggestion) {
    const b = btn('', 'chat-deck', () => openView(code), suggestion ? '構築提案のデッキを開く' : '共有されたデッキを開く');
    const img = el('img'); img.alt = ''; const text = el('span', 'chat-deck-text');
    const fill = row => {
      if (row.cover_image) img.src = row.cover_image; else img.remove();
      text.replaceChildren(el('strong', '', row.name), el('small', '', suggestion ? 'タップでデッキを開く' : `${row.owner_name || '名前なし'}さん・${countText(row)}`));
      if (suggestion || !row.data) return;
      // What the deck is about, at a glance: the hero cards and the start of the concept.
      const deck = deckOf(row), heroes = C().heroes(deck).map(k => deck.cardSnapshots[k]).filter(Boolean).slice(0, 4), concept = C().concept(deck).trim();
      if (concept) text.append(el('span', 'chat-deck-concept', concept));
      if (heroes.length > 1) {
        const strip = el('span', 'chat-deck-heroes');
        heroes.forEach(snap => { const h = el('img'); h.alt = C().shownTitle(snap); if (snap.image_url) h.src = snap.image_url; strip.append(h); });
        text.append(strip);
      }
    };
    text.append(el('strong', '', 'デッキ'), el('small', '', '読み込み中…'));
    b.append(img, text);
    const ready = previewRows.get(code); // seen before: drawn at once, without 「読み込み中…」
    if (ready) { fill(ready); return b; }
    let p = previews.get(code);
    if (!p) { p = rpc('get_shared_deck', { deck_code: code }); previews.set(code, p); p.catch(() => previews.delete(code)); }
    p.then(row => {
      previewRows.set(code, row);
      // The deck's card grows when it is filled in: the messages on screen stay where they are.
      const list = b.closest('.chat-list'), end = list && list.scrollHeight - list.scrollTop - list.clientHeight, before = b.offsetHeight, html = b.outerHTML, msg = b.closest('.chat-msg');
      const above = list && b.getBoundingClientRect().top < list.getBoundingClientRect().top;
      fill(row);
      if (msg && msg._sig) msg._sig = msg._sig.replace(html, () => b.outerHTML); // chat.js: this message is up to date
      if (list && end < 80) list.scrollTop = list.scrollHeight; else if (above) list.scrollTop += b.offsetHeight - before;
    }, () => { img.remove(); text.replaceChildren(el('strong', '', 'デッキ'), el('small', '', '見られないデッキです')); });
    return b;
  }

  // ---------- みんなのデッキ ----------
  async function openPublic() {
    const box = overlay(); box.hidden = false; box.replaceChildren();
    document.body.classList.add('deck-view-open');
    const head = el('header', 'deck-view-head');
    head.append(btn('〈', 'deck-view-back', closeView, '閉じる'));
    const title = el('div', 'deck-view-title'); title.append(el('h2', '', 'みんなのデッキ'), el('span', 'deck-view-owner', '「全体公開」にしたデッキが新しい順に並びます。'));
    head.append(title);
    const search = el('input', 'deck-public-search'); search.type = 'search'; search.placeholder = 'デッキ名・作った人で探す'; search.autocomplete = 'off';
    const grid = el('div', 'deck-public-grid');
    box.append(head, search, grid);
    let last = null, timer, turn = 0;
    async function load(append) {
      const mine = append ? turn : ++turn; // an older search that answers late is ignored
      window.TCGEndless.stop(grid);
      if (!append) { grid.replaceChildren(el('p', 'share-note', '読み込み中…')); last = null; }
      try {
        const rows = (await rpc('list_public_decks', { q: search.value.trim() || null, before: last })) || [];
        if (mine !== turn) return;
        if (!append) grid.replaceChildren();
        if (!rows.length && !append) grid.append(el('p', 'share-note', '公開されているデッキはまだありません。'));
        rows.forEach(r => {
          const b = btn('', 'deck-public-item', () => openView(r.code), r.name);
          const img = el('img'); img.alt = ''; img.loading = 'lazy'; if (r.cover_image) img.src = r.cover_image;
          const text = el('span', 'deck-public-text'); text.append(el('strong', '', r.name), el('small', '', `${r.owner_name || '名前なし'}・${r.card_count}枚`));
          b.append(img, text); grid.append(b);
        });
        if (rows.length) last = rows[rows.length - 1].updated_at;
        if (rows.length >= 30) window.TCGEndless.watch(grid, () => load(true));
      } catch (e) {
        if (mine !== turn) return;
        if (!append) { grid.replaceChildren(el('p', 'share-note', friendly(e))); return; }
        const retry = btn('続きを読み込めませんでした。もう一度', 'share-secondary', () => { retry.remove(); load(true); }); grid.append(retry);
      }
    }
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(false), 250); });
    load(false);
  }

  // ---------- deck list 「⋯」 menu ----------
  function menuItems(deck) {
    if (!user) return [{ label: '共有・共同編集', sub: 'ログインが必要です', onClick: () => window.TCGAccount?.open() }];
    const row = shares.get(deck.id);
    if (row && row.role === 'editor') return [{ label: 'リンクをコピー', sub: `${row.owner_name || '持ち主'}さんのデッキ`, onClick: () => copy(deckUrl(row.code)) }];
    const n = row ? (row.editor_ids || []).length : 0;
    const items = [
      { label: '公開範囲', sub: VIS[row ? row.visibility : 'private'], onClick: () => openShareDialog(deck.id) },
      { label: '共同編集', sub: n ? `${n}人` : 'なし', onClick: () => openEditorsDialog(deck.id) }];
    if (row) items.push({ label: 'リンクをコピー', onClick: () => copy(deckUrl(row.code)) });
    return items;
  }
  function listNote(id) {
    const row = shares.get(id); if (!row) return '';
    if (row.role === 'editor') return `${row.owner_name || '持ち主'}さんと共同編集`;
    const n = (row.editor_ids || []).length;
    return [row.visibility !== 'private' ? '公開：' + VIS[row.visibility] : '', n ? `共同編集${n}人` : ''].filter(Boolean).join('・');
  }
  function deleteNote(id) { const row = shares.get(id); return !row ? '' : row.role === 'owner' ? '\n共有リンクも使えなくなり、届いた構築提案も消えます。' : '\nあなたの一覧から消えるだけで、持ち主のデッキは残ります。'; }
  document.addEventListener('tcg:deck-deleted', async e => {
    const id = e.detail && e.detail.id, row = shares.get(id); if (!row) return;
    shares.delete(id); setBase(id, null);
    if (row.role === 'owner') { try { await rpc('unshare_deck', { sid: row.id }); } catch (err) { /* already gone */ } }
  });

  // ---------- wiring ----------
  document.addEventListener('tcg:auth', e => {
    const next = e.detail && e.detail.user ? e.detail.user : null;
    if ((next && next.id) === (user && user.id)) { user = next; return; }
    user = next; refreshMine();
  });
  document.addEventListener('tcg:deck-opened', e => onOpened(e.detail.deck));
  document.addEventListener('tcg:deck-saved', e => onSaved(e.detail.deck));
  document.addEventListener('tcg:groups', () => { const cur = UI()?.current(); if (cur) drawBar(cur); fixNames(); });
  function start() {
    document.querySelectorAll('[data-tab="deck"], [data-tab="home"]').forEach(b => b.addEventListener('click', checkCoDecks));
    setInterval(() => { if (document.visibilityState === 'visible') checkCoDecks(); }, 60000);
    $('deck-public-open')?.addEventListener('click', openPublic);
    const code = new URLSearchParams(location.search).get('deck');
    if (code && /^[A-Za-z0-9]{10}$/.test(code)) openView(code.toUpperCase());
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.TCGDeckShare = { open: openView, openPublic, chatPreview, refresh: refreshMine, menuItems, listNote, deleteNote,
    openSettings: openShareDialog, openEditors: openEditorsDialog, _shares: () => shares };
})();
