/* Friends, one-to-one chats and card hand-overs (supabase/010_friends_trades.sql).
   - Friends: my profile (the name friends see), friend code / link, requests, block and report. A
     friend's chat is a group of kind "dm", so groups.js and chat.js show it like any other chat.
   - Hand-overs: notices on the home screen for wanted cards someone holds, 「これ欲しい」 from a
     member's collection, proposals (あげる / トレード / 貸す, also from cards attached in the chat), and the steps up to 受け渡し完了.
   There are no prices or payments anywhere in this feature, on purpose.
   Until the SQL is run, available() is false and nothing of this is shown. */
(function () {
  'use strict';
  const PENDING_KEY = 'tcg_pending_friend', AGREED_KEY = 'tcg_trade_agreed_v1', WANTS_KEY = 'tcg_trade_wants_v1';
  const KIND = { give: 'あげる', exchange: 'トレード', lend: '貸す' };
  const STATUS = { proposed: '返事待ち', accepted: '受け渡し待ち', declined: '見送り', cancelled: 'キャンセル', completed: '完了', lent: '貸出中', returned: '返却済み' };
  const ACTION = { propose: '提案', accept: 'OK', decline: '見送り', cancel: 'キャンセル', done: '受け渡し完了', undo: '完了の取り消し', return: '返却' };
  const $ = id => document.getElementById(id);
  let user = null, ready = false, data = { profile: null, friends: [], blocked: [] }, trades = [], matches = [], requests = [], loading = null, again = false;

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function btn(text, cls, onClick, label) {
    const b = el('button', cls, text); b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const G = () => window.TCGGroups;
  const groups = () => (G() && G().state().groups) || [];
  const title = name => window.TCGListsCore.title(name);
  async function rpc(name, args) {
    const c = await window.TCGCloud.client();
    const { data: out, error } = await c.rpc(name, args || {});
    if (error) throw error;
    return out;
  }
  const missing = e => /schema cache|does not exist|PGRST202/i.test(String((e && e.message) || '') + ((e && e.code) || ''));
  function friendly(e) {
    const text = String((e && e.message) || e || '');
    if (missing(e)) return 'フレンド機能の準備ができていません（データベースの初期設定待ち）。';
    if (/fetch|network|Failed to load/i.test(text)) return '通信できませんでした。電波のよい所で、もう一度お試しください。';
    return text || 'うまくいきませんでした。';
  }
  function store(key, value) {
    try { if (value === undefined) return JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    return null;
  }

  // ---------- data ----------
  function refresh() {
    if (!user) return Promise.resolve();
    if (loading) { again = true; return loading; }
    loading = (async () => {
      do {
        again = false;
        const uid = user && user.id;
        try {
          // card requests come from supabase/012_card_requests.sql; until it is run there are none
          const [f, t, m, q] = await Promise.all([rpc('my_friends'), rpc('my_trades'), rpc('trade_matches'), rpc('my_card_requests').catch(() => [])]);
          if (!user || user.id !== uid) continue;
          data = f || data; trades = t || []; matches = m || []; requests = q || [];
          closeDoneNotices();
          const first = !ready; ready = true;
          if (first) resumeLink();
        } catch (e) { if (missing(e)) ready = false; /* otherwise keep what is shown */ }
      } while (again && user);
      loading = null;
      redraw(); applyEffects();
    })();
    return loading;
  }
  function redraw() {
    renderHome();
    window.TCGChat?.refreshBadge();
    // The friends tab and the side menu are drawn by groups.js; do not redraw under an open chat's keyboard.
    if (document.body.classList.contains('group-mode') && !document.querySelector('#group-root .group-page-chat')) G()?.render();
  }
  async function act(run, done) {
    try { await run(); await refresh(); if (done) done(); } catch (e) { window.alert(friendly(e)); }
  }

  // Finished hand-overs change my own collection. The server hands out each change once.
  // Runs only after this account's data is in step with the cloud, so a change never lands in another account's copy.
  let applying = false, appliedFor = '';
  async function applyEffects() {
    const pending = trades.some(t => t.kind !== 'lend' && (t.status === 'completed' || t.events.some(e => e.action === 'undo')));
    const sign = trades.filter(t => t.kind !== 'lend').map(t => t.id + t.status).join();
    if (!pending || sign === appliedFor || applying || !user || typeof userCollection === 'undefined') return;
    applying = true;
    try {
      const uid = user.id;
      await window.TCGSync?.sync();
      if (!user || user.id !== uid || (window.TCGSync && window.TCGSync.status().phase !== 'ok')) return;
      const effects = (await rpc('claim_trade_effects')) || [];
      appliedFor = sign;
      if (!effects.length) return;
      const L = window.TCGListsCore, settled = store(WANTS_KEY) || {};
      for (const fx of effects) {
        (fx.minus || []).forEach(c => L.arrive(userCollection, c.name, c.count));
        (fx.plus || []).forEach(c => { userCollection[c.name] = Math.min(999, (Number(userCollection[c.name]) || 0) + c.count); });
        const before = { ...userFavorite };
        saveCollection(); // also takes the arrived cards off the wanted list
        if (!fx.undo) {
          const used = {};
          for (const [name, n] of Object.entries(before)) { const gone = n - (Number(userFavorite[name]) || 0); if (gone > 0) used[name] = gone; }
          settled[fx.trade_id] = used;
        } else {
          for (const [name, n] of Object.entries(settled[fx.trade_id] || {})) userFavorite[name] = (Number(userFavorite[name]) || 0) + n;
          delete settled[fx.trade_id]; saveFavorite();
        }
      }
      store(WANTS_KEY, settled);
      if (document.body.classList.contains('collection-mode')) renderCollectionCards();
      if (document.body.classList.contains('favorite-mode')) renderFavoriteCards();
      document.dispatchEvent(new CustomEvent('tcg:lists-changed', { detail: { list: 'collection' } }));
    } catch (e) { /* unclaimed changes are asked for again next time */ }
    finally { applying = false; }
  }

  // ---------- small parts ----------
  const profileName = () => (data.profile && data.profile.display_name) || '';
  const friendOf = uid => data.friends.find(f => f.user_id === uid && f.state === 'friend') || null;
  const todo = t => (t.status === 'proposed' && !t.i_proposed) || t.status === 'accepted';
  const badge = () => (ready ? data.friends.filter(f => f.state === 'incoming').length + trades.filter(t => t.status === 'proposed' && !t.i_proposed).length : 0);
  const myRow = g => g && g.members.find(m => m.user_id === (user && user.id) && !m.left_at);
  const rowOf = (g, uid) => g && g.members.find(m => m.user_id === uid && !m.left_at);
  // Can I send this person a proposal here?
  const canPropose = (g, uid) => Boolean(g && g.trade_enabled && (myRow(g) || {}).trade_send && (rowOf(g, uid) || {}).trade_accept);
  function findCard(name) {
    if (typeof allCards === 'undefined') return null;
    return allCards.find(c => c.name === name) || allCards.find(c => title(c.name) === title(name)) || null;
  }
  const imageOf = name => { const c = findCard(name); return (c && (c.image_url || c.image)) || ''; };
  function chatCard(name) { const c = findCard(name); return c ? window.TCGCardPicker.info(c) : { key: 'name:' + name, name: title(name), image: '' }; }
  function cardThumb(item, cls) {
    const name = item.name, b = btn('', 'trade-card' + (cls ? ' ' + cls : ''), () => {
      const card = findCard(name);
      if (card) openCardModal({ image: card.image_url || '', name: card.name, code: window.TCGDeckCore.snapshot(card).product_code || '', price: '¥—', cardData: card });
    }, `${title(name)}の詳細`);
    const img = el('img'); img.alt = ''; img.loading = 'lazy'; const src = item.image || imageOf(name); if (src) img.src = src;
    img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
    b.append(img, el('span', 'trade-card-count', '×' + item.count), el('span', 'trade-card-name', title(name))); b.title = name;
    return b;
  }
  function sheet(id, heading) {
    let d = $(id);
    if (!d) { d = el('dialog', 'share-dialog'); d.id = id; document.body.append(d); d.addEventListener('click', e => { if (e.target === d) d.close(); }); }
    d.replaceChildren();
    const head = el('div', 'share-dialog-head'); head.append(el('h3', '', heading), btn('×', 'share-dialog-close', () => d.close(), '閉じる'));
    const body = el('div', 'share-dialog-body'), msg = el('p', 'share-msg'); msg.setAttribute('role', 'status');
    d.append(head, body, msg);
    return { d, body, show: () => { if (!d.open) d.showModal(); }, msg: (text, bad) => { msg.textContent = text || ''; msg.classList.toggle('is-error', Boolean(bad)); } };
  }

  // ---------- profile and requests ----------
  function askProfile(then) {
    const first = !data.profile;
    const suggested = profileName() || (groups().filter(g => g.kind !== 'dm').map(myRow).find(Boolean) || {}).display_name || '';
    G().dialog(first ? 'フレンドに見せる名前を決める' : '表示名を変更', (form, msg) => {
      const name = G().field('表示名', suggested, 30, 'フレンドとの個別チャットや、フレンド申請で相手に表示されます。グループでの名前はそのままです。');
      form.append(name.wrap);
      G().submitRow('決定', form, msg, async () => {
        data.profile = await rpc('save_profile', { my_name: name.input.value.trim(), my_avatar: window.TCGAccount?.avatarUrl(user) || null });
        await G().reload(); await refresh();
        if (then) setTimeout(then, 0);
      });
    });
  }
  const withProfile = then => (data.profile ? then() : askProfile(then));
  async function request(run, name) {
    try {
      const state = await run(); await refresh();
      if (state === 'friend') { await G().reload(); window.alert(`${name || '相手'}さんとフレンドになりました。`); }
      else window.alert('フレンド申請を送りました。相手が承認するとフレンドになります。');
    } catch (e) { window.alert(friendly(e)); }
  }
  function answer(f, accept) {
    const go = () => act(async () => { await rpc('answer_friend_request', { other: f.user_id, accept }); await G().reload(); });
    if (accept) withProfile(go); else go();
  }
  const friendUrl = code => location.origin + location.pathname + '?friend=' + code;
  const prettyCode = c => String(c).replace(/^(.{5})(.{5})$/, '$1-$2');
  function openAdd(code) {
    withProfile(() => G().dialog('フレンドコードで申請', (form, msg) => {
      const f = G().field('フレンドコード', code ? prettyCode(code) : '', 14, '相手の「フレンド」画面にある10文字のコードです。');
      const preview = el('p', 'group-preview'); let timer = null, name = '';
      const check = async () => {
        const c = f.input.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); preview.textContent = ''; name = '';
        if (c.length !== 10) return;
        try { const p = await rpc('preview_friend_code', { code: c }); name = p ? p.display_name : ''; preview.textContent = !p ? 'このコードの人は見つかりません。' : p.is_me ? 'あなた自身のコードです。' : `${name} さんに申請します。`; }
        catch (e) { preview.textContent = friendly(e); }
      };
      f.input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 300); });
      form.append(f.wrap, preview); if (code) check();
      G().submitRow('申請する', form, msg, async () => {
        const state = await rpc('send_friend_request_by_code', { code: f.input.value });
        await G().reload(); await refresh();
        setTimeout(() => window.alert(state === 'friend' ? 'フレンドになりました。' : 'フレンド申請を送りました。'), 0);
      });
    }));
  }
  function block(uid, name) {
    if (!window.confirm(`${name} さんをブロックしますか？\nフレンドは解除され、個別チャットと途中の譲渡も閉じます。相手には知らされません。`)) return;
    act(async () => { await rpc('block_user', { other: uid }); await G().reload(); });
  }
  function report(uid, name, tradeId) {
    G().dialog(`${name} さんを通報`, (form, msg) => {
      const wrap = el('label', 'group-field'); const text = el('textarea', 'trade-note'); text.rows = 4; text.maxLength = 1000; text.required = true;
      text.placeholder = '例：お金を要求された、カードを渡したのに返ってこない';
      wrap.append(el('span', '', '何がありましたか？'), text, el('small', '', 'サイトの管理者だけが見ます。相手には知らされません。'));
      form.append(wrap);
      G().submitRow('通報する', form, msg, async () => { await rpc('report_user', { other: uid, why: text.value, about_trade: tradeId || null }); setTimeout(() => window.alert('通報を受け付けました。'), 0); });
    });
  }

  // ---------- friends tab ----------
  function person(name, avatar, sub, ...ops) {
    const li = el('li', 'group-member'), info = el('div', 'group-member-info'), box = el('div', 'group-member-ops');
    info.append(el('strong', '', name)); if (sub) info.append(el('span', 'group-note', sub));
    box.append(...ops); li.append(G().avatar(avatar, name), info, box); return li;
  }
  function section(heading, rows) { const s = el('div', 'group-section'), ul = el('ul', 'group-members'); ul.append(...rows); s.append(el('h3', '', heading), ul); return s; }
  function page() {
    const wrap = el('div', 'friends-page');
    const head = el('div', 'group-head');
    const actions = el('div', 'group-head-actions');
    actions.append(btn('譲渡の一覧', 'group-secondary', openTrades), btn('＋ フレンドを追加', 'group-primary', () => openAdd('')));
    head.append(el('h2', 'group-title', 'フレンド'), actions); wrap.append(head);

    const incoming = data.friends.filter(f => f.state === 'incoming');
    if (incoming.length) wrap.append(section(`届いた申請（${incoming.length}件）`, incoming.map(f => person(f.name, f.avatar_url, '', btn('承認', 'group-primary friends-small', () => answer(f, true)), btn('見送り', 'group-link', () => answer(f, false))))));

    const friends = data.friends.filter(f => f.state === 'friend');
    const list = el('div', 'group-list');
    friends.forEach(f => {
      const g = groups().find(x => x.id === f.group_id), unread = window.TCGChat?.unreadFor(f.group_id) || 0;
      const card = btn('', 'group-card friends-card', () => G().open(f.group_id));
      const text = el('div', 'group-card-text'); text.append(el('strong', 'group-card-name', f.name), el('span', 'group-card-meta', g && canPropose(g, f.user_id) ? '譲渡の提案ができます' : 'チャットを開く'));
      card.append(G().avatar(f.avatar_url, f.name), text); if (unread) card.append(el('span', 'group-unread', unread > 99 ? '99+' : String(unread)));
      list.append(card);
    });
    wrap.append(friends.length ? list : el('p', 'group-empty', 'まだフレンドがいません。グループのメンバー一覧か、下のフレンドコードから申請できます。'));

    const mine = el('div', 'group-section'); mine.append(el('h3', '', 'あなたのフレンドコード'));
    if (!data.profile) mine.append(el('p', 'group-note', '先に、フレンドに見せる表示名を決めてください。Googleの名前は使われません。'), btn('表示名を決める', 'group-primary', () => askProfile()));
    else {
      const row = el('div', 'group-invite-row'); row.append(el('span', 'group-label', data.profile.display_name), el('code', 'group-code friends-code', prettyCode(data.profile.friend_code)));
      const ops = el('div', 'group-invite-actions');
      ops.append(btn('リンクをコピー', 'group-secondary', e => G().copy(friendUrl(data.profile.friend_code), e.currentTarget, 'コピーしました')));
      if (navigator.share) ops.append(btn('送る…', 'group-secondary', () => navigator.share({ title: 'TCG Manager', text: 'フレンドになろう', url: friendUrl(data.profile.friend_code) }).catch(() => {})));
      ops.append(btn('表示名を変更', 'group-link', () => askProfile()),
        btn('コードを作り直す', 'group-link', () => { if (window.confirm('今のコードとリンクは使えなくなります。作り直しますか？')) act(() => rpc('renew_friend_code')); }));
      mine.append(row, ops);
    }
    wrap.append(mine);
    const outgoing = data.friends.filter(f => f.state === 'outgoing');
    if (outgoing.length) wrap.append(section('返事待ち', outgoing.map(f => person(f.name, f.avatar_url, '', btn('取り消す', 'group-link', () => act(() => rpc('remove_friend', { other: f.user_id })))))));
    if (data.blocked.length) wrap.append(section('ブロック中', data.blocked.map(b => person(b.name || '名前なし', null, '', btn('解除', 'group-link', () => act(() => rpc('unblock_user', { other: b.user_id })))))));
    return wrap;
  }

  // ---------- side menu of a group / one-to-one chat ----------
  function settings(g, owner) {
    const box = el('div', 'group-section trade-settings'), mine = myRow(g) || {}, dm = g.kind === 'dm';
    box.append(el('h3', '', '譲渡とコレクション'));
    const msg = el('p', 'group-error'); msg.setAttribute('role', 'status');
    const check = (label, sub, on, disabled, change) => {
      const lab = el('label', 'trade-switch' + (disabled ? ' is-disabled' : '')), c = el('input'); c.type = 'checkbox'; c.checked = Boolean(on); c.disabled = disabled;
      const text = el('span'); text.append(el('strong', '', label), el('small', '', sub)); lab.append(c, text);
      c.addEventListener('change', async () => {
        c.disabled = true; msg.textContent = '';
        try { await change(c.checked); await G().reload(); refresh(); } catch (e) { c.checked = !c.checked; msg.textContent = friendly(e); }
        c.disabled = disabled;
      });
      return lab;
    };
    if (!dm && owner) box.append(check('このグループで譲渡機能を使う', '作成者の設定です。知らない人も入るグループでは、オフのままがおすすめです。', g.trade_enabled, false, on => rpc('set_trade_enabled', { gid: g.id, enabled: on })));
    const off = !dm && !g.trade_enabled, who = dm ? g.name + ' さん' : 'このグループのメンバー';
    if (off) box.append(el('p', 'group-note', '譲渡機能はオフです。' + (owner ? '' : '作成者がオンにすると使えます。')));
    const save = patch => {
      const next = { trade_send: Boolean(mine.trade_send), trade_accept: Boolean(mine.trade_accept), collection_visible: Boolean(mine.collection_visible), ...patch };
      Object.assign(mine, next);
      return rpc('set_my_trade_settings', { gid: g.id, send: next.trade_send, accept: next.trade_accept, show_collection: next.collection_visible });
    };
    box.append(
      check('譲渡の提案をする', `ほしいカードを${who}が持っていると、ホームに知らせます。`, mine.trade_send, off, on => save({ trade_send: on })),
      check('譲渡の提案を受ける', `${who}のほしいカードを持っていると、相手に知らせます。提案も届きます。`, mine.trade_accept, off, on => save({ trade_accept: on })),
      check('コレクションを見せる', `${who}が、あなたの所持カードを見られます。`, mine.collection_visible, false, on => save({ collection_visible: on })));
    // until supabase/011_wanted_visible.sql is run, the column is missing and the switch is not shown
    if ('wanted_visible' in mine) box.append(check('ほしいものリストを見せる', `${who}が、あなたのほしいものリストを見られます。`, mine.wanted_visible, false,
      on => rpc('set_my_wanted_visible', { gid: g.id, show: on }).then(() => { mine.wanted_visible = on; })));
    box.append(msg);
    return box;
  }
  function memberActions(g, m) {
    const out = [], f = data.friends.find(x => x.user_id === m.user_id);
    if (m.collection_visible) out.push(btn('コレクション', 'group-link', () => openCollection(g, m)));
    if (m.wanted_visible) out.push(btn('ほしいもの', 'group-link', () => openWanted(g, m)));
    if (canPropose(g, m.user_id)) out.push(btn('譲渡を提案', 'group-link', () => propose({ g, uid: m.user_id, name: m.display_name })));
    if (!f) out.push(btn('フレンド申請', 'group-link', () => withProfile(() => request(() => rpc('send_friend_request', { other: m.user_id }), m.display_name))));
    else if (f.state === 'incoming') out.push(btn('申請を承認', 'group-link', () => answer(f, true)));
    else if (f.state === 'outgoing') out.push(el('span', 'group-note', '申請中'));
    else out.push(btn('個別チャット', 'group-link', () => G().open(f.group_id)));
    out.push(btn('通報', 'group-link', () => report(m.user_id, m.display_name)), btn('ブロック', 'group-link group-danger-link', () => block(m.user_id, m.display_name)));
    return out;
  }
  function friendMenu(g) {
    const box = el('div', 'group-section group-danger-zone'), m = g.friend; if (!m) return box;
    if (m.collection_visible) box.append(btn('コレクションを見る', 'group-secondary', () => openCollection(g, m)));
    if (m.wanted_visible) box.append(btn('ほしいものリストを見る', 'group-secondary', () => openWanted(g, m)));
    box.append(canPropose(g, m.user_id) ? btn('譲渡を提案', 'group-secondary', () => propose({ g, uid: m.user_id, name: m.display_name }))
      : el('p', 'group-note', '譲渡を提案するには、あなたの「提案をする」と相手の「提案を受ける」がオンになっている必要があります。'));
    box.append(btn('フレンドを解除', 'group-danger', () => {
      if (!window.confirm(`${g.name} さんとのフレンドを解除しますか？\n個別チャットは両方の画面から消えます。もう一度フレンドになると、続きから見られます。`)) return;
      act(async () => { await rpc('remove_friend', { other: m.user_id }); await G().reload(); });
    }), btn('通報', 'group-link', () => report(m.user_id, g.name)), btn('ブロック', 'group-link group-danger-link', () => block(m.user_id, g.name)));
    return box;
  }

  // ---------- 「これ欲しい」 ----------
  // Puts the text and the card in the message box; the person sends it themselves.
  function quote(gid, name, owner, dm) {
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    window.TCGChat.quote(gid, dm ? `「${title(name)}」これ欲しい！` : `${owner}さんの「${title(name)}」これ欲しい！`, [chatCard(name)]);
    G().open(gid);
  }
  const openCollection = (g, m) => openList(g, m, false);
  const openWanted = (g, m) => openList(g, m, true);
  // Their collection (「これ欲しい」) or their wanted list (「持ってる」, with how many of it I hold).
  async function openList(g, m, wanted) {
    const { body, show, msg } = sheet('friend-collection', `${m.display_name} さんの${wanted ? 'ほしいものリスト' : 'コレクション'}`);
    const search = el('input', 'chat-picker-search friend-collection-search'); search.type = 'search'; search.placeholder = 'カード名で絞り込み'; search.setAttribute('aria-label', 'カード名で絞り込み');
    const grid = el('div', 'friend-collection-grid'), info = el('p', 'share-note', '読み込み中…'), more = btn('さらに表示', 'share-secondary', () => { limit += 60; draw(); }); more.hidden = true;
    body.append(search, info, grid, more); show();
    let list = [], limit = 60;
    try { list = Object.entries((await rpc(wanted ? 'member_wanted' : 'member_collection', { gid: g.id, member: m.user_id })) || {}).filter(e => Number(e[1]) > 0); }
    catch (e) { info.textContent = ''; msg(friendly(e), true); return; }
    list.sort((a, b) => a[0].localeCompare(b[0], 'ja'));
    function draw() {
      const q = normalizeQuery(search.value), hits = list.filter(([name]) => !q || normalizeQuery(name).includes(q));
      info.textContent = list.length ? `${hits.length}種` + (wanted ? '（枚数はほしい枚数）' : '') : 'まだカードが登録されていません。'; grid.replaceChildren(); more.hidden = hits.length <= limit;
      hits.slice(0, limit).forEach(([name, count]) => {
        const tile = el('div', 'friend-collection-item');
        if (!wanted) tile.append(cardThumb({ name, count }), btn('これ欲しい', 'share-primary', () => want(g, m, name)));
        else {
          const held = myCopies(name);
          tile.append(cardThumb({ name, count }), el('small', 'friend-collection-held' + (held.count ? ' is-held' : ''), held.count ? `あなたの所持 ${held.count}枚` : '所持なし'),
            btn('持ってる', held.count ? 'share-primary' : 'share-secondary', () => have(g, m, name, held)));
        }
        grid.append(tile);
      });
    }
    search.addEventListener('input', () => { limit = 60; draw(); }); draw();
  }
  function want(g, m, name) {
    const f = friendOf(m.user_id), dm = f && groups().find(x => x.id === f.group_id), { body, show } = sheet('trade-want', `「${title(name)}」これ欲しい`);
    body.append(el('p', 'share-note', 'チャットの入力欄に、メッセージとカードが入ります。送る前に書き換えられます。'));
    if (g.kind !== 'dm') body.append(btn(`グループ「${g.name}」で言う`, 'share-primary', () => quote(g.id, name, m.display_name, false)));
    if (dm) body.append(btn(`${f.name} さんに個別で送る`, g.kind === 'dm' ? 'share-primary' : 'share-secondary', () => quote(dm.id, name, f.name, true)));
    const where = [dm, g].find(x => canPropose(x, m.user_id));
    if (where) body.append(btn('譲渡を提案する', 'share-secondary', () => { $('trade-want').close(); propose({ g: where, uid: m.user_id, name: where === dm ? f.name : m.display_name, cards: [{ name, count: 1 }] }); }));
    show();
  }

  // My copies of a card, any printing: the printing they asked for first, then the one I hold most of.
  function myCopies(name) {
    const t = title(name), mine = myEntries().filter(([n, c]) => Number(c) > 0 && title(n) === t);
    mine.sort((a, b) => (b[0] === name) - (a[0] === name) || Number(b[1]) - Number(a[1]));
    return { count: mine.reduce((n, e) => n + Number(e[1]), 0), name: mine.length ? mine[0][0] : '' };
  }
  function have(g, m, name, held) {
    const f = friendOf(m.user_id), dm = f && groups().find(x => x.id === f.group_id), { body, show } = sheet('trade-want', `「${title(name)}」持ってる`);
    const say = (gid, dmOnly) => {
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      window.TCGChat.quote(gid, dmOnly ? `「${title(name)}」持ってるよ！` : `${m.display_name}さんがほしい「${title(name)}」持ってるよ！`, [chatCard(held.name || name)]);
      G().open(gid);
    };
    body.append(el('p', 'share-note', 'チャットの入力欄に、メッセージとカードが入ります。送る前に書き換えられます。'));
    if (g.kind !== 'dm') body.append(btn(`グループ「${g.name}」で言う`, 'share-primary', () => say(g.id, false)));
    if (dm) body.append(btn(`${f.name} さんに個別で送る`, g.kind === 'dm' ? 'share-primary' : 'share-secondary', () => say(dm.id, true)));
    const where = held.count ? [dm, g].find(x => canPropose(x, m.user_id)) : null;
    if (where) body.append(btn('譲渡を提案する', 'share-secondary', () => { $('trade-want').close(); propose({ g: where, uid: m.user_id, name: where === dm ? f.name : m.display_name, mine: [{ name: held.name, count: 1 }], iGive: true }); }));
    show();
  }

  // ---------- proposing ----------
  function agree(then) {
    if (store(AGREED_KEY)) { then(); return; }
    const { d, body, show } = sheet('trade-agree', '譲渡を使う前に'), ul = el('ul', 'trade-rules');
    ['お金のやり取りは禁止です。金額の相談もしないでください。', 'カードの受け渡しは、当人同士の責任で行ってください。', '「あげる・トレード・貸す」と枚数を、OKの前に必ず確認してください。', '困ったことがあったら、通報とブロックを使えます。'].forEach(t => ul.append(el('li', '', t)));
    body.append(ul, btn('わかった', 'share-primary', () => { store(AGREED_KEY, true); d.close(); then(); })); show();
  }
  const total = cards => cards.reduce((n, c) => n + c.count, 0);
  // 「A」×2、「B」×1 ほか2種
  const listText = cards => cards.slice(0, 3).map(c => `「${title(c.name)}」×${c.count}`).join('、') + (cards.length > 3 ? ` ほか${cards.length - 3}種` : '');
  const myEntries = () => (typeof userCollection === 'undefined' ? [] : Object.entries(userCollection));

  // ---------- cards attached in the chat: 「これ使う？」 and トレード ----------
  const tradable = list => list.map(i => ({ name: i.full || (findCard(i.name) || {}).name || i.name, count: 1, image: i.image }));
  function attachActions(gid, list, clear) {
    const g = groups().find(x => x.id === gid);
    if (!ready || !g || !g.trade_enabled) return [];
    return [btn('これ使う？（あげる・貸す）', 'chat-trade-btn', () => offer(g, tradable(list), clear)),
      btn('トレードに出す', 'chat-trade-btn', () => chooseWho(g, 'トレードする相手', p => propose({ ...p, mine: tradable(list), kind: 'exchange', onSent: clear })))];
  }
  // People here I can send a proposal to.
  const partners = g => g.members.filter(m => !m.left_at && m.user_id !== (user && user.id) && canPropose(g, m.user_id));
  const whyNot = g => (!(myRow(g) || {}).trade_send ? '先に、右上のメニューで「譲渡の提案をする」をオンにしてください。'
    : g.kind === 'dm' ? `${g.name} さんが「譲渡の提案を受ける」をオンにすると提案できます。` : '「譲渡の提案を受ける」をオンにしているメンバーが、まだいません。');
  function chooseWho(g, heading, then, everyone) {
    const list = partners(g);
    if (g.kind === 'dm' && list.length) { then({ g, uid: list[0].user_id, name: g.name }); return; }
    const { d, body, show } = sheet('trade-who', heading);
    if (everyone) body.append(btn(g.kind === 'dm' ? 'チャットで聞く' : 'みんなに聞く', 'share-primary', () => { d.close(); everyone(); }), el('p', 'share-note', 'カード付きのメッセージが入力欄に入ります。送る前に書き換えられます。'));
    list.forEach(m => body.append(btn(`${m.display_name} さんに提案する`, 'share-secondary', () => { d.close(); then({ g, uid: m.user_id, name: m.display_name }); })));
    if (!list.length) body.append(el('p', 'share-note', whyNot(g)));
    show();
  }
  function offer(g, cards, clear) {
    chooseWho(g, '誰に聞く？', p => propose({ ...p, iGive: true, mine: cards, onSent: clear }),
      () => window.TCGChat.quote(g.id, 'これ持ってるから使う？', []));
  }

  // where: { g, uid, name, cards?, mine?, kind?, iGive? } cards = theirs that I would like, mine = my own to hand over
  function propose(where) { agree(() => proposeForm(where)); }
  function proposeForm({ g, uid, name, cards, mine: myCards, kind: startKind, iGive: startGive, onSent }) {
    const { d, body, show, msg } = sheet('trade-propose', `${name} さんに譲渡を提案`);
    let kind = startKind || 'give', iGive = Boolean(startGive); const theirs = new Map((cards || []).map(c => [c.name, { ...c, image: imageOf(c.name) }])), mine = new Map((myCards || []).map(c => [c.name, { ...c }]));
    const theyShow = Boolean((rowOf(g, uid) || {}).collection_visible);
    const radios = (heading, options, get, set) => {
      const box = el('div', 'trade-choice'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', heading);
      options.forEach(([key, label]) => { const b = btn(label, 'trade-choice-btn', () => { set(key); draw(); }); b.setAttribute('aria-pressed', String(get() === key)); box.append(b); });
      return box;
    };
    const pick = (map, heading, owned, ownedLabel) => window.TCGCardPicker.open({ owned, ownedLabel, ownedOn: true, max: 10, title: heading, doneLabel: n => `${n}種類を選ぶ`, emptyLabel: '選ばない',
      initial: [...map.keys()].map(chatCard),
      onDone: list => { const old = new Map(map); map.clear(); list.forEach(i => { const full = i.full || i.name; map.set(full, old.get(full) || { name: full, count: 1, image: i.image }); }); draw(); } });
    // My side lists my collection first; their side lists theirs when they show it. Either can search all cards.
    async function choose(map, heading) {
      if (map === mine) { pick(map, heading, myEntries()); return; }
      let entries = [];
      if (theyShow) { try { entries = Object.entries((await rpc('member_collection', { gid: g.id, member: uid })) || {}); } catch (e) { /* search all cards instead */ } }
      pick(map, heading, entries, `${name}さんのコレクションだけ`);
    }
    const picker = (map, heading) => {
      const box = el('div', 'trade-side'), grid = el('div', 'trade-cards'); box.append(el('h4', '', map.size ? `${heading}（${total([...map.values()])}枚）` : heading), grid);
      map.forEach((c, key) => {
        const tile = el('div', 'trade-pick'), step = el('div', 'suggest-stepper');
        step.append(btn('−', 'suggest-step', () => { if (c.count <= 1) map.delete(key); else c.count--; draw(); }, '1枚減らす'), el('span', '', String(c.count)), btn('＋', 'suggest-step', () => { c.count = Math.min(map === mine ? Math.max(c.count, Number(userCollection[key]) || 0) : 99, c.count + 1); draw(); }, '1枚増やす'));
        tile.append(cardThumb(c), step); grid.append(tile);
      });
      box.append(btn(map === mine ? '＋ コレクションから選ぶ' : theyShow ? `＋ ${name}さんのコレクションから選ぶ` : '＋ カードを選ぶ', 'share-secondary', () => choose(map, heading)));
      return box;
    };
    const due = el('input', 'trade-date'); due.type = 'date'; due.min = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); due.setAttribute('aria-label', '返す日');
    const note = el('textarea', 'trade-note'); note.rows = 2; note.maxLength = 300; note.placeholder = 'ひとこと（受け渡しの場所や日など）'; note.setAttribute('aria-label', 'ひとこと');
    // "cards" always go from the giver to the other person; in an exchange I am the giver of my own side.
    const payload = () => (kind === 'exchange' ? { iGive: true, cards: [...mine.values()], back: [...theirs.values()] } : { iGive, cards: [...(iGive ? mine : theirs).values()], back: [] });
    function draw() {
      body.replaceChildren(radios('種類', Object.entries(KIND), () => kind, v => { kind = v; }));
      if (kind !== 'exchange') body.append(radios('どちらのカード', [[false, `${name}さんのカードが欲しい`], [true, '自分のカードを渡す']], () => iGive, v => { iGive = v; }));
      if (kind === 'exchange' || iGive) body.append(picker(mine, '自分が渡すカード'));
      if (kind === 'exchange' || !iGive) body.append(picker(theirs, `${name}さんが渡すカード`));
      if (kind === 'lend') { const lab = el('label', 'trade-due'); lab.append(el('span', '', '返す日'), due); body.append(lab); }
      body.append(note, btn('内容を確認する', 'share-primary', () => {
        const p = payload();
        if (!p.cards.length || (kind === 'exchange' && !p.back.length)) { msg(kind === 'exchange' ? 'お互いのカードを選んでください。' : 'カードを選んでください。', true); return; }
        if (kind === 'lend' && !due.value) { msg('返す日を決めてください。', true); return; }
        msg(''); confirmStep(p);
      }));
    }
    const proposalText = p => (kind === 'exchange' ? `トレードの相談：${listText(p.cards)} を渡すから、${listText(p.back)} がほしい`
      : p.iGive ? `${listText(p.cards)} 持ってるから使う？（${KIND[kind]}${kind === 'lend' ? '・返す日 ' + dateText(due.value + 'T00:00:00') : ''}）`
        : `${listText(p.cards)} がほしい（${kind === 'lend' ? '借りたい' : 'ゆずってほしい'}）`);
    function confirmStep(p) {
      const send = btn('この内容で提案する', 'share-primary', async () => {
        send.disabled = true; msg('送っています…');
        const pack = list => list.map(c => ({ name: c.name, count: c.count, image: c.image || imageOf(c.name) || undefined }));
        let t;
        try { t = await rpc('propose_trade', { gid: g.id, other: uid, trade_kind: kind, i_give: p.iGive, give_cards: pack(p.cards), return_cards: pack(p.back), due: kind === 'lend' ? due.value : null, message: note.value }); }
        catch (e) { send.disabled = false; msg(friendly(e), true); return; }
        // The proposal itself is saved; the chat message only points to it.
        try {
          await rpc('send_message', { gid: g.id, cid: crypto.randomUUID(), msg: `${g.kind === 'dm' ? '' : name + 'さんへ、'}${proposalText(p)}\n${location.origin + location.pathname}?trade=${t.id}`,
            attached: [...p.cards, ...p.back].slice(0, 10).map(c => { const i = chatCard(c.name); return { key: i.key, name: i.name, code: i.code, image: i.image }; }) });
        } catch (e) { window.alert('提案は届きましたが、チャットには送れませんでした。'); }
        d.close(); if (onSent) onSent(); await refresh(); G().open(g.id);
      });
      body.replaceChildren(el('p', 'trade-confirm-lead', 'この内容で間違いないか、確認してください。'),
        tradeBody({ kind, i_give: p.iGive, other_name: name, cards: p.cards, back_cards: p.back, due_date: due.value, note: note.value }),
        el('p', 'share-note', '提案したあとは変更できません。変えたい時は、キャンセルして新しく提案します。'), send, btn('戻る', 'share-secondary', draw));
    }
    draw(); show();
  }

  // ---------- one hand-over ----------
  function dateText(iso) { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; }
  function tradeBody(t) {
    const box = el('div', 'trade-body'), giver = t.i_give ? 'あなた' : `${t.other_name}さん`, taker = t.i_give ? `${t.other_name}さん` : 'あなた';
    const side = (text, cards) => { const s = el('div', 'trade-side'), grid = el('div', 'trade-cards'); cards.forEach(c => grid.append(cardThumb(c))); s.append(el('h4', '', text), grid); return s; };
    box.append(el('span', 'trade-kind is-' + t.kind, KIND[t.kind]), side(`${giver} → ${taker}（${total(t.cards)}枚）`, t.cards));
    if (t.back_cards && t.back_cards.length) box.append(side(`${taker} → ${giver}（${total(t.back_cards)}枚）`, t.back_cards));
    if (t.kind === 'lend' && t.due_date) box.append(el('p', 'trade-due-text', `返す日：${dateText(t.due_date + 'T00:00:00')}`));
    if (t.note) box.append(el('p', 'trade-note-text', t.note));
    return box;
  }
  function openTradeView(t) {
    const { d, body, show, msg } = sheet('trade-view', '譲渡の相談');
    const run = (name, args, ask) => async e => {
      if (ask && !window.confirm(ask)) return;
      const b = e.currentTarget; b.disabled = true; msg('');
      try { const next = await rpc(name, { tid: t.id, ...args }); await refresh(); if (next) openTradeView(next); else d.close(); } catch (err) { b.disabled = false; msg(friendly(err), true); }
    };
    body.append(el('p', 'trade-state', `${t.other_name} さん・${STATUS[t.status]}`), tradeBody(t));
    const ops = el('div', 'trade-ops');
    if (t.status === 'proposed' && !t.i_proposed) ops.append(btn('OKする', 'share-primary', e => { const b = { currentTarget: e.currentTarget }; agree(() => run('answer_trade', { accept: true }, `${KIND[t.kind]}：カードと枚数を確認しましたか？\nOKすると、受け渡し待ちになります。`)(b)); }), btn('見送る', 'share-secondary', run('answer_trade', { accept: false })));
    if (t.status === 'accepted') ops.append(btn('受け渡し完了', 'share-primary', run('complete_trade', {}, t.kind === 'lend' ? 'カードを受け渡しましたか？\n「貸出中」になります。コレクションの枚数は変わりません。' : 'カードを受け渡しましたか？\n二人のコレクションの枚数が変わります。')));
    if (t.status === 'proposed' || t.status === 'accepted') ops.append(btn('キャンセル', 'share-secondary', run('cancel_trade', {}, 'この譲渡をキャンセルしますか？')));
    if (t.status === 'lent') ops.append(btn('返却した', 'share-primary', run('return_trade', {}, 'カードは返却されましたか？')));
    if (t.can_undo) ops.append(btn(t.i_give ? 'まだ渡していない（完了を取り消す）' : 'まだ受け取っていない（完了を取り消す）', 'share-secondary', run('undo_trade', {}, '完了を取り消して「受け渡し待ち」に戻しますか？\n変わったコレクションの枚数も戻ります。')));
    body.append(ops);
    const log = el('ol', 'trade-log'); (t.events || []).forEach(ev => log.append(el('li', '', `${dateText(ev.at)} ${ev.mine ? 'あなた' : ev.admin ? 'グループの作成者' : t.other_name + 'さん'}：${ACTION[ev.action] || ev.action}`)));
    body.append(el('h4', '', '履歴'), log, btn('この譲渡について通報', 'group-link', () => { d.close(); report(t.other_id, t.other_name, t.id); }));
    show();
  }
  async function openTrade(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    if (!user) { window.TCGAccount?.open(); return; }
    try { openTradeView(await rpc('get_trade', { tid: id })); } catch (e) { window.alert(friendly(e)); }
  }
  function tradeRow(t) {
    const row = btn('', 'trade-row' + (todo(t) ? ' is-todo' : ''), () => openTradeView(t)), img = el('img'); img.alt = ''; const src = t.cards[0].image || imageOf(t.cards[0].name); if (src) img.src = src;
    const text = el('span', 'trade-row-text'), n = t.cards.length + (t.back_cards || []).length;
    text.append(el('strong', '', `${title(t.cards[0].name)}${n > 1 ? ` ほか${n - 1}種` : ''}`),
      el('small', '', `${t.other_name}さん・${KIND[t.kind]}${t.status === 'lent' && t.due_date ? `・返す日 ${dateText(t.due_date + 'T00:00:00')}` : ''}`));
    row.append(img, text, el('span', 'trade-tag is-' + t.status, t.status === 'proposed' && !t.i_proposed ? '返事をする' : STATUS[t.status])); return row;
  }
  function openTrades() {
    const { body, show } = sheet('trade-list', '譲渡の一覧');
    if (!trades.length) body.append(el('p', 'share-note', 'まだ譲渡の記録はありません。'));
    trades.forEach(t => body.append(tradeRow(t))); show();
  }
  // In chat: the two people see the state; everyone else sees that it is between those two.
  function chatPreview(id) {
    const t = trades.find(x => x.id === id), b = btn('', 'chat-deck chat-trade', () => openTrade(id), '譲渡の相談を開く'), text = el('span', 'chat-deck-text');
    text.append(el('strong', '', '譲渡の相談'), el('small', '', t ? STATUS[t.status] : '相談している2人だけが開けます')); b.append(text); b.disabled = !t; return b;
  }

  // ---------- 「このカード、譲ってくれる？」 (a shared deck is missing a card I hold) ----------
  function requestRow(r) {
    const row = el('div', 'trade-match trade-request'), text = el('div', 'trade-row-text');
    text.append(el('strong', '', `${r.title} があと${r.remaining}枚必要`), el('small', '', `${r.owner_name}さんのデッキ「${r.deck_name}」・あなたの所持 ${r.held}枚`));
    const ops = el('div', 'trade-match-ops');
    ops.append(btn('譲る', 'share-primary', () => openRequestView(r)));
    text.append(ops); row.append(cardThumb({ name: r.name, count: r.remaining, image: r.image }, 'is-small'), text);
    return row;
  }
  function openRequestView(r) {
    const { d, body, show, msg } = sheet('trade-request', 'このカード、譲ってくれる？');
    let pick = (r.printings[0] || {}).name || '';
    const howMany = () => Math.min(r.remaining, Number((r.printings.find(p => p.name === pick) || {}).count) || 0);
    body.append(el('p', 'share-note', `${r.owner_name}さんのデッキ「${r.deck_name}」に「${r.title}」があと${r.remaining}枚必要です。` +
      '早い者勝ちです。「譲る」を押すと、その場で受け渡し待ちの譲渡になります。'));
    const list = el('div', 'trade-cards');
    const draw = () => {
      list.replaceChildren();
      r.printings.forEach(p => {
        const tile = el('div', 'trade-pick' + (p.name === pick ? ' is-picked' : ''));
        tile.append(cardThumb({ name: p.name, count: p.count }));
        if (r.printings.length > 1) {
          const choose = btn(p.name === pick ? '選択中' : 'これを譲る', p.name === pick ? 'share-primary' : 'share-secondary', () => { pick = p.name; draw(); });
          choose.setAttribute('aria-pressed', String(p.name === pick)); tile.append(choose);
        }
        list.append(tile);
      });
      give.textContent = `${howMany()}枚譲る`;
    };
    if (r.printings.length > 1) body.append(el('p', 'share-note', '譲るカード（版）を選んでください。'));
    let busy = false;
    const give = btn('', 'share-primary', () => agree(async () => {
      if (busy) return; busy = true; give.disabled = true; msg('');
      try { const t = await rpc('approve_card_request', { rid: r.id, card_name: pick }); await refresh(); d.close(); if (t) openTradeView(t); }
      catch (err) { msg(friendly(err), true); refresh(); }
      busy = false; give.disabled = false;
    }));
    body.append(list, el('div', 'trade-ops'));
    body.lastChild.append(give, btn('今はしない', 'share-secondary', () => d.close()));
    draw(); show();
  }
  async function openRequest(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    if (!user) { window.TCGAccount?.open(); return; }
    await refresh();
    const r = requests.find(x => x.id === id);
    if (r) openRequestView(r); else window.alert('この募集はもう終わったか、今は答えられません。');
  }
  // Notifications of requests that are over are taken off the phone when the site opens.
  async function closeDoneNotices() {
    try {
      const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration(); if (!reg || !reg.getNotifications) return;
      const open = new Set(requests.map(r => 'request-' + r.id));
      (await reg.getNotifications()).forEach(n => { if (/^request-/.test(n.tag || '') && !open.has(n.tag)) n.close(); });
    } catch (e) { /* ignore */ }
  }

  // ---------- home ----------
  function renderHome() {
    const box = $('home-trades'), list = $('home-trade-list'); if (!box || !list) return;
    const open = ready && user ? trades.filter(t => todo(t) || t.status === 'lent') : [], found = ready && user ? matches : [], asked = ready && user ? requests : [];
    box.hidden = !open.length && !found.length && !asked.length; list.replaceChildren();
    if (box.hidden) return;
    asked.slice(0, 5).forEach(r => list.append(requestRow(r)));
    if (asked.length > 5) list.append(el('p', 'home-empty', `ほか${asked.length - 5}件の募集`));
    open.slice(0, 5).forEach(t => list.append(tradeRow(t)));
    found.slice(0, 6).forEach(m => {
      const row = el('div', 'trade-match'), held = m.cards.reduce((n, c) => n + c.count, 0), gid = m.dm_id || m.group_ids[0], card = m.cards[0];
      const text = el('div', 'trade-row-text'); text.append(el('strong', '', m.title), el('small', '', `${m.name}さんが譲渡できます（所持${held}枚）`));
      const ops = el('div', 'trade-match-ops'), g = groups().find(x => x.id === gid);
      ops.append(btn('チャットで相談', 'share-secondary', () => quote(gid, card.name, m.name, gid === m.dm_id)));
      if (g) ops.append(btn('提案する', 'share-primary', () => propose({ g, uid: m.user_id, name: m.name, cards: [{ name: card.name, count: Math.min(m.want_count, card.count) }] })));
      text.append(ops); row.append(cardThumb({ name: card.name, count: held }, 'is-small'), text); list.append(row);
    });
    if (found.length > 6) list.append(el('p', 'home-empty', `ほか${found.length - 6}件`));
  }

  // ---------- links (?friend=CODE, ?trade=ID, ?friends=1) ----------
  function captureLink() {
    const params = new URLSearchParams(location.search), keep = {};
    ['friend', 'trade', 'friends', 'request'].forEach(k => { if (params.has(k)) { keep[k] = params.get(k); params.delete(k); } });
    if (!Object.keys(keep).length) return;
    store(PENDING_KEY, keep); // survives the Google login round trip
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
  }
  function resumeLink() {
    const p = store(PENDING_KEY); if (!p) return;
    try { localStorage.removeItem(PENDING_KEY); } catch (e) { /* ignore */ }
    if (p.friends || p.friend) G().showFriends();
    if (p.friend) openAdd(String(p.friend).toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (p.trade) openTrade(p.trade);
    if (p.request) openRequest(p.request);
  }

  document.addEventListener('tcg:auth', e => {
    const next = (e.detail && e.detail.user) || null;
    if ((next && next.id) === (user && user.id)) { user = next; return; }
    user = next; ready = false; data = { profile: null, friends: [], blocked: [] }; trades = []; matches = []; requests = [];
    renderHome(); if (user) refresh(); else if (store(PENDING_KEY)) window.TCGAccount?.open();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  document.addEventListener('tcg:data-synced', e => { if (e.detail && (e.detail.favorite || e.detail.collection)) refresh(); });
  setInterval(() => { if (user && ready && document.visibilityState === 'visible') refresh(); }, 60000);
  captureLink();
  function start() { $('home-trades-all')?.addEventListener('click', openTrades); renderHome(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  window.TCGFriends = { available: () => ready && Boolean(user), badge, profileName, page, settings, memberActions, friendMenu, attachActions, myEntries, chatPreview, openTrade, openTrades, openRequest, renderHome, refresh };
})();
