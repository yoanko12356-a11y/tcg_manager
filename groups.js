/* Groups (Stage 2 step 3): my groups, create / join (invite link or code), members,
   per-group display names, invite sharing, owner-granted permissions, leave / remove / delete.
   Data rules live in supabase/002_groups.sql (Row Level Security + functions). */
(function () {
  'use strict';
  const PENDING_KEY = 'tcg_pending_join';
  const PERMS = [
    ['rename', 'グループ名の変更'],
    ['invite', '招待の作り直し'],
    ['remove', 'メンバーを外す'],
    ['delete_messages', 'メッセージの削除']
  ];
  const $ = id => document.getElementById(id);
  let user = null, authKnown = false, groups = [], currentId = null, loading = false, loadError = '', menuOpen = false;
  let friendsOpen = false; // the フレンドの管理 part under the talk list

  // ---------- small DOM helpers ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(text, cls, onClick) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function avatar(url, name) {
    if (url) {
      const img = el('img', 'group-avatar');
      img.src = url; img.alt = ''; img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.replaceWith(initial(name)), { once: true });
      return img;
    }
    return initial(name);
  }
  // The group's own icon, or its first letter on a colored square.
  function groupIcon(g, cls) {
    const box = el('span', 'group-icon' + (cls ? ' ' + cls : ''));
    const letter = () => { box.replaceChildren(); box.classList.add('is-letter'); box.textContent = String(g.name || '?').trim().charAt(0) || '?'; };
    if (g.icon_url) {
      const img = el('img'); img.src = g.icon_url; img.alt = ''; img.addEventListener('error', letter, { once: true });
      box.append(img);
    } else letter();
    return box;
  }
  async function changeGroupIcon(g, remove) {
    try {
      let url = null;
      if (!remove) {
        const blob = await window.TCGIcons.pick(); if (!blob) return;
        url = await window.TCGIcons.upload('groups/' + g.id, blob);
      } else if (!window.confirm('グループのアイコンを外しますか？')) return;
      await rpc('set_group_icon', { gid: g.id, url });
      if (g.icon_url && g.icon_url !== url) window.TCGIcons.remove(g.icon_url);
      await load();
    } catch (e) { window.alert(friendly(e)); }
  }
  function initial(name) { return el('span', 'group-avatar group-avatar-initial', String(name || '?').trim().charAt(0) || '?'); }
  function cleanCode(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function prettyCode(code) { const c = cleanCode(code); return c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c; }
  function inviteUrl(code) { return location.origin + location.pathname + '?join=' + cleanCode(code); }
  function friendly(error) {
    const text = String((error && error.message) || error || '');
    if (/fetch|network|Failed to load/i.test(text)) return '通信できませんでした。電波のよい所で、もう一度お試しください。';
    if (/schema cache|does not exist|PGRST20[2-5]/i.test(text + (error && error.code))) return 'グループ機能の準備ができていません（データベースの初期設定待ち）。';
    if (/check constraint.*display_name|display_name/.test(text)) return '表示名は1〜30文字で入力してください。';
    if (/check constraint.*name/.test(text)) return 'グループ名は1〜40文字で入力してください。';
    return text || 'うまくいきませんでした。';
  }
  const me = () => user && user.id;
  const myRow = g => g && g.members.find(m => m.user_id === me() && !m.left_at);
  const isOwner = g => Boolean(g && g.owner_id === me());
  const can = (g, perm) => { const r = myRow(g); return Boolean(r && (r.role === 'owner' || (r.permissions || []).includes(perm))); };
  const defaultName = () => (window.TCGAccount?.displayName(user) || '').slice(0, 30);
  const myAvatar = () => window.TCGAccount?.avatarUrl(user) || null;

  // ---------- data ----------
  async function sb() { return window.TCGCloud.client(); }
  let shownSign = '';
  async function load() {
    if (!user) { groups = []; shownSign = ''; render(); return; }
    const before = shownSign;
    loading = true; if (!groups.length || loadError) { loadError = ''; render(); }
    try {
      const client = await sb();
      // Newest columns first; each fallback is for a database where a later supabase/*.sql is not run yet.
      const selects = [
        'id,name,invite_code,owner_id,created_at,icon_url,kind,trade_enabled,group_members(user_id,display_name,avatar_url,role,permissions,joined_at,left_at,trade_send,trade_accept,collection_visible,wanted_visible,suggest_in_chat)',
        'id,name,invite_code,owner_id,created_at,icon_url,kind,trade_enabled,group_members(user_id,display_name,avatar_url,role,permissions,joined_at,left_at,trade_send,trade_accept,collection_visible,wanted_visible)',
        'id,name,invite_code,owner_id,created_at,icon_url,kind,trade_enabled,group_members(user_id,display_name,avatar_url,role,permissions,joined_at,left_at,trade_send,trade_accept,collection_visible)',
        'id,name,invite_code,owner_id,created_at,icon_url,group_members(user_id,display_name,avatar_url,role,permissions,joined_at,left_at)',
        'id,name,invite_code,owner_id,created_at,group_members(user_id,display_name,avatar_url,role,permissions,joined_at,left_at)'
      ];
      let data = null, error = null;
      for (const cols of selects) {
        ({ data, error } = await client.from('groups').select(cols).order('created_at', { ascending: false }));
        if (!error || !/icon_url|kind|trade_|collection_visible|wanted_visible|suggest_in_chat|42703|PGRST204/.test(String(error.message) + error.code)) break;
      }
      if (error) throw error;
      groups = (data || []).map(g => ({ ...g, members: (g.group_members || []).sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : String(a.joined_at).localeCompare(String(b.joined_at)))) }));
      // A one-to-one chat with a friend is shown under the friend's name and picture.
      groups.filter(g => g.kind === 'dm').forEach(g => {
        const friend = g.members.find(m => m.user_id !== me());
        g.friend = friend || null; g.name = friend ? friend.display_name : 'フレンド'; g.icon_url = friend ? friend.avatar_url : null;
      });
      if (currentId && !groups.some(g => g.id === currentId)) currentId = null;
    } catch (e) { loadError = friendly(e); }
    loading = false; shownSign = JSON.stringify([user && user.id, groups, loadError]);
    if (shownSign !== before || !groups.length) render(); // nothing new: the screen stays as it is
    document.dispatchEvent(new CustomEvent('tcg:groups', { detail: { groups } }));
  }
  async function rpc(name, args) {
    const client = await sb();
    const { data, error } = await client.rpc(name, args);
    if (error) throw error;
    return data;
  }

  // ---------- rendering ----------
  function render() {
    const back = window.TCGKeepImages?.($('group-root')); // loaded pictures stay, so nothing blinks
    const typing = document.activeElement;
    draw(); back?.();
    if (typing !== document.activeElement && typing.isConnected && typing.matches('.chat-input')) typing.focus({ preventScroll: true });
  }
  function draw() {
    const root = $('group-root'); if (!root) return;
    root.replaceChildren();
    if (!authKnown) { root.append(placeholder('読み込み中…')); return; }
    if (!user) {
      const box = placeholder('グループを作ったり、招待されたグループに参加したりするには、ログインしてください。');
      box.append(btn('Googleでログイン', 'group-primary', () => window.TCGAccount?.open()));
      if (pendingCode()) box.append(el('p', 'group-note', `招待コード ${prettyCode(pendingCode())} のグループには、ログイン後に参加できます。`));
      root.append(box);
      return;
    }
    const current = groups.find(g => g.id === currentId);
    if (!current) { window.TCGChat?.close(); menuOpen = false; document.body.classList.remove('group-menu-open'); }
    root.append(current ? detail(current) : list());
  }
  function placeholder(text) {
    const box = el('section', 'group-placeholder');
    const icon = el('img', 'group-placeholder-icon'); icon.src = 'images/nav-group.svg'; icon.alt = '';
    box.append(icon, el('h2', '', 'トーク'), el('p', '', text));
    return box;
  }

  // The talk list: groups and friends together, newest message first.
  function list() {
    const F = window.TCGFriends, friends = Boolean(F?.available());
    const wrap = el('section', 'group-page');
    const head = el('div', 'group-head');
    head.append(el('h2', 'group-title', 'トーク'));
    const actions = el('div', 'group-head-actions');
    if (friends) actions.append(btn('譲渡の一覧', 'group-secondary', F.openTrades));
    actions.append(btn('＋ 追加', 'group-primary', openAddMenu));
    head.append(actions);
    wrap.append(head);
    if (loading && !groups.length) wrap.append(el('p', 'group-note', '読み込み中…'));
    if (loadError) wrap.append(el('p', 'group-error', loadError));
    if (friends) wrap.append(...F.incoming());
    // A one-to-one chat is listed while that person is a friend.
    const shown = groups.filter(g => g.kind !== 'dm' || (friends && F.isFriendChat(g.id)));
    if (!loading && !loadError && !shown.length) {
      wrap.append(el('p', 'group-empty', 'まだトークがありません。「＋ 追加」から、グループを作る・招待コードで参加する・フレンドを追加する、ができます。'));
    }
    const rows = el('div', 'talk-list');
    window.TCGHome.byLatest(shown).forEach(g => rows.append(window.TCGHome.talkRow(g, () => { currentId = g.id; menuOpen = false; render(); window.scrollTo(0, 0); })));
    if (shown.length) wrap.append(rows);
    if (friends) {
      const more = el('details', 'talk-friends'), box = F.manage();
      more.open = friendsOpen; more.addEventListener('toggle', () => { friendsOpen = more.open; });
      more.append(el('summary', '', 'フレンドコード・フレンドの管理'), box);
      wrap.append(more);
    }
    return wrap;
  }
  function openAddMenu() {
    dialog('追加', form => {
      const pick = (title, note, run) => {
        const b = btn('', 'talk-add', () => { $('group-dialog').close(); run(); }); b.type = 'button';
        b.append(el('strong', '', title), el('small', '', note)); form.append(b);
      };
      if (window.TCGFriends?.available()) pick('フレンドを追加', '相手のフレンドコードで申請します。', () => window.TCGFriends.openAdd(''));
      pick('グループを作る', '作ったあと、招待リンクで友達を呼べます。', openCreate);
      pick('コードでグループに参加', '届いた招待コードを入力します。', () => openJoin(''));
    });
  }

  // What I see in this chat. Until supabase/013_suggest_in_chat.sql is run the column is missing and nothing is shown.
  function chatSettings(g) {
    const mine = g.members.find(m => m.user_id === me() && !m.left_at);
    if (!mine || !('suggest_in_chat' in mine)) return null;
    const box = el('div', 'group-section'), lab = el('label', 'trade-switch'), c = el('input'), text = el('span'), msg = el('p', 'group-error');
    c.type = 'checkbox'; c.checked = mine.suggest_in_chat; msg.setAttribute('role', 'status');
    text.append(el('strong', '', '構築提案をチャットに表示'), el('small', '', 'オフにすると、あなたの画面にだけ出なくなります。提案はデッキの画面で見られます。'));
    c.addEventListener('change', async () => {
      c.disabled = true; msg.textContent = '';
      try { await rpc('set_my_suggest_in_chat', { gid: g.id, show: c.checked }); await load(); window.TCGChat?.refreshUnread(); }
      catch (e) { c.checked = !c.checked; msg.textContent = friendly(e); }
      c.disabled = false;
    });
    lab.append(c, text); box.append(el('h3', '', 'チャットの表示'), lab, msg); return box;
  }
  function detail(g) {
    const wrap = el('section', 'group-page');
    const head = el('div', 'group-head');
    const back = btn('〈', 'group-back', () => { currentId = null; render(); });
    back.setAttribute('aria-label', 'トーク一覧に戻る');
    const activeCount = g.members.filter(m => !m.left_at).length;
    const title = el('div', 'group-head-title');
    title.append(el('h2', 'group-title', g.name), el('span', 'group-head-meta', g.kind === 'dm' ? 'フレンド' : `メンバー ${activeCount}人`));
    // The chat fills the page; members, invite and settings slide in from the side.
    const menuBtn = btn('', 'group-menu-btn', () => setMenu(true));
    menuBtn.setAttribute('aria-label', 'メンバー・招待・設定を開く'); menuBtn.setAttribute('aria-expanded', String(menuOpen)); menuBtn.setAttribute('aria-controls', 'group-drawer');
    menuBtn.append(el('span', 'group-menu-icon'));
    head.append(back, groupIcon(g, 'group-head-icon'), title, menuBtn);
    wrap.append(head);
    wrap.classList.add('group-page-chat');
    if (loadError) wrap.append(el('p', 'group-error', loadError));
    const box = el('div', 'group-chat');
    wrap.append(box);
    if (window.TCGChat) window.TCGChat.mount(box, g, { can: perm => can(g, perm) });
    else box.append(el('p', 'group-note', 'チャットを読み込めませんでした。ページを再読み込みしてください。'));

    const backdrop = btn('', 'group-drawer-backdrop', () => setMenu(false));
    backdrop.setAttribute('aria-label', 'メニューを閉じる'); backdrop.tabIndex = -1;
    const drawer = el('aside', 'group-drawer'); drawer.id = 'group-drawer'; drawer.setAttribute('aria-label', 'メンバー・招待・設定');
    const dhead = el('div', 'group-drawer-head');
    const dtitle = el('div', 'group-drawer-title');
    const dname = el('div', 'group-drawer-name');
    dname.append(groupIcon(g, 'group-drawer-icon'), el('strong', '', g.name));
    dtitle.append(dname);
    if (g.kind !== 'dm' && can(g, 'rename')) {
      const edits = el('div', 'group-drawer-edits');
      edits.append(btn('グループ名を変更', 'group-link', () => openRename(g)), btn('アイコンを変更', 'group-link', () => changeGroupIcon(g)));
      if (g.icon_url) edits.append(btn('アイコンを外す', 'group-link', () => changeGroupIcon(g, true)));
      dtitle.append(edits);
    }
    const closeBtn = btn('×', 'group-drawer-close', () => setMenu(false)); closeBtn.setAttribute('aria-label', 'メニューを閉じる');
    dhead.append(dtitle, closeBtn);
    const side = el('div', 'group-drawer-body');
    drawer.append(dhead, side);
    wrap.append(backdrop, drawer);
    wrap.classList.toggle('is-menu-open', menuOpen);
    document.body.classList.toggle('group-menu-open', menuOpen);

    const shown = chatSettings(g); if (shown) side.append(shown);
    if (window.TCGFriends?.available()) side.append(window.TCGFriends.settings(g, isOwner(g) && g.kind !== 'dm'));
    if (g.kind === 'dm') { side.append(window.TCGFriends.friendMenu(g)); return wrap; }

    // Invite
    const invite = el('div', 'group-section');
    invite.append(el('h3', '', '友達を招待'));
    invite.append(el('p', 'group-note', 'リンクを送るか、コードを伝えてください。受け取った人は、ログインして自分の表示名を決めると参加できます。'));
    const codeRow = el('div', 'group-invite-row');
    const code = el('code', 'group-code', prettyCode(g.invite_code));
    codeRow.append(el('span', 'group-label', '招待コード'), code);
    const inviteButtons = el('div', 'group-invite-actions');
    inviteButtons.append(btn('リンクをコピー', 'group-secondary', e => copy(inviteUrl(g.invite_code), e.currentTarget, 'コピーしました')));
    inviteButtons.append(btn('コードをコピー', 'group-secondary', e => copy(prettyCode(g.invite_code), e.currentTarget, 'コピーしました')));
    if (navigator.share) inviteButtons.append(btn('送る…', 'group-secondary', () => navigator.share({ title: 'TCG Manager', text: `「${g.name}」に参加しよう（招待コード ${prettyCode(g.invite_code)}）`, url: inviteUrl(g.invite_code) }).catch(() => {})));
    if (can(g, 'invite')) inviteButtons.append(btn('招待を作り直す', 'group-link group-danger-link', () => confirmAction(
      '招待を作り直しますか？', '今の招待リンクと招待コードは使えなくなります。すでに参加しているメンバーはそのままです。', '作り直す',
      async () => { await rpc('renew_invite', { gid: g.id }); await load(); })));
    invite.append(codeRow, inviteButtons);
    side.append(invite);

    // Members
    const members = el('div', 'group-section');
    const active = g.members.filter(m => !m.left_at);
    members.append(el('h3', '', `メンバー（${active.length}人）`));
    const ul = el('ul', 'group-members');
    for (const m of active) {
      const li = el('li', 'group-member');
      const info = el('div', 'group-member-info');
      const name = el('strong', '', m.display_name);
      const tags = el('span', 'group-member-tags');
      if (m.user_id === me()) tags.append(el('span', 'group-tag group-tag-me', 'あなた'));
      if (m.role === 'owner') tags.append(el('span', 'group-tag group-tag-owner', '作成者'));
      for (const [key, label] of PERMS) if ((m.permissions || []).includes(key)) tags.append(el('span', 'group-tag', label));
      info.append(name, tags);
      const ops = el('div', 'group-member-ops');
      if (m.user_id === me()) ops.append(btn('表示名を変更', 'group-link', () => openMyName(g)));
      if (isOwner(g) && m.role !== 'owner') ops.append(btn('権限', 'group-link', () => openPermissions(g, m)));
      if (can(g, 'remove') && m.role !== 'owner' && m.user_id !== me()) ops.append(btn('外す', 'group-link group-danger-link', () => confirmAction(
        `${m.display_name} さんを外しますか？`, 'このグループが見えなくなります。これまでのメッセージは「退会したメンバー」として残ります。招待リンクがあれば、また参加できます。', '外す',
        async () => { await rpc('remove_member', { gid: g.id, member: m.user_id }); await load(); })));
      if (m.user_id !== me() && window.TCGFriends?.available()) window.TCGFriends.memberActions(g, m).forEach(b => ops.append(b));
      li.append(avatar(m.avatar_url, m.display_name), info, ops);
      ul.append(li);
    }
    members.append(ul);
    side.append(members);

    // Leave / delete
    const danger = el('div', 'group-section group-danger-zone');
    if (isOwner(g)) {
      danger.append(el('p', 'group-note', '作成者はグループから抜けられません。グループをなくす場合は削除してください。'));
      danger.append(btn('グループを削除', 'group-danger', () => confirmAction(
        `「${g.name}」を削除しますか？`, 'メンバー全員からこのグループが消えます。元に戻せません。', '削除する',
        async () => { await rpc('delete_group', { gid: g.id }); currentId = null; await load(); }, g.name)));
    } else {
      danger.append(btn('このグループを退会', 'group-danger', () => confirmAction(
        `「${g.name}」を退会しますか？`, 'このグループが見えなくなります。これまでのメッセージは「退会したメンバー」として残ります。招待リンクがあれば、また参加できます。', '退会する',
        async () => { await rpc('leave_group', { gid: g.id }); currentId = null; await load(); })));
    }
    side.append(danger);
    return wrap;
  }

  async function copy(text, button, done) {
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      const t = el('textarea'); t.value = text; document.body.append(t); t.select();
      try { document.execCommand('copy'); } catch (err) { /* ignore */ }
      t.remove();
    }
    const old = button.textContent; button.textContent = done; button.disabled = true;
    setTimeout(() => { button.textContent = old; button.disabled = false; }, 1500);
  }

  // ---------- dialogs ----------
  function dialog(title, build) {
    const d = $('group-dialog');
    d.replaceChildren();
    const head = el('div', 'group-dialog-head');
    const h = el('h2', '', title); h.id = 'group-dialog-title';
    const close = btn('×', 'group-dialog-close', () => d.close()); close.setAttribute('aria-label', '閉じる');
    head.append(h, close);
    const form = el('form', 'group-form');
    form.method = 'dialog';
    const msg = el('p', 'group-error'); msg.setAttribute('role', 'alert');
    d.append(head, form);
    build(form, msg);
    form.append(msg);
    if (!d.open) d.showModal();
    form.querySelector('input:not([type=checkbox])')?.focus();
    return d;
  }
  function field(label, value, max, hint) {
    const wrap = el('label', 'group-field');
    wrap.append(el('span', '', label));
    const input = el('input'); input.type = 'text'; input.value = value || ''; input.maxLength = max; input.required = true; input.autocomplete = 'off';
    wrap.append(input);
    if (hint) wrap.append(el('small', '', hint));
    return { wrap, input };
  }
  function submitRow(label, form, msg, action) {
    const row = el('div', 'group-dialog-actions');
    const cancel = btn('キャンセル', 'group-secondary', () => $('group-dialog').close());
    const ok = el('button', 'group-primary', label); ok.type = 'submit';
    row.append(cancel, ok);
    form.append(row);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      ok.disabled = true; msg.textContent = '';
      try { await action(); $('group-dialog').close(); }
      catch (err) { msg.textContent = friendly(err); }
      finally { ok.disabled = false; }
    });
    return ok;
  }

  function openCreate() {
    dialog('グループを作る', (form, msg) => {
      const name = field('グループ名', '', 40, '1〜40文字。あとから変更できます。');
      const mine = field('このグループでのあなたの表示名', defaultName(), 30, 'グループのメンバーに表示されます。あとから変更できます。');
      form.append(name.wrap, mine.wrap);
      submitRow('作る', form, msg, async () => {
        const gid = await rpc('create_group', { group_name: name.input.value.trim(), my_name: mine.input.value.trim(), my_avatar: myAvatar() });
        currentId = gid; await load();
      });
    });
  }

  async function openJoin(code) {
    dialog('グループに参加', (form, msg) => {
      const codeField = field('招待コード', prettyCode(code), 12, '例：ABCD-EFGH（ハイフンや小文字は気にしなくてOK）');
      const preview = el('p', 'group-preview');
      const mine = field('このグループでのあなたの表示名', defaultName(), 30, 'グループのメンバーに表示されます。あとから変更できます。');
      form.append(codeField.wrap, preview, mine.wrap);
      let timer = null, previewed = null;
      const check = async () => {
        const c = cleanCode(codeField.input.value);
        previewed = null; preview.textContent = ''; preview.classList.remove('is-error');
        if (c.length !== 8) return;
        preview.textContent = '確認中…';
        try {
          const rows = await rpc('preview_invite', { code: c });
          const row = rows && rows[0];
          if (!row) { preview.textContent = 'この招待コードのグループは見つかりません。新しい招待をもらってください。'; preview.classList.add('is-error'); return; }
          previewed = row;
          preview.textContent = row.already_member ? `「${row.group_name}」にはすでに参加しています。` : `「${row.group_name}」（メンバー ${row.member_count}人）に参加します。`;
        } catch (err) { preview.textContent = friendly(err); preview.classList.add('is-error'); }
      };
      codeField.input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 350); });
      if (code) check();
      submitRow('参加する', form, msg, async () => {
        const c = cleanCode(codeField.input.value);
        if (c.length !== 8) throw new Error('招待コードは8文字です。');
        if (previewed && previewed.already_member) { clearPending(); currentId = previewed.group_id; await load(); return; }
        const gid = await rpc('join_group', { code: c, my_name: mine.input.value.trim(), my_avatar: myAvatar() });
        clearPending(); currentId = gid; await load();
      });
    });
    $('group-dialog').addEventListener('close', clearPending, { once: true });
  }

  function openMyName(g) {
    const row = myRow(g);
    dialog('表示名を変更', (form, msg) => {
      const mine = field(`「${g.name}」でのあなたの表示名`, row ? row.display_name : defaultName(), 30, 'このグループのメンバーに表示されます。ほかのグループには影響しません。');
      form.append(mine.wrap);
      submitRow('変更する', form, msg, async () => {
        const client = await sb();
        const { error } = await client.from('group_members').update({ display_name: mine.input.value.trim() }).eq('group_id', g.id).eq('user_id', me());
        if (error) throw error;
        await load();
      });
    });
  }

  function openRename(g) {
    dialog('グループ名を変更', (form, msg) => {
      const name = field('グループ名', g.name, 40);
      form.append(name.wrap);
      submitRow('変更する', form, msg, async () => { await rpc('rename_group', { gid: g.id, new_name: name.input.value.trim() }); await load(); });
    });
  }

  function openPermissions(g, m) {
    dialog(`${m.display_name} さんの権限`, (form, msg) => {
      form.append(el('p', 'group-note', '作成者のあなたが、このメンバーにできることを追加できます。グループの削除と権限の変更は作成者だけです。'));
      const boxes = PERMS.map(([key, label]) => {
        const wrap = el('label', 'group-check');
        const box = el('input'); box.type = 'checkbox'; box.value = key; box.checked = (m.permissions || []).includes(key);
        wrap.append(box, el('span', '', label));
        form.append(wrap);
        return box;
      });
      submitRow('保存', form, msg, async () => {
        await rpc('set_member_permissions', { gid: g.id, member: m.user_id, perms: boxes.filter(b => b.checked).map(b => b.value) });
        await load();
      });
    });
  }

  // typeToConfirm: the group name must be typed (used for deleting a group).
  function confirmAction(title, text, label, action, typeToConfirm) {
    dialog(title, (form, msg) => {
      form.append(el('p', 'group-note', text));
      let typed = null;
      if (typeToConfirm) { typed = field(`確認のため、グループ名「${typeToConfirm}」を入力`, '', 60); form.append(typed.wrap); }
      const ok = submitRow(label, form, msg, async () => {
        if (typed && typed.input.value.trim() !== typeToConfirm) throw new Error('グループ名が一致しません。');
        await action();
      });
      ok.classList.add('group-danger');
    });
  }

  // ---------- invite links (?join=CODE) ----------
  function pendingCode() { try { return localStorage.getItem(PENDING_KEY) || ''; } catch (e) { return ''; } }
  function clearPending() { try { localStorage.removeItem(PENDING_KEY); } catch (e) { /* ignore */ } }
  function captureInviteLink() {
    const params = new URLSearchParams(location.search);
    const code = cleanCode(params.get('join'));
    if (!code) return;
    // Kept until used or dismissed, so it survives the Google login round trip.
    try { localStorage.setItem(PENDING_KEY, code); } catch (e) { /* ignore */ }
    params.delete('join');
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
  }
  function resumeInvite() {
    const code = pendingCode();
    if (!code) return;
    if (typeof switchView === 'function') switchView('group');
    if (user) openJoin(code);
  }

  window.TCGChat?.onUnread(() => { if (!currentId && document.body.contains($('group-root'))) render(); });
  document.addEventListener('tcg:auth', e => {
    const next = e.detail && e.detail.user;
    const changed = (next && next.id) !== (user && user.id) || !authKnown;
    user = next || null; authKnown = true;
    if (!changed) return;
    currentId = null;
    load();
    resumeInvite();
  });
  // Coming back to the group screen refreshes the list (members may have joined meanwhile).
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && user && document.body.classList.contains('group-mode')) load(); });

  // A new message moves its chat to the top of the list.
  document.addEventListener('tcg:unread', () => { if (user && !currentId && document.body.classList.contains('group-mode')) render(); });

  // The トーク icon always goes to the list, also from inside a chat.
  document.querySelectorAll('[data-tab="group"]').forEach(b => b.addEventListener('click', () => {
    if (!currentId) return;
    currentId = null; menuOpen = false; render(); window.scrollTo(0, 0);
  }));

  captureInviteLink();
  if (pendingCode() && document.readyState !== 'loading') resumeInvite();
  else if (pendingCode()) document.addEventListener('DOMContentLoaded', resumeInvite, { once: true });
  function setMenu(open) {
    menuOpen = open;
    const page = document.querySelector('#group-root .group-page-chat');
    if (page) page.classList.toggle('is-menu-open', open);
    document.body.classList.toggle('group-menu-open', open);
    const b = document.querySelector('#group-root .group-menu-btn');
    if (b) b.setAttribute('aria-expanded', String(open));
    if (open) document.querySelector('#group-drawer .group-drawer-close')?.focus();
    else b?.focus();
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && menuOpen && !document.querySelector('dialog[open]')) setMenu(false); });
  // Used by the home screen.
  function openGroup(id) {
    if (typeof switchView === 'function') switchView('group');
    const found = groups.find(g => g.id === id);
    if (found) { currentId = id; menuOpen = false; render(); window.scrollTo(0, 0); }
  }
  window.TCGGroups = { icon: groupIcon, avatar, dialog, field, submitRow, confirmAction, copy,
    showFriends: () => { if (typeof switchView === 'function') switchView('group'); currentId = null; friendsOpen = true; render(); },
    reload: load, render, open: openGroup, state: () => ({ user, authKnown, loading, loadError, groups, currentId }), create: () => { if (typeof switchView === 'function') switchView('group'); if (user) openCreate(); } };
})();
