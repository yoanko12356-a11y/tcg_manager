/* Group chat (Stage 2 step 4). Text and cards attached from the card search, live updates,
   manual resend for messages that could not be sent, unsend / remove, LINE-style read counts,
   and unread counts for the group list and the グループ nav button.
   Data rules live in supabase/003_chat.sql. */
(function () {
  'use strict';
  const OUTBOX_KEY = 'tcg_chat_outbox_v1';
  const PAGE = 50, MAX_CARDS = 10, MAX_LENGTH = 2000;
  const COLS = 'id,group_id,sender_id,client_id,body,cards,created_at,deleted_at,deleted_by';
  const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

  let me = null;                      // signed-in user id
  let chat = null;                    // the open chat (one at a time)
  let unread = {}, unreadListeners = [], watcher = null, watcherClient = null;
  let latest = {}; // group id -> newest message, for the previews on the home screen

  // ---------- helpers ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(text, cls, onClick, label) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const client = () => window.TCGCloud.client();
  function friendly(error) {
    const text = String((error && error.message) || error || '');
    if (/fetch|network|Failed to load|offline/i.test(text)) return '通信できませんでした。';
    if (/schema cache|does not exist|PGRST20[2-5]/i.test(text + (error && error.code))) return 'チャットの準備ができていません（データベースの初期設定待ち）。';
    if (/group_messages_body_check/.test(text)) return `メッセージは${MAX_LENGTH}文字までです。`;
    return text || 'うまくいきませんでした。';
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  const pad = n => String(n).padStart(2, '0');
  const timeText = iso => { const d = new Date(iso); return `${d.getHours()}:${pad(d.getMinutes())}`; };
  const dayKey = iso => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  function dayText(iso) {
    const d = new Date(iso), now = new Date();
    const label = `${d.getMonth() + 1}月${d.getDate()}日(${WEEK[d.getDay()]})`;
    if (dayKey(iso) === dayKey(now.toISOString())) return '今日';
    return d.getFullYear() === now.getFullYear() ? label : `${d.getFullYear()}年${label}`;
  }

  // ---------- outbox (messages not yet confirmed by the server) ----------
  function readOutbox() { try { const v = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function writeOutbox(items) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(items)); } catch (e) { /* storage full: keep in memory */ } }
  let outbox = readOutbox().map(item => ({ ...item, status: 'failed' })); // after a reload, the user decides to resend
  function saveOutbox() { writeOutbox(outbox.filter(i => i.owner === me)); }

  // ---------- card attachments ----------
  function cardInfo(card) {
    const C = window.TCGDeckCore;
    const snap = C ? C.snapshot(card) : {};
    return { key: C ? C.cardKey(card) : String(card.id), name: C ? C.title(card) : String(card.name || ''),
      code: snap.product_code || '', image: card.image_url || card.image || card.img || '' };
  }
  function findCard(info) {
    if (typeof allCards === 'undefined' || !window.TCGDeckCore) return null;
    return allCards.find(c => window.TCGDeckCore.cardKey(c) === info.key) || null;
  }
  function openCard(info) {
    const card = findCard(info);
    if (card && typeof openCardModal === 'function') openCardModal(card);
  }
  function cardTile(info, extra) {
    const tile = btn('', 'chat-card', () => openCard(info), `${info.name || 'カード'}の詳細`);
    const img = el('img'); img.alt = ''; img.loading = 'lazy';
    if (info.image) img.src = info.image; else img.classList.add('chat-card-noimage');
    img.addEventListener('error', () => { img.removeAttribute('src'); img.classList.add('chat-card-noimage'); }, { once: true });
    tile.append(img, el('span', 'chat-card-name', info.name || '（不明なカード）'));
    if (extra) tile.append(extra);
    return tile;
  }

  // ---------- the open chat ----------
  function memberOf(uid) { return chat && chat.members.find(m => m.user_id === uid); }
  function nameOf(uid) {
    const m = memberOf(uid);
    if (!m) return '退会したメンバー';
    return m.left_at ? `${m.display_name}（退会）` : m.display_name;
  }
  function avatarOf(uid) {
    const m = memberOf(uid), name = m ? m.display_name : '?';
    if (m && m.avatar_url) {
      const img = el('img', 'chat-avatar'); img.src = m.avatar_url; img.alt = ''; img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.replaceWith(el('span', 'chat-avatar chat-avatar-initial', name.charAt(0))), { once: true });
      return img;
    }
    return el('span', 'chat-avatar chat-avatar-initial', String(name).trim().charAt(0) || '?');
  }
  function sorted() { return [...chat.messages.values()].sort((a, b) => a.id - b.id); }
  function lastId() { let n = 0; for (const id of chat.messages.keys()) n = Math.max(n, id); return n; }
  function readCount(msg) {
    let n = 0;
    for (const [uid, last] of chat.reads) if (uid !== msg.sender_id && last >= msg.id) n++;
    return n;
  }
  function put(msg) {
    if (!chat || msg.group_id !== chat.gid) return;
    chat.messages.set(Number(msg.id), { ...msg, id: Number(msg.id) });
    noteLatest(msg);
    // A message the server has is no longer waiting in the outbox.
    const i = outbox.findIndex(o => o.cid === msg.client_id && msg.sender_id === me);
    if (i >= 0) { outbox.splice(i, 1); saveOutbox(); }
  }

  async function fetchPage(beforeId) {
    const c = await client();
    let q = c.from('group_messages').select(COLS).eq('group_id', chat.gid);
    if (beforeId) q = q.lt('id', beforeId);
    const { data, error } = await q.order('id', { ascending: false }).limit(PAGE);
    if (error) throw error;
    return data || [];
  }
  async function fetchReads() {
    const c = await client();
    const { data, error } = await c.from('group_reads').select('user_id,last_read_id').eq('group_id', chat.gid);
    if (error) throw error;
    chat.reads = new Map((data || []).map(r => [r.user_id, Number(r.last_read_id)]));
  }
  async function refresh() {
    const gid = chat && chat.gid; if (!gid) return;
    chat.loading = true; draw();
    try {
      const rows = await fetchPage(null);
      if (!chat || chat.gid !== gid) return;
      if (!chat.loaded) chat.hasMore = rows.length === PAGE;
      rows.forEach(put); await fetchReads(); chat.error = ''; chat.loaded = true;
    } catch (e) { if (chat && chat.gid === gid) chat.error = friendly(e); }
    if (!chat || chat.gid !== gid) return;
    chat.loading = false; draw({ stick: true }); markRead();
  }
  async function loadOlder() {
    if (!chat || chat.loadingOlder || !chat.hasMore) return;
    const gid = chat.gid, list = chat.list, before = list ? list.scrollHeight - list.scrollTop : 0;
    chat.loadingOlder = true; draw();
    try {
      const first = sorted()[0];
      const rows = await fetchPage(first ? first.id : null);
      if (!chat || chat.gid !== gid) return;
      rows.forEach(put); chat.hasMore = rows.length === PAGE;
    } catch (e) { if (chat) chat.error = friendly(e); }
    if (!chat || chat.gid !== gid) return;
    chat.loadingOlder = false; draw();
    if (chat.list) chat.list.scrollTop = chat.list.scrollHeight - before;
  }

  // Live updates for the open group. If the connection drops, everything is fetched again on reconnect.
  async function subscribe() {
    const gid = chat.gid, c = await client();
    if (!chat || chat.gid !== gid || typeof c.channel !== 'function') return;
    const filter = 'group_id=eq.' + gid;
    const channel = c.channel('chat:' + gid)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages', filter }, p => { put(p.new); draw({ arrived: p.new.sender_id !== me }); markRead(); })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'group_messages', filter }, p => { put(p.new); draw(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'group_reads', filter }, p => {
        if (p.new && p.new.user_id) { chat.reads.set(p.new.user_id, Number(p.new.last_read_id)); draw(); }
      })
      .subscribe(status => {
        if (!chat || chat.channel !== channel) return;
        if (status === 'SUBSCRIBED') { if (chat.connection === 'lost') refresh(); chat.connection = 'ok'; }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') chat.connection = 'lost';
        draw();
      });
    chat.channel = channel; chat.channelClient = c;
  }

  let readTimer = null;
  function nearBottom() { const l = chat && chat.list; return !l || l.scrollHeight - l.scrollTop - l.clientHeight < 80; }
  function markRead() {
    if (!chat || document.visibilityState === 'hidden' || !chat.root || !chat.root.isConnected || !nearBottom()) return;
    const id = lastId(), mine = chat.reads.get(me) || 0;
    unread[chat.gid] = 0; emitUnread();
    if (!id || id <= mine) return;
    chat.reads.set(me, id);
    clearTimeout(readTimer);
    const gid = chat.gid;
    readTimer = setTimeout(async () => {
      try { const c = await client(); await c.rpc('mark_read', { gid, mid: id }); } catch (e) { /* retried on the next read */ }
    }, 400);
  }

  // ---------- sending ----------
  function send() {
    const body = chat.draft.replace(/\s+$/, '');
    if (!body.trim() && !chat.attach.length) return;
    if (body.length > MAX_LENGTH) { chat.notice = `メッセージは${MAX_LENGTH}文字までです（今 ${body.length}文字）。`; draw(); return; }
    const item = { cid: uuid(), gid: chat.gid, owner: me, body, cards: chat.attach.slice(), created: new Date().toISOString(), status: 'sending' };
    outbox.push(item); saveOutbox();
    chat.draft = ''; chat.attach = []; chat.notice = '';
    draw({ stick: true, composer: true });
    deliver(item);
  }
  async function deliver(item) {
    item.status = 'sending'; item.error = ''; draw();
    try {
      const c = await client();
      const { data, error } = await c.rpc('send_message', { gid: item.gid, cid: item.cid, msg: item.body, attached: item.cards });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (row && row.id) put(row);
      const i = outbox.indexOf(item); if (i >= 0) outbox.splice(i, 1);
    } catch (e) { item.status = 'failed'; item.error = friendly(e); }
    saveOutbox(); draw({ stick: true }); markRead();
  }
  function discard(item) { const i = outbox.indexOf(item); if (i >= 0) outbox.splice(i, 1); saveOutbox(); draw(); }
  async function removeMessage(msg) {
    const mine = msg.sender_id === me;
    if (!window.confirm(mine ? 'このメッセージの送信を取り消しますか？\nメンバー全員の画面から消えます。' : `${nameOf(msg.sender_id)} さんのメッセージを削除しますか？\nメンバー全員の画面から消えます。`)) return;
    try {
      const c = await client();
      const { error } = await c.rpc('delete_message', { mid: msg.id });
      if (error) throw error;
      put({ ...msg, body: '', cards: [], deleted_at: new Date().toISOString(), deleted_by: me });
      chat.openActions = null; draw();
    } catch (e) { chat.notice = friendly(e); draw(); }
  }

  // ---------- drawing ----------
  function messageNode(msg, pending) {
    const mine = msg.sender_id === me;
    const row = el('div', 'chat-msg ' + (mine ? 'chat-mine' : 'chat-theirs'));
    if (!mine) row.append(avatarOf(msg.sender_id));
    const col = el('div', 'chat-col');
    if (!mine) col.append(el('span', 'chat-name', nameOf(msg.sender_id)));
    const line = el('div', 'chat-line');
    const bubble = el('div', 'chat-bubble');
    if (msg.deleted_at) {
      bubble.classList.add('chat-removed');
      bubble.textContent = msg.deleted_by === msg.sender_id ? 'メッセージの送信を取り消しました' : 'メッセージは削除されました';
    } else {
      if (msg.body) bubble.append(el('p', 'chat-text', msg.body));
      if (msg.cards && msg.cards.length) {
        const cards = el('div', 'chat-cards');
        msg.cards.forEach(info => cards.append(cardTile(info)));
        bubble.append(cards);
      }
    }
    const meta = el('div', 'chat-meta');
    if (pending) {
      meta.append(el('span', pending.status === 'failed' ? 'chat-failed' : 'chat-sending', pending.status === 'failed' ? '送信できませんでした' : '送信中…'));
    } else {
      if (mine && !msg.deleted_at) {
        const n = readCount(msg);
        if (n) meta.append(el('span', 'chat-read', activeCount() <= 2 ? '既読' : `既読 ${n}`));
      }
      meta.append(el('span', 'chat-time', timeText(msg.created_at)));
    }
    if (mine) line.append(meta, bubble); else line.append(bubble, meta);
    col.append(line);

    const canRemove = !pending && !msg.deleted_at && (mine || chat.can('delete_messages'));
    if (canRemove) {
      bubble.classList.add('chat-has-actions');
      bubble.tabIndex = 0;
      const toggle = e => { if (e.target.closest('.chat-card')) return; chat.openActions = chat.openActions === msg.id ? null : msg.id; draw(); };
      bubble.addEventListener('click', toggle);
      bubble.addEventListener('keydown', e => { if (e.key === 'Enter') toggle(e); });
      if (chat.openActions === msg.id) {
        const actions = el('div', 'chat-actions');
        if (msg.body) actions.append(btn('コピー', 'chat-action', () => { navigator.clipboard?.writeText(msg.body).catch(() => {}); chat.openActions = null; draw(); }));
        actions.append(btn(mine ? '送信取消' : '削除', 'chat-action chat-action-danger', () => removeMessage(msg)));
        col.append(actions);
      }
    }
    if (pending && pending.status === 'failed') {
      const actions = el('div', 'chat-actions');
      if (pending.error) actions.append(el('span', 'chat-error-text', pending.error));
      actions.append(btn('再送信', 'chat-action chat-action-primary', () => deliver(pending)), btn('削除', 'chat-action', () => discard(pending)));
      col.append(actions);
    }
    row.append(col);
    return row;
  }
  function activeCount() { return chat.members.filter(m => !m.left_at).length; }

  function draw(opts = {}) {
    if (!chat || !chat.root || !chat.root.isConnected) return;
    const list = chat.list, keep = !opts.stick && list ? list.scrollHeight - list.scrollTop : null, atBottom = nearBottom();
    // status
    chat.status.replaceChildren();
    if (chat.error) chat.status.append(el('span', 'chat-error-text', chat.error), btn('もう一度読み込む', 'chat-action', refresh));
    else if (chat.connection === 'lost') chat.status.append(el('span', 'chat-note', '接続が切れました。つながり直すと最新の内容を読み込みます。'));
    chat.status.hidden = !chat.status.childNodes.length;

    // messages
    list.replaceChildren();
    if (chat.hasMore) list.append(btn(chat.loadingOlder ? '読み込み中…' : '以前のメッセージを表示', 'chat-older', loadOlder));
    const msgs = sorted(), pend = outbox.filter(o => o.gid === chat.gid && o.owner === me);
    if (!msgs.length && !pend.length) list.append(el('p', 'chat-empty', chat.loading ? '読み込み中…' : chat.loaded ? 'まだメッセージがありません。最初のメッセージを送ってみましょう。' : ''));
    let day = '';
    for (const m of msgs) {
      if (dayKey(m.created_at) !== day) { day = dayKey(m.created_at); list.append(el('div', 'chat-day', dayText(m.created_at))); }
      list.append(messageNode(m, null));
    }
    for (const p of pend) {
      const fake = { id: -1, sender_id: me, body: p.body, cards: p.cards, created_at: p.created };
      if (dayKey(p.created) !== day) { day = dayKey(p.created); list.append(el('div', 'chat-day', dayText(p.created))); }
      list.append(messageNode(fake, p));
    }
    if (opts.stick || (atBottom && keep !== null) || (opts.arrived && atBottom)) list.scrollTop = list.scrollHeight;
    else if (keep !== null) list.scrollTop = list.scrollHeight - keep;
    chat.newPill.hidden = !(opts.arrived && !atBottom) && (chat.newPill.hidden || nearBottom());

    // composer
    chat.attachRow.replaceChildren();
    chat.attach.forEach((info, i) => {
      const x = btn('×', 'chat-attach-remove', () => { chat.attach.splice(i, 1); draw({ composer: true }); }, `${info.name}を外す`);
      const tile = el('div', 'chat-attach-item'); tile.append(cardTile(info), x);
      chat.attachRow.append(tile);
    });
    chat.attachRow.hidden = !chat.attach.length;
    chat.noticeBox.textContent = chat.notice || '';
    chat.noticeBox.hidden = !chat.notice;
    if (opts.composer || chat.input.value !== chat.draft) chat.input.value = chat.draft;
    chat.sendBtn.disabled = !chat.draft.trim() && !chat.attach.length;
    fitInput();
  }
  function fitInput() {
    const t = chat.input; t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 140) + 'px';
  }

  function build(container) {
    const root = el('div', 'chat');
    const status = el('div', 'chat-status'); status.hidden = true;
    const list = el('div', 'chat-list'); list.setAttribute('role', 'log'); list.setAttribute('aria-live', 'polite');
    list.addEventListener('scroll', () => { if (nearBottom()) { chat.newPill.hidden = true; markRead(); } if (list.scrollTop < 40 && chat.hasMore) loadOlder(); });
    const newPill = btn('新着メッセージ ↓', 'chat-new-pill', () => { list.scrollTop = list.scrollHeight; newPill.hidden = true; markRead(); });
    newPill.hidden = true;
    const composer = el('div', 'chat-composer');
    const attachRow = el('div', 'chat-attach-row'); attachRow.hidden = true;
    const noticeBox = el('p', 'chat-notice'); noticeBox.hidden = true;
    const bar = el('div', 'chat-bar');
    const cardBtn = btn('', 'chat-card-btn', openPicker, 'カードを添付');
    const cardIcon = el('img'); cardIcon.src = 'images/nav-collection.svg'; cardIcon.alt = '';
    cardBtn.append(cardIcon, el('span', '', 'カード'));
    const input = el('textarea', 'chat-input'); input.rows = 1; input.placeholder = 'メッセージを入力'; input.maxLength = MAX_LENGTH + 200;
    input.setAttribute('aria-label', 'メッセージ');
    input.addEventListener('input', () => { chat.draft = input.value; chat.sendBtn.disabled = !chat.draft.trim() && !chat.attach.length; fitInput(); });
    // Enter sends on a computer (Shift+Enter for a new line). On phones the keyboard's return key adds a new line.
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !coarse) { e.preventDefault(); send(); } });
    const sendBtn = btn('送信', 'chat-send', send);
    bar.append(cardBtn, input, sendBtn);
    composer.append(attachRow, noticeBox, bar);
    root.append(status, list, newPill, composer);
    container.append(root);
    Object.assign(chat, { root, status, list, newPill, attachRow, noticeBox, input, sendBtn });
  }

  // ---------- card picker ----------
  function openPicker() {
    let dialog = document.getElementById('chat-card-dialog');
    if (!dialog) { dialog = el('dialog', 'chat-picker'); dialog.id = 'chat-card-dialog'; document.body.append(dialog); }
    const picked = chat.attach.slice();
    dialog.replaceChildren();
    const head = el('div', 'chat-picker-head');
    head.append(el('h3', '', 'カードを添付'), btn('×', 'chat-picker-close', () => dialog.close(), '閉じる'));
    const search = el('input', 'chat-picker-search'); search.type = 'search'; search.placeholder = 'カード名・読み・型番・種族で検索'; search.autocomplete = 'off';
    const info = el('p', 'chat-picker-info');
    const grid = el('div', 'chat-picker-grid');
    const foot = el('div', 'chat-picker-foot');
    const done = btn('', 'chat-send', () => { chat.attach = picked.slice(0, MAX_CARDS); dialog.close(); draw({ composer: true }); chat.input.focus(); });
    foot.append(btn('キャンセル', 'chat-action', () => dialog.close()), done);
    const ready = typeof allCards !== 'undefined' && allCards.length && typeof matchesUnifiedSearch === 'function';
    let timer;
    function update() {
      done.textContent = picked.length ? `${picked.length}枚を添付` : '添付しない';
      grid.replaceChildren();
      if (!ready) { info.textContent = 'カードデータを読み込み中です。少し待ってから開き直してください。'; return; }
      const words = search.value.trim().split(/\s+/).map(w => normalizeQuery(w)).filter(Boolean);
      if (!words.length) {
        info.textContent = picked.length ? `選んだカード（最大${MAX_CARDS}枚）` : '検索して、送りたいカードを選んでください（最大10枚）。';
        picked.forEach(p => grid.append(pickTile(p, true)));
        return;
      }
      const seen = new Set(), hits = [];
      for (const card of allCards) {
        if (!matchesUnifiedSearch(card, words)) continue;
        const ci = cardInfo(card); if (seen.has(ci.key)) continue; seen.add(ci.key);
        hits.push(ci); if (hits.length >= 60) break;
      }
      info.textContent = hits.length ? (hits.length >= 60 ? '60件まで表示しています。言葉を足すと絞り込めます。' : `${hits.length}件`) : '一致するカードがありません。';
      hits.forEach(h => grid.append(pickTile(h, picked.some(p => p.key === h.key))));
    }
    function pickTile(ci, on) {
      const tile = btn('', 'chat-pick' + (on ? ' is-picked' : ''), () => {
        const i = picked.findIndex(p => p.key === ci.key);
        if (i >= 0) picked.splice(i, 1);
        else if (picked.length >= MAX_CARDS) { info.textContent = `添付できるのは${MAX_CARDS}枚までです。`; return; }
        else picked.push(ci);
        update();
      }, `${ci.name}を${on ? '外す' : '選ぶ'}`);
      const img = el('img'); img.alt = ''; img.loading = 'lazy'; if (ci.image) img.src = ci.image;
      img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
      tile.append(img, el('span', 'chat-card-name', ci.name), el('span', 'chat-pick-code', ci.code));
      if (on) tile.append(el('span', 'chat-pick-check', '✓'));
      return tile;
    }
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 150); });
    dialog.append(head, search, info, grid, foot);
    update();
    dialog.showModal();
    search.focus();
  }

  // ---------- newest message per group (home screen previews) ----------
  function noteLatest(msg, quiet) {
    if (!msg || !msg.group_id) return;
    const cur = latest[msg.group_id], id = Number(msg.id);
    if (cur && (cur.id > id || (cur.id === id && cur.deleted_at && !msg.deleted_at))) return;
    latest[msg.group_id] = { id, sender_id: msg.sender_id, body: msg.body || '', cards: Array.isArray(msg.cards) ? msg.cards.length : 0,
      created_at: msg.created_at, deleted_at: msg.deleted_at || null };
    if (!quiet) document.dispatchEvent(new CustomEvent('tcg:unread'));
  }
  async function refreshLatest() {
    const groups = (window.TCGGroups && window.TCGGroups.state().groups) || [];
    if (!me || !groups.length) return;
    try {
      const c = await client();
      const rows = await Promise.all(groups.map(g => c.from('group_messages').select(COLS).eq('group_id', g.id)
        .order('id', { ascending: false }).limit(1).then(r => (r.error ? null : (r.data || [])[0]))));
      latest = {};
      rows.forEach(m => { if (m) noteLatest(m, true); });
      document.dispatchEvent(new CustomEvent('tcg:unread'));
    } catch (e) { /* previews just stay as they were */ }
  }

  // ---------- unread counts (group list and nav) ----------
  function emitUnread() {
    const total = Object.values(unread).reduce((a, b) => a + (b || 0), 0);
    document.querySelectorAll('.header-nav-btn[data-tab="group"], .app-bottom-nav-btn[data-tab="group"]').forEach(b => {
      let dot = b.querySelector('.nav-unread');
      if (!total) { if (dot) dot.remove(); return; }
      if (!dot) { dot = el('span', 'nav-unread'); b.append(dot); }
      dot.textContent = total > 99 ? '99+' : String(total);
    });
    unreadListeners.forEach(fn => { try { fn(); } catch (e) { /* ignore */ } });
    document.dispatchEvent(new CustomEvent('tcg:unread'));
  }
  async function refreshUnread() {
    if (!me) return;
    try {
      const c = await client();
      const { data, error } = await c.rpc('my_unread_counts');
      if (error) throw error;
      unread = {};
      (data || []).forEach(r => { unread[r.group_id] = Number(r.unread) || 0; });
      refreshLatest();
      if (chat && chat.root && chat.root.isConnected && nearBottom() && document.visibilityState !== 'hidden') unread[chat.gid] = 0;
      emitUnread();
    } catch (e) { /* chat tables may not exist yet; badges just stay hidden */ }
  }
  async function watch() {
    const c = await client();
    if (typeof c.channel !== 'function' || watcher) return;
    watcherClient = c;
    watcher = c.channel('chat-unread')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages' }, p => {
        const m = p.new;
        noteLatest(m, true);
        if (!m || m.sender_id === me) { document.dispatchEvent(new CustomEvent('tcg:unread')); return; }
        if (chat && chat.gid === m.group_id && chat.root && chat.root.isConnected && nearBottom() && document.visibilityState !== 'hidden') { document.dispatchEvent(new CustomEvent('tcg:unread')); return; }
        unread[m.group_id] = (unread[m.group_id] || 0) + 1; emitUnread();
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'group_messages' }, p => {
        const m = p.new, cur = m && latest[m.group_id];
        if (cur && cur.id === Number(m.id) && m.deleted_at) { cur.deleted_at = m.deleted_at; cur.body = ''; cur.cards = 0; document.dispatchEvent(new CustomEvent('tcg:unread')); }
      })
      .subscribe(status => { if (status === 'SUBSCRIBED') refreshUnread(); });
  }
  function unwatch() {
    if (watcher && watcherClient) watcherClient.removeChannel(watcher);
    watcher = null; watcherClient = null; unread = {}; latest = {}; emitUnread();
  }

  // ---------- public ----------
  // Shows the chat for a group inside `container`. Calling it again for the same group keeps
  // the messages, the draft and the live connection; it only redraws.
  function mount(container, group, opts) {
    if (!me) return;
    if (!chat || chat.gid !== group.id) {
      close();
      chat = { gid: group.id, members: group.members || [], can: opts.can, messages: new Map(), reads: new Map(), hasMore: false,
        loaded: false, loading: false, loadingOlder: false, error: '', notice: '', draft: '', attach: [], openActions: null, connection: 'ok' };
      build(container); later(() => draw({ stick: true }));
      refresh(); subscribe().catch(() => { chat && (chat.connection = 'lost'); });
      return;
    }
    chat.members = group.members || chat.members; chat.can = opts.can;
    build(container); later(() => draw({ stick: true, composer: true }));
  }
  // The group screen attaches the container after mount() returns, so draw once it is on the page.
  function later(fn) { (window.requestAnimationFrame || setTimeout)(fn); }
  function close() {
    if (chat && chat.channel && chat.channelClient) chat.channelClient.removeChannel(chat.channel);
    chat = null;
  }

  document.addEventListener('tcg:auth', e => {
    const id = e.detail && e.detail.user ? e.detail.user.id : null;
    if (id === me) return;
    close(); unwatch(); me = id;
    if (me) { refreshUnread(); watch().catch(() => {}); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !me) return;
    refreshUnread();
    if (chat && chat.root && chat.root.isConnected) refresh();
  });
  document.addEventListener('tcg:groups', () => { if (me) refreshLatest(); });
  window.addEventListener('online', () => { if (me) { refreshUnread(); if (chat && chat.root && chat.root.isConnected) refresh(); } });

  window.TCGChat = {
    mount, close,
    unreadFor: gid => unread[gid] || 0,
    latestFor: gid => latest[gid] || null,
    onUnread: fn => { unreadListeners.push(fn); }
  };
})();
