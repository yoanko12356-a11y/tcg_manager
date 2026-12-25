/* Group chat (Stage 2 step 4). Text and cards attached from the card search, live updates,
   manual resend for messages that could not be sent, unsend / remove, LINE-style read counts,
   and unread counts for the group list and the グループ nav button.
   Data rules live in supabase/003_chat.sql. */
(function () {
  'use strict';
  const OUTBOX_KEY = 'tcg_chat_outbox_v1';
  const PAGE = 50, MAX_CARDS = 10, MAX_LENGTH = 2000;
  const COLS = 'id,group_id,sender_id,client_id,body,cards,created_at,deleted_at,deleted_by';
  // Quoting needs supabase/013_chat_reply.sql. Until it has been run, the chat works as before without it.
  let replyOn = true;
  const cols = () => replyOn ? COLS + ',reply_to' : COLS;
  const missingReply = error => /reply_to|42703/.test(String((error && error.message) || '') + (error && error.code));
  const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

  let me = null;                      // signed-in user id
  let chat = null;                    // the open chat (one at a time)
  let unread = {}, unreadListeners = [], watcher = null, watcherClient = null, unreadKnown = false;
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
    return { key: C ? C.cardKey(card) : String(card.id), full: card.name, name: C ? C.title(card) : String(card.name || ''),
      code: snap.product_code || '', image: card.image_url || card.image || card.img || '' };
  }
  function findCard(info) {
    if (typeof allCards === 'undefined' || !window.TCGDeckCore) return null;
    return allCards.find(c => window.TCGDeckCore.cardKey(c) === info.key) || null;
  }
  function openCard(info, actions) {
    const card = findCard(info);
    if (!card || typeof openCardModal !== 'function') return;
    // The detail screen takes the same shape as the search results (image / code / price / cardData).
    const snap = window.TCGDeckCore ? window.TCGDeckCore.snapshot(card) : {};
    openCardModal({ image: card.image_url || card.image || card.img || info.image || '', name: card.name, code: snap.product_code || info.code || '', price: '¥—', cardData: card, actions });
  }
  function makeDeck(infos) {
    const cards = infos.map(findCard).filter(Boolean);
    if (!cards.length) { window.alert('カードの情報を読み込めませんでした。少し待ってからもう一度押してください。'); return; }
    window.TCGDeckUI.createDeckWith(cards);
  }
  // actions(): buttons to show in the card's detail.
  function cardTile(info, extra, actions) {
    const tile = btn('', 'chat-card', () => openCard(info, actions && actions()), `${info.name || 'カード'}の詳細`);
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
    let q = c.from('group_messages').select(cols()).eq('group_id', chat.gid);
    if (beforeId) q = q.lt('id', beforeId);
    const { data, error } = await q.order('id', { ascending: false }).limit(PAGE);
    if (error && replyOn && missingReply(error)) { replyOn = false; return fetchPage(beforeId); }
    if (error) throw error;
    return data || [];
  }
  // Quoted messages that are not on the screen yet (older than the loaded pages) are fetched on their own.
  async function fetchQuoted() {
    if (!chat || !replyOn) return;
    const gid = chat.gid;
    const ids = [...new Set(sorted().map(m => m.reply_to).filter(id => id && !chat.messages.has(Number(id)) && !chat.quoted.has(Number(id))))];
    if (!ids.length) return;
    ids.forEach(id => chat.quoted.set(Number(id), null)); // asked for; null until it arrives
    try {
      const c = await client();
      const { data, error } = await c.from('group_messages').select(cols()).eq('group_id', gid).in('id', ids);
      if (error) throw error;
      if (!chat || chat.gid !== gid) return;
      (data || []).forEach(m => chat.quoted.set(Number(m.id), { ...m, id: Number(m.id) }));
      draw();
    } catch (e) { if (chat && chat.gid === gid) ids.forEach(id => chat.quoted.delete(Number(id))); }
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
    chat.loading = false; draw({ stick: true }); markRead(); fetchQuoted();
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
    fetchQuoted();
  }

  // Live updates for the open group. If the connection drops, everything is fetched again on reconnect.
  async function subscribe() {
    const gid = chat.gid, c = await client();
    if (!chat || chat.gid !== gid || typeof c.channel !== 'function') return;
    const filter = 'group_id=eq.' + gid;
    const channel = c.channel('chat:' + gid)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages', filter }, p => { put(p.new); draw({ arrived: p.new.sender_id !== me }); markRead(); fetchQuoted(); })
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
    const item = { cid: uuid(), gid: chat.gid, owner: me, body, cards: chat.attach.slice(), reply: chat.reply || null, created: new Date().toISOString(), status: 'sending' };
    outbox.push(item); saveOutbox();
    chat.draft = ''; chat.attach = []; chat.notice = ''; chat.reply = null; chat.mention = null; chat.mentionBox.hidden = true;
    draw({ stick: true, composer: true });
    deliver(item);
  }
  async function deliver(item) {
    item.status = 'sending'; item.error = ''; draw();
    try {
      const c = await client();
      const args = { gid: item.gid, cid: item.cid, msg: item.body, attached: item.cards };
      if (item.reply) args.reply = item.reply; // left out otherwise, so sending works before 013_chat_reply.sql
      const { data, error } = await c.rpc('send_message', args);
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
  // Links that are shown as a card below the text are left out of the text.
  function withoutCardLinks(body) {
    return String(body || '').replace(/https?:\/\/\S*[?&](?:deck=[A-HJ-NP-Z2-9]{10}|trade=[0-9a-f-]{36})\S*/g, '').trim();
  }
  // Build suggestions posted by deck-share.js carry ?deck=CODE&suggest=ID. Each member can hide them per chat.
  const isSuggestion = body => /[?&]deck=[A-HJ-NP-Z2-9]{10}&suggest=\d+/.test(String(body || ''));
  function hidesSuggestions(gid) {
    const g = window.TCGGroups && window.TCGGroups.state().groups.find(x => x.id === gid), mine = g && g.members.find(m => m.user_id === me);
    return Boolean(mine && mine.suggest_in_chat === false);
  }
  // ---------- mentions (@名前, @全員; mentions.js) ----------
  const isGroupChat = () => { const g = window.TCGGroups && window.TCGGroups.state().groups.find(x => x.id === chat.gid); return !g || g.kind !== 'dm'; };
  const memberNames = () => chat.members.map(m => m.display_name);
  const myName = () => { const m = memberOf(me); return m ? m.display_name : ''; };
  function textNode(text) {
    const p = el('p', 'chat-text'), M = window.TCGMentions;
    if (!M || !isGroupChat()) { p.textContent = text; return p; }
    M.parse(text, memberNames()).forEach(part => p.append(part.name
      ? el('span', 'chat-mention' + (part.name === M.ALL || part.name === myName() ? ' is-me' : ''), part.text) : document.createTextNode(part.text)));
    return p;
  }
  // The list of names over the input while 「@…」 is being typed.
  function drawMentions() {
    const box = chat.mentionBox, M = window.TCGMentions, input = chat.input;
    const at = M && isGroupChat() && document.activeElement === input && input.selectionStart === input.selectionEnd ? M.typing(input.value, input.selectionStart) : null;
    const people = at ? chat.members.filter(m => !m.left_at && m.user_id !== me) : [];
    const names = at ? M.suggest(at.query, [...people.map(m => m.display_name), ...(people.length > 1 ? [M.ALL] : [])]).slice(0, 20) : [];
    box.replaceChildren(); box.hidden = !names.length; chat.mention = names.length ? { ...at, names, on: 0 } : null;
    names.forEach((name, i) => {
      const who = people.find(m => m.display_name === name), b = btn('', 'chat-mention-pick' + (i ? '' : ' is-on'), () => pickMention(name));
      // keeps the keyboard open while the list is touched
      b.addEventListener('mousedown', e => e.preventDefault());
      b.append(who ? avatarOf(who.user_id) : el('span', 'chat-avatar chat-avatar-initial', '全'), el('span', '', name === M.ALL && !who ? '全員にメンション' : name));
      box.append(b);
    });
  }
  function moveMention(by) {
    const m = chat.mention, list = [...chat.mentionBox.children]; m.on = (m.on + by + list.length) % list.length;
    list.forEach((b, i) => b.classList.toggle('is-on', i === m.on)); list[m.on].scrollIntoView({ block: 'nearest' });
  }
  function pickMention(name) {
    const m = chat.mention, input = chat.input; if (!m) return;
    const end = m.start + 1 + m.query.length;
    if (chat.composing) { input.blur(); chat.composing = false; } // ends the Japanese conversion in progress
    const rest = input.value.slice(end), gap = /^\s/.test(rest) ? '' : ' ';
    chat.draft = input.value.slice(0, m.start) + '@' + name + gap + rest;
    input.value = chat.draft; input.focus();
    const caret = m.start + 1 + name.length + 1; input.setSelectionRange(caret, caret);
    chat.mention = null; chat.mentionBox.hidden = true; chat.sendBtn.disabled = false; fitInput();
  }
  // ---------- quoting ----------
  function findMessage(id) { return chat.messages.get(Number(id)) || chat.quoted.get(Number(id)) || null; }
  // One line that stands for a message in a quote.
  function snippet(msg) {
    if (!msg) return '…';
    if (msg.deleted_at) return '削除されたメッセージ';
    const text = withoutCardLinks(msg.body).replace(/\s+/g, ' ').trim();
    if (text) return text.length > 60 ? text.slice(0, 60) + '…' : text;
    if (/[?&]deck=/.test(msg.body || '')) return 'デッキを共有しました';
    if (/[?&]trade=/.test(msg.body || '')) return '受け渡しの提案';
    const n = (msg.cards || []).length;
    return n ? `カード${n}枚` : '…';
  }
  function quoteBox(id, onClick) {
    const original = findMessage(id);
    const box = el(onClick ? 'button' : 'div', 'chat-quote');
    if (onClick) { box.type = 'button'; box.addEventListener('click', onClick); box.setAttribute('aria-label', '引用元のメッセージへ移動'); }
    box.append(el('span', 'chat-quote-name', original ? nameOf(original.sender_id) : 'メッセージ'), el('span', 'chat-quote-text', snippet(original)));
    if (original && original.deleted_at) box.classList.add('is-removed');
    return box;
  }
  function startReply(msg) {
    chat.reply = msg.id; chat.openActions = null;
    draw({ composer: true });
    chat.input.focus();
  }
  // Scrolls to a message, loading older pages until it is there.
  async function jumpTo(id) {
    id = Number(id);
    let tries = 0;
    while (chat && !chat.messages.has(id) && chat.hasMore && tries++ < 40) {
      const before = chat.messages.size;
      await loadOlder();
      if (!chat || chat.messages.size === before) break;
    }
    if (!chat || !chat.list) return;
    const node = chat.list.querySelector(`[data-id="${id}"]`);
    if (!node) { chat.notice = '引用元のメッセージが見つかりませんでした。'; draw(); return; }
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.remove('chat-flash'); void node.offsetWidth; node.classList.add('chat-flash');
    setTimeout(() => node.classList.remove('chat-flash'), 1600);
  }
  // Phones: slide a message to the left (as in LINE) to quote it.
  function swipeToReply(row, msg) {
    let x0 = 0, y0 = 0, dx = 0, mode = '';
    row.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; mode = '';
    }, { passive: true });
    row.addEventListener('touchmove', e => {
      if (mode === 'scroll') return;
      const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
      if (!mode) {
        if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
        mode = mx < 0 && Math.abs(mx) > Math.abs(my) * 1.5 ? 'swipe' : 'scroll';
        if (mode === 'scroll') return;
      }
      e.preventDefault();
      dx = Math.max(-80, Math.min(0, mx));
      row.style.transform = `translateX(${dx}px)`;
      row.classList.add('is-swiping');
      row.classList.toggle('is-ready', dx <= -55);
    }, { passive: false });
    const end = () => {
      if (mode !== 'swipe') return;
      const go = dx <= -55;
      mode = ''; row.style.transform = ''; row.classList.remove('is-swiping', 'is-ready');
      if (go) { if (navigator.vibrate) navigator.vibrate(10); startReply(msg); }
    };
    row.addEventListener('touchend', end);
    row.addEventListener('touchcancel', end);
  }

  // What can be done with a card posted in the chat. Shown in the card's detail, so messages stay short.
  function cardActions(msg, info) {
    const list = [], theirs = msg.sender_id !== me && memberOf(msg.sender_id), card = findCard(info), full = (card && card.name) || info.name;
    if (theirs && !theirs.left_at && msg.id > 0) {
      list.push({ label: 'これ欲しい', main: true, run: () => wantCard(msg, info) });
      const offer = window.TCGFriends && window.TCGFriends.askFor(chat.gid, msg.sender_id, full);
      if (offer) list.push({ label: '譲渡を提案', run: offer });
    }
    if (window.TCGDeckUI && window.TCGDeckUI.createDeckWith) {
      list.push({ label: 'このカードでデッキを作る', run: () => makeDeck([info]) });
      if (msg.cards.length > 1) list.push({ label: `貼ってある${msg.cards.length}種でデッキを作る`, run: () => makeDeck(msg.cards) });
    }
    return list;
  }
  // Writes 「…」これ欲しい！ as an answer to that message; the person sends it themselves.
  function wantCard(msg, info) {
    if (!chat || !chat.messages.has(Number(msg.id))) return;
    const text = `「${info.name}」これ欲しい！`;
    const to = !replyOn && isGroupChat() ? `@${nameOf(msg.sender_id)} ` : '';
    chat.draft = [chat.draft.trim(), to + text].filter(Boolean).join('\n');
    if (replyOn) chat.reply = msg.id;
    draw({ composer: true }); chat.input.focus();
  }
  function messageNode(msg, pending) {
    const mine = msg.sender_id === me;
    const row = el('div', 'chat-msg ' + (mine ? 'chat-mine' : 'chat-theirs'));
    if (!pending) row.dataset.id = msg.id;
    if (!mine) row.append(avatarOf(msg.sender_id));
    const col = el('div', 'chat-col');
    if (!mine) col.append(el('span', 'chat-name', nameOf(msg.sender_id)));
    const line = el('div', 'chat-line');
    const bubble = el('div', 'chat-bubble');
    if (msg.deleted_at) {
      bubble.classList.add('chat-removed');
      bubble.textContent = msg.deleted_by === msg.sender_id ? 'メッセージの送信を取り消しました' : 'メッセージは削除されました';
    } else {
      if (msg.reply_to) bubble.append(quoteBox(msg.reply_to, pending ? null : () => jumpTo(msg.reply_to)));
      const shownText = withoutCardLinks(msg.body);
      if (shownText) bubble.append(textNode(shownText));
      if (!mine && window.TCGMentions && isGroupChat() && window.TCGMentions.mentions(shownText, memberNames(), myName())) row.classList.add('chat-mentions-me');
      // A shared deck link (?deck=CODE) shows as a deck card that opens the deck.
      const deckCode = msg.body && (String(msg.body).match(/[?&]deck=([A-HJ-NP-Z2-9]{10})\b/) || [])[1];
      if (deckCode && window.TCGDeckShare) bubble.append(window.TCGDeckShare.chatPreview(deckCode, isSuggestion(msg.body)));
      // A hand-over link (?trade=ID) shows its state to the two people in it (friends.js).
      const tradeId = msg.body && (String(msg.body).match(/[?&]trade=([0-9a-f-]{36})\b/) || [])[1];
      if (tradeId && window.TCGFriends) bubble.append(window.TCGFriends.chatPreview(tradeId));
      if (msg.cards && msg.cards.length) {
        const cards = el('div', 'chat-cards');
        msg.cards.forEach(info => cards.append(cardTile(info, null, () => cardActions(msg, info))));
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
    const canQuote = !pending && !msg.deleted_at && replyOn;
    if (canQuote) swipeToReply(row, msg);
    if (canRemove || canQuote) {
      bubble.classList.add('chat-has-actions');
      bubble.tabIndex = 0;
      const toggle = e => { if (e.target.closest('.chat-card, .chat-deck, .chat-quote')) return; chat.openActions = chat.openActions === msg.id ? null : msg.id; draw(); };
      bubble.addEventListener('click', toggle);
      bubble.addEventListener('keydown', e => { if (e.key === 'Enter') toggle(e); });
      if (chat.openActions === msg.id) {
        const actions = el('div', 'chat-actions');
        if (canQuote) actions.append(btn('引用', 'chat-action', () => startReply(msg)));
        if (msg.body) actions.append(btn('コピー', 'chat-action', () => { navigator.clipboard?.writeText(msg.body).catch(() => {}); chat.openActions = null; draw(); }));
        if (canRemove) actions.append(btn(mine ? '送信取消' : '削除', 'chat-action chat-action-danger', () => removeMessage(msg)));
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

  // Puts the messages in the list. Those that look the same as before stay untouched, so a read mark or a
  // new message does not make cards and decks further up blink or jump.
  function place(list, next) {
    const old = new Map([...list.children].map(node => [node._sig, node])), keep = next.map(node => old.get(node._sig) || node), stay = new Set(keep);
    [...list.children].forEach(node => { if (!stay.has(node)) node.remove(); });
    let at = list.firstChild;
    keep.forEach(node => { if (node === at) at = at.nextSibling; else list.insertBefore(node, at); });
  }
  function draw(opts = {}) {
    if (!chat || !chat.root || !chat.root.isConnected) return;
    const list = chat.list, keep = !opts.stick && list ? list.scrollHeight - list.scrollTop : null, atBottom = nearBottom();
    // status
    chat.status.replaceChildren();
    if (chat.error) chat.status.append(el('span', 'chat-error-text', chat.error), btn('もう一度読み込む', 'chat-action', refresh));
    else if (chat.connection === 'lost') chat.status.append(el('span', 'chat-note', '接続が切れました。つながり直すと最新の内容を読み込みます。'));
    chat.status.hidden = !chat.status.childNodes.length;

    // messages
    const back = window.TCGKeepImages?.(list); // loaded pictures stay, so nothing blinks
    const next = [], add = (key, node) => { node._sig = key + node.outerHTML; next.push(node); };
    if (chat.hasMore) add('more', btn(chat.loadingOlder ? '読み込み中…' : '以前のメッセージを表示', 'chat-older', loadOlder));
    const hide = hidesSuggestions(chat.gid), msgs = sorted().filter(m => !hide || !isSuggestion(m.body)), pend = outbox.filter(o => o.gid === chat.gid && o.owner === me);
    if (!msgs.length && !pend.length) add('', el('p', 'chat-empty', chat.loading ? '読み込み中…' : chat.loaded ? 'まだメッセージがありません。最初のメッセージを送ってみましょう。' : ''));
    let day = '';
    for (const m of msgs) {
      if (dayKey(m.created_at) !== day) { day = dayKey(m.created_at); add('day', el('div', 'chat-day', dayText(m.created_at))); }
      add('m' + m.id, messageNode(m, null));
    }
    for (const p of pend) {
      const fake = { id: -1, sender_id: me, body: p.body, cards: p.cards, reply_to: p.reply || null, created_at: p.created };
      if (dayKey(p.created) !== day) { day = dayKey(p.created); add('day', el('div', 'chat-day', dayText(p.created))); }
      add('p' + p.cid, messageNode(fake, p));
    }
    place(list, next);
    back?.();
    if (opts.stick || (atBottom && keep !== null) || (opts.arrived && atBottom)) list.scrollTop = list.scrollHeight;
    else if (keep !== null && Math.abs(list.scrollHeight - keep - list.scrollTop) > 1) list.scrollTop = list.scrollHeight - keep;
    chat.newPill.hidden = !(opts.arrived && !atBottom) && (chat.newPill.hidden || nearBottom());

    // composer
    chat.attachRow.replaceChildren();
    chat.attach.forEach((info, i) => {
      const x = btn('×', 'chat-attach-remove', () => { chat.attach.splice(i, 1); draw({ composer: true }); }, `${info.name}を外す`);
      const tile = el('div', 'chat-attach-item'); tile.append(cardTile(info), x);
      chat.attachRow.append(tile);
    });
    chat.attachRow.hidden = !chat.attach.length;
    chat.replyRow.replaceChildren();
    if (chat.reply) {
      const box = quoteBox(chat.reply, null);
      box.prepend(el('span', 'chat-quote-label', '引用'));
      chat.replyRow.append(box, btn('×', 'chat-reply-cancel', () => { chat.reply = null; draw({ composer: true }); }, '引用をやめる'));
    }
    chat.replyRow.hidden = !chat.reply;
    const gid = chat.gid, tradeOps = chat.attach.length && window.TCGFriends ? window.TCGFriends.attachActions(gid, chat.attach.slice(), () => { if (chat && chat.gid === gid) { chat.attach = []; draw({ composer: true }); } }) : [];
    chat.tradeRow.replaceChildren(...tradeOps); chat.tradeRow.hidden = !tradeOps.length;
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
    list.addEventListener('scroll', () => { if (list.isConnected) chat.pos = { top: list.scrollTop, end: nearBottom() }; if (nearBottom()) { chat.newPill.hidden = true; markRead(); } if (list.scrollTop < 40 && chat.hasMore) loadOlder(); });
    const newPill = btn('新着メッセージ ↓', 'chat-new-pill', () => { list.scrollTop = list.scrollHeight; newPill.hidden = true; markRead(); });
    newPill.hidden = true;
    const composer = el('div', 'chat-composer');
    const attachRow = el('div', 'chat-attach-row'); attachRow.hidden = true;
    const replyRow = el('div', 'chat-reply-row'); replyRow.hidden = true;
    const noticeBox = el('p', 'chat-notice'); noticeBox.hidden = true;
    const bar = el('div', 'chat-bar');
    const cardBtn = btn('', 'chat-card-btn', () => openPicker({ initial: chat.attach, owned: window.TCGFriends?.myEntries(), onDone: list => { chat.attach = list; draw({ composer: true }); chat.input.focus(); } }), 'カードを添付');
    const cardIcon = el('img'); cardIcon.src = 'images/nav-collection.svg'; cardIcon.alt = '';
    cardBtn.append(cardIcon, el('span', '', 'カード'));
    const input = el('textarea', 'chat-input'); input.rows = 1; input.placeholder = isGroupChat() ? '@でメンション' : 'メッセージを入力'; input.maxLength = MAX_LENGTH + 200;
    input.setAttribute('aria-label', 'メッセージ');
    input.addEventListener('input', () => { chat.draft = input.value; chat.sendBtn.disabled = !chat.draft.trim() && !chat.attach.length; fitInput(); drawMentions(); });
    ['click', 'keyup'].forEach(type => input.addEventListener(type, e => { if (type === 'click' || /^(Arrow(Left|Right)|Home|End)$/.test(e.key)) drawMentions(); }));
    input.addEventListener('compositionstart', () => { chat.composing = true; });
    input.addEventListener('compositionend', () => { chat.composing = false; });
    input.addEventListener('blur', () => setTimeout(() => { if (chat && chat.input === input && document.activeElement !== input) { chat.mention = null; mentionBox.hidden = true; } }, 200));
    const mentionBox = el('div', 'chat-mention-box'); mentionBox.hidden = true;
    // Enter sends on a computer (Shift+Enter for a new line). On phones the keyboard's return key adds a new line.
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    input.addEventListener('keydown', e => {
      if (!chat.mention || e.isComposing || e.keyCode === 229) return;
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move) moveMention(move);
      else if (e.key === 'Enter' || e.key === 'Tab') pickMention(chat.mention.names[chat.mention.on]);
      else if (e.key === 'Escape') { chat.mention = null; mentionBox.hidden = true; }
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    });
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !coarse) { e.preventDefault(); send(); } });
    const sendBtn = btn('送信', 'chat-send', send);
    const tradeRow = el('div', 'chat-trade-row'); tradeRow.hidden = true; // what to do with the attached cards (friends.js)
    bar.append(cardBtn, input, sendBtn);
    composer.append(replyRow, attachRow, tradeRow, noticeBox, mentionBox, bar);
    root.append(status, list, newPill, composer);
    container.append(root);
    Object.assign(chat, { root, status, list, newPill, attachRow, replyRow, noticeBox, input, sendBtn, tradeRow, mentionBox });
  }

  // ---------- card picker ----------
  const CIVS = [['光', 'light'], ['水', 'water'], ['火', 'fire'], ['自然', 'nature'], ['闇', 'dark'], ['ゼロ', 'zero'], ['多色', 'multi'], ['単色', 'monochrome']];
  // Same search as the search screen and the deck editor: keyword box, civilization icons, and the
  // gear for extra keyword boxes, cost / power ranges and the civilization rule.
  // opts: { initial: [cardInfo], max, title, doneLabel(n), emptyLabel, onDone(list) }. Also used by deck suggestions.
  // opts.owned: [[card name, count]] adds a switch that lists only those cards (ownedLabel, ownedOn: start switched on).
  function openPicker(opts = {}) {
    const max = opts.max || MAX_CARDS;
    let dialog = document.getElementById('chat-card-dialog');
    if (!dialog) { dialog = el('dialog', 'chat-picker'); dialog.id = 'chat-card-dialog'; document.body.append(dialog); }
    const picked = (opts.initial || []).slice();
    let limit = 60, timer;
    dialog.replaceChildren();
    const head = el('div', 'chat-picker-head');
    head.append(el('h3', '', opts.title || 'カードを添付'), btn('×', 'chat-picker-close', () => dialog.close(), '閉じる'));

    const queryRow = el('div', 'deck-query-row');
    const query = el('input', 'chat-picker-search'); query.type = 'search'; query.placeholder = 'カード名、型番、種族で検索…'; query.autocomplete = 'off';
    query.setAttribute('aria-label', '添付するカードを検索');
    const gear = btn('', 'deck-options-toggle', () => { const open = options.hidden; options.hidden = !open; gear.setAttribute('aria-expanded', String(open)); }, '詳細条件');
    gear.setAttribute('aria-expanded', 'false');
    const gearImg = el('img'); gearImg.src = 'images/filter-toggle-btn.svg'; gearImg.alt = ''; gear.append(gearImg);
    queryRow.append(query, gear);

    const civs = el('div', 'deck-civ-filters chat-picker-civs'); civs.setAttribute('aria-label', '文明フィルター');
    CIVS.forEach(([name, icon]) => {
      const b = btn('', 'deck-civ-btn', () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); request(); }, name);
      b.dataset.civ = name; b.setAttribute('aria-pressed', 'false');
      const img = el('img'); img.src = `images/icon-civ-${icon}.svg`; img.alt = ''; b.append(img); civs.append(b);
    });

    const options = el('div', 'deck-filter-options'); options.hidden = true;
    const subHead = el('div', 'deck-sub-head'); subHead.append(el('span', '', '追加キーワード'), btn('＋', 'deck-sub-add', () => addRow(true), 'キーワードの枠を追加'));
    const subRows = el('div', 'deck-sub-rows');
    function addRow(focus) {
      const row = el('div', 'deck-sub-row'), type = el('select', 'deck-sub-type');
      [['all', 'すべて'], ['name', '名前'], ['text', 'テキスト'], ['race', '種族']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; type.append(o); });
      type.setAttribute('aria-label', '探す対象');
      const input = el('input', 'deck-sub-input'); input.placeholder = '追加キーワード'; input.autocomplete = 'off'; input.setAttribute('aria-label', '追加キーワード');
      const remove = btn('✕', 'deck-sub-remove', () => { if (subRows.children.length > 1) row.remove(); else input.value = ''; request(); }, 'この枠を削除');
      type.addEventListener('change', request); input.addEventListener('input', request);
      row.append(type, input, remove); subRows.append(row);
      if (focus) input.focus();
    }
    const range = (label, key) => {
      const row = el('div', 'deck-range');
      const min = el('input'); min.type = 'number'; min.min = '0'; min.placeholder = '下限'; min.setAttribute('aria-label', label + '下限');
      const max = el('input'); max.type = 'number'; max.min = '0'; max.placeholder = '上限'; max.setAttribute('aria-label', label + '上限');
      min.addEventListener('input', request); max.addEventListener('input', request);
      row.append(el('span', '', label), min, el('span', '', '〜'), max);
      return { row, min, max, key };
    };
    const cost = range('コスト'), power = range('パワー');
    const matchLabel = el('label', '', '文明の条件'); const match = el('select');
    [['or', 'いずれか含む'], ['and', 'すべて含む']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; match.append(o); });
    match.addEventListener('change', request); matchLabel.append(match);
    const uniqueLabel = el('label'); const unique = el('input'); unique.type = 'checkbox'; unique.checked = true; unique.addEventListener('change', request);
    uniqueLabel.append(unique, document.createTextNode('同名カードをまとめる'));
    const reset = btn('条件をリセット', 'deck-secondary', () => {
      query.value = ''; subRows.replaceChildren(); addRow(false);
      [cost.min, cost.max, power.min, power.max].forEach(i => { i.value = ''; });
      match.value = 'or'; unique.checked = true; if (typeFilter) typeFilter.reset();
      civs.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false'));
      request();
    });
    // 「カードタイプ」の欄は検索画面と同じもの（app.js）
    const typeFilter = typeof createCardTypeFilter === 'function' ? createCardTypeFilter(request) : null;
    options.append(subHead, el('p', 'deck-sub-note', '枠どうしは「または」、1つの枠の中のスペース区切りは「かつ」で探します。'), subRows, cost.row, power.row, ...(typeFilter ? [typeFilter.node] : []), matchLabel, uniqueLabel, reset);
    addRow(false);

    const tray = el('div', 'chat-picker-tray');
    const info = el('p', 'chat-picker-info'); info.setAttribute('role', 'status');
    // 並べ替え（デッキ作成の検索と同じ並び。選んだ並びはこの端末で覚えておく）
    const SORT_KEY = 'tcg_picker_sort_v1';
    let sortOrder = 'release-new';
    try { sortOrder = localStorage.getItem(SORT_KEY) || sortOrder; } catch (e) { /* default */ }
    const sortBox = el('div', 'chat-picker-sortrow');
    if (window.TCGCardSort) sortBox.append(window.TCGCardSort.select(sortOrder, v => { sortOrder = v; try { localStorage.setItem(SORT_KEY, v); } catch (e) { /* not kept */ } limit = 60; update(); }));
    const grid = el('div', 'chat-picker-grid');
    const foot = el('div', 'chat-picker-foot');
    const done = btn('', 'chat-send', () => { dialog.close(); if (opts.onDone) opts.onDone(picked.slice(0, max)); });
    foot.append(btn('キャンセル', 'chat-action', () => dialog.close()), done);
    const owned = new Map((opts.owned || []).filter(e => Number(e[1]) > 0)), ownedBox = el('label', 'chat-picker-owned'), ownedOnly = el('input');
    ownedOnly.type = 'checkbox'; ownedOnly.checked = Boolean(opts.ownedOn && owned.size); ownedOnly.addEventListener('change', request);
    ownedBox.append(ownedOnly, document.createTextNode(opts.ownedLabel || '自分のコレクションだけ')); ownedBox.hidden = !owned.size;
    const ready = typeof allCards !== 'undefined' && allCards.length && typeof matchesCardSearchFilters === 'function';

    function filters() {
      const words = v => String(v || '').trim().split(/\s+/).map(w => normalizeQuery(w)).filter(Boolean);
      const num = i => (i.value === '' ? NaN : parseInt(i.value, 10));
      return {
        normalizedKeywords: words(query.value),
        slideConditions: [...subRows.querySelectorAll('.deck-sub-row')].map(r => ({ type: r.querySelector('select').value || 'all', keywords: words(r.querySelector('input').value) })).filter(c => c.keywords.length),
        selectedCivs: [...civs.querySelectorAll('[aria-pressed="true"]')].map(b => b.dataset.civ),
        matchMode: match.value, costMin: num(cost.min), costMax: num(cost.max), powerMin: num(power.min), powerMax: num(power.max),
        ...(typeFilter ? typeFilter.get() : {})
      };
    }
    function drawTray() {
      tray.replaceChildren();
      done.textContent = picked.length ? (opts.doneLabel ? opts.doneLabel(picked.length) : `${picked.length}枚を添付`) : (opts.emptyLabel || '添付しない');
      if (!picked.length) return;
      tray.append(el('span', 'chat-picker-tray-title', `選んだカード ${picked.length}/${max}`));
      const row = el('div', 'chat-picker-tray-row');
      picked.forEach(p => {
        const chip = btn('', 'chat-picker-chip', () => { picked.splice(picked.indexOf(p), 1); update(); }, `${p.name}を外す`);
        const img = el('img'); img.alt = ''; if (p.image) img.src = p.image;
        chip.append(img, el('span', 'chat-picker-chip-x', '×'));
        row.append(chip);
      });
      tray.append(row);
    }
    function update() {
      drawTray();
      window.TCGEndless.stop(grid); grid.replaceChildren();
      if (!ready) { info.textContent = 'カードデータを読み込み中です。少し待ってから開き直してください。'; return; }
      const f = filters();
      const active = f.normalizedKeywords.length || f.slideConditions.length || f.selectedCivs.length || (f.cardTypes && f.cardTypes.length) || [f.costMin, f.costMax, f.powerMin, f.powerMax].some(n => !Number.isNaN(n));
      if (!active && !ownedOnly.checked) { info.textContent = `キーワードや文明で探して、カードを選んでください（最大${max}種類）。`; return; }
      let hits = allCards.filter(card => (!ownedOnly.checked || owned.has(card.name)) && matchesCardSearchFilters(card, f)).sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
      if (unique.checked && !ownedOnly.checked) hits = window.TCGVersions.unique(hits, allCards);
      if (window.TCGCardSort) hits = window.TCGCardSort.sort(hits, sortOrder);
      const seen = new Set();
      hits = hits.filter(card => { const k = cardInfo(card).key; if (seen.has(k)) return false; seen.add(k); return true; });
      info.textContent = hits.length ? `${hits.length.toLocaleString()}件` : '一致するカードがありません。';
      // limit: how many are shown, kept when a pick redraws the list
      window.TCGEndless.fill(grid, hits, card => { const ci = cardInfo(card); return pickTile(ci, picked.some(p => p.key === ci.key), card); }, { shown: limit, count: n => { limit = n; } });
    }
    function request() { limit = 60; clearTimeout(timer); timer = setTimeout(update, 150); }
    // opts.holdPick (deck suggestions): tapping a card opens its detail; long press + slide up picks it,
    // slide down takes it out again. Otherwise tapping a card picks / unpicks it.
    const tileInfo = new WeakMap();
    function toggle(ci, want) {
      const i = picked.findIndex(p => p.key === ci.key);
      if (want === false || (want === undefined && i >= 0)) { if (i >= 0) picked.splice(i, 1); else return; }
      else if (i >= 0) return;
      else if (picked.length >= max) { info.textContent = `選べるのは${max}種類までです。`; return; }
      else picked.push(ci);
      const keep = grid.scrollTop; update(); grid.scrollTop = keep;
    }
    function showDetail(ci, card) {
      if (typeof openCardModal !== 'function' || !card) return;
      const snap = window.TCGDeckCore ? window.TCGDeckCore.snapshot(card) : {};
      openCardModal({ image: card.image_url || ci.image || '', name: card.name, code: snap.product_code || ci.code || '', price: '¥—', cardData: card });
    }
    function pickTile(ci, on, card) {
      const tile = btn('', 'chat-pick' + (on ? ' is-picked' : ''), () => (opts.holdPick ? showDetail(ci, card) : toggle(ci)),
        opts.holdPick ? `${ci.name}の詳細` : `${ci.name}を${on ? '外す' : '選ぶ'}`);
      tileInfo.set(tile, ci);
      const img = el('img'); img.alt = ''; img.loading = 'lazy'; if (ci.image) img.src = ci.image;
      img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
      tile.append(img, el('span', 'chat-pick-code', ci.code), el('span', 'chat-card-name', ci.name));
      if (owned.has(ci.full)) tile.append(el('span', 'chat-pick-owned', `所持${owned.get(ci.full)}`));
      if (on) tile.append(el('span', 'chat-pick-check', '✓'));
      return tile;
    }
    if (opts.holdPick && window.TCGHoldSwipe) window.TCGHoldSwipe.attach(grid, {
      selector: '.chat-pick',
      hint: t => { const on = t.classList.contains('is-picked'); return { up: on ? '▲ 選択中' : '▲ 選ぶ', down: on ? '▼ 外す' : '▼ —', downOff: !on }; },
      step: (t, dir) => { const ci = tileInfo.get(t); if (ci) toggle(ci, dir > 0); }
    });
    query.addEventListener('input', request);
    const body = el('div', 'chat-picker-body');
    const holdNote = el('p', 'hold-note', '長押し：上で選ぶ・下で外す（タップで詳細）'); holdNote.hidden = !opts.holdPick;
    const infoRow = el('div', 'chat-picker-inforow'); infoRow.append(info, sortBox);
    body.append(queryRow, civs, ownedBox, options, holdNote, infoRow, grid);
    dialog.append(head, tray, body, foot);
    update();
    dialog.showModal();
    if (!matchMedia('(pointer: coarse)').matches) query.focus();
  }

  // ---------- newest message per group (home screen previews) ----------
  function noteLatest(msg, quiet) {
    if (!msg || !msg.group_id || (isSuggestion(msg.body) && hidesSuggestions(msg.group_id))) return;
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
      const rows = await Promise.all(groups.map(g => (hidesSuggestions(g.id)
        ? c.from('group_messages').select(COLS).eq('group_id', g.id).not('body', 'like', '%&suggest=%') : c.from('group_messages').select(COLS).eq('group_id', g.id))
        .order('id', { ascending: false }).limit(1).then(r => (r.error ? null : (r.data || [])[0]))));
      latest = {};
      rows.forEach(m => { if (m) noteLatest(m, true); });
      document.dispatchEvent(new CustomEvent('tcg:unread'));
    } catch (e) { /* previews just stay as they were */ }
  }

  // ---------- unread counts (group list and nav) ----------
  function emitUnread() {
    const total = Object.values(unread).reduce((a, b) => a + (b || 0), 0) + (window.TCGFriends ? window.TCGFriends.badge() : 0);
    document.querySelectorAll('.header-nav-btn[data-tab="group"], .app-bottom-nav-btn[data-tab="group"]').forEach(b => {
      let dot = b.querySelector('.nav-unread');
      if (!total) { if (dot) dot.remove(); return; }
      if (!dot) { dot = el('span', 'nav-unread'); b.append(dot); }
      dot.textContent = total > 99 ? '99+' : String(total);
    });
    window.TCGBadge?.set(total);
    if (unreadKnown) window.TCGBadge?.clearRead?.(unread); // read chats: their notifications go too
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
      unreadKnown = true;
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
        if (!m || m.sender_id === me || (isSuggestion(m.body) && hidesSuggestions(m.group_id))) { document.dispatchEvent(new CustomEvent('tcg:unread')); return; }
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
  const waiting = {}; // group id -> { text, cards } to put in the message box when its chat opens
  function quote(gid, text, cards) {
    waiting[gid] = { text: text || '', cards: (cards || []).slice(0, MAX_CARDS) };
    if (chat && chat.gid === gid) takeQuote();
  }
  function takeQuote() {
    const q = chat && waiting[chat.gid]; if (!q) return;
    delete waiting[chat.gid];
    chat.draft = [chat.draft.trim(), q.text].filter(Boolean).join('\n');
    const have = new Set(chat.attach.map(i => i.key));
    chat.attach = [...chat.attach, ...q.cards.filter(i => !have.has(i.key))].slice(0, MAX_CARDS);
    draw({ composer: true });
  }
  // What was being written when a chat was left, until it is opened again (not kept after closing the site).
  const drafts = new Map();
  function mount(container, group, opts) {
    if (!me) return;
    if (!chat || chat.gid !== group.id) {
      close();
      chat = { gid: group.id, members: group.members || [], can: opts.can, messages: new Map(), reads: new Map(), hasMore: false,
        loaded: false, loading: false, loadingOlder: false, error: '', notice: '', draft: '', attach: [], openActions: null, connection: 'ok',
        reply: null, quoted: new Map() };
      Object.assign(chat, drafts.get(group.id)); drafts.delete(group.id);
      build(container); later(() => { draw({ stick: true, composer: true }); takeQuote(); tellViewing(); });
      refresh(); subscribe().catch(() => { chat && (chat.connection = 'lost'); });
      return;
    }
    chat.members = group.members || chat.members; chat.can = opts.can;
    // The same chat again (the group screen was redrawn): the messages move over as they are, at the same place.
    const { root, list, pos } = chat;
    container.append(root);
    later(() => {
      if (!chat || chat.list !== list) return;
      list.scrollTop = !pos || pos.end ? list.scrollHeight : pos.top;
      draw({ composer: true }); takeQuote();
    });
  }
  // While this chat is on the screen the server is told, so that its messages do not notify me (supabase/016_chat_viewing.sql).
  let told = null, toldAt = 0, canTell = true;
  function onScreen() {
    if (!me || !chat || !chat.root || !chat.root.offsetParent || document.visibilityState !== 'visible') return null;
    // On a computer the window can be visible behind another one; then notifications are still wanted.
    if (window.matchMedia && !window.matchMedia('(pointer: coarse)').matches && !document.hasFocus()) return null;
    return chat.gid;
  }
  async function tell(gid, viewing) {
    try {
      const c = await client(), { error } = await c.rpc('set_chat_viewing', { gid, viewing });
      if (error && /schema cache|does not exist|PGRST202/i.test(String(error.message) + error.code)) canTell = false;
    } catch (e) { /* counts for 40 seconds only, so nothing to repair */ }
  }
  function tellViewing() {
    const now = onScreen();
    if (!canTell || (now === told && (!now || Date.now() - toldAt < 25000))) return;
    const before = told; told = now; toldAt = Date.now();
    if (before && before !== now) tell(before, false);
    if (now) tell(now, true);
  }
  setInterval(tellViewing, 3000);
  ['focus', 'blur', 'pagehide'].forEach(type => window.addEventListener(type, tellViewing));
  document.addEventListener('visibilitychange', tellViewing);
  // The group screen attaches the container after mount() returns, so draw once it is on the page.
  function later(fn) { (window.requestAnimationFrame || setTimeout)(fn); }
  function close() {
    if (chat && (chat.draft || chat.attach.length || chat.reply)) drafts.set(chat.gid, { draft: chat.draft, attach: chat.attach, reply: chat.reply });
    if (chat && chat.channel && chat.channelClient) chat.channelClient.removeChannel(chat.channel);
    chat = null; tellViewing();
  }

  document.addEventListener('tcg:auth', e => {
    const id = e.detail && e.detail.user ? e.detail.user.id : null;
    if (id === me) return;
    close(); drafts.clear(); unwatch(); me = id; told = null;
    if (me) { refreshUnread(); watch().catch(() => {}); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !me) return;
    refreshUnread();
    if (chat && chat.root && chat.root.isConnected) refresh();
  });
  document.addEventListener('tcg:groups', () => { if (me) refreshLatest(); });
  window.addEventListener('online', () => { if (me) { refreshUnread(); if (chat && chat.root && chat.root.isConnected) refresh(); } });

  window.TCGCardPicker = { open: openPicker, info: cardInfo };
  window.TCGChat = {
    mount, close, quote, refreshBadge: emitUnread, refreshUnread,
    unreadFor: gid => unread[gid] || 0,
    latestFor: gid => latest[gid] || null,
    onUnread: fn => { unreadListeners.push(fn); }
  };
})();
