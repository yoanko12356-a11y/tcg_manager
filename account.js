/* Account dialog behind the header user icon: Google login / logout.
   Logging in is optional; decks and collection stay on this device as before. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let user = null, busy = false, stopPaint = null;

  function displayName(u) {
    const m = (u && u.user_metadata) || {};
    return m.full_name || m.name || (u && u.email) || 'ログイン中';
  }
  function avatarUrl(u) {
    const m = (u && u.user_metadata) || {};
    return m.custom_avatar_url || m.avatar_url || m.picture || '';
  }

  function renderHeader() {
    const btn = document.querySelector('.user-btn'); if (!btn) return;
    const icon = btn.querySelector('.user-icon');
    btn.classList.toggle('is-signed-in', Boolean(user));
    btn.setAttribute('aria-label', user ? `アカウント（${displayName(user)}）` : 'アカウント・ログイン');
    const pic = avatarUrl(user);
    if (icon) {
      icon.src = user && pic ? pic : 'images/icon-user.svg';
      icon.referrerPolicy = 'no-referrer';
      icon.onerror = () => { icon.onerror = null; icon.src = 'images/icon-user.svg'; };
    }
  }

  function renderDialog(message = '', isError = false) {
    const body = $('account-body'); if (!body) return;
    if (stopPaint) { stopPaint(); stopPaint = null; }
    body.replaceChildren();
    const msg = document.createElement('p');
    msg.className = 'account-message' + (isError ? ' is-error' : '');
    msg.setAttribute('role', 'status');
    msg.textContent = message;
    if (user) {
      const who = document.createElement('div'); who.className = 'account-user';
      const pic = avatarUrl(user);
      if (pic) { const img = document.createElement('img'); img.src = pic; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.className = 'account-avatar'; who.append(img); }
      const text = document.createElement('div');
      const name = document.createElement('strong'); name.textContent = displayName(user);
      const mail = document.createElement('span'); mail.textContent = user.email || '';
      text.append(name, mail); who.append(text);
      const iconRow = document.createElement('div'); iconRow.className = 'account-icon-actions';
      const change = document.createElement('button'); change.type = 'button'; change.className = 'account-secondary'; change.textContent = 'アイコンを変更';
      change.addEventListener('click', () => changeIcon());
      iconRow.append(change);
      if ((user.user_metadata || {}).custom_avatar_url) {
        const back = document.createElement('button'); back.type = 'button'; back.className = 'account-link'; back.textContent = 'Googleの画像に戻す';
        back.addEventListener('click', () => changeIcon(true));
        iconRow.append(back);
      }
      const iconNote = document.createElement('p'); iconNote.className = 'account-note';
      iconNote.textContent = 'アイコンは参加している全部のグループで使われます。';
      text.append(iconRow, iconNote);
      const sync = document.createElement('div'); sync.className = 'account-sync';
      const syncTitle = document.createElement('strong'); syncTitle.textContent = 'クラウド保存';
      const syncState = document.createElement('p'); syncState.className = 'account-sync-state'; syncState.setAttribute('role', 'status');
      const syncNote = document.createElement('p'); syncNote.className = 'account-note';
      syncNote.textContent = 'デッキ・所持カード・ほしいものは自動でクラウドに保存され、同じアカウントでログインしたPCやスマホで同じ内容が見られます。ログアウトしても、この端末のデータは残ります。';
      const row = document.createElement('div'); row.className = 'account-sync-actions';
      const now = document.createElement('button'); now.type = 'button'; now.className = 'account-secondary'; now.textContent = '今すぐ同期';
      now.addEventListener('click', () => window.TCGSync?.sync());
      const save = document.createElement('button'); save.type = 'button'; save.className = 'account-secondary'; save.textContent = 'バックアップ';
      save.title = 'この端末のデータをファイルとしてダウンロードします';
      save.addEventListener('click', () => window.TCGSync?.downloadBackup());
      row.append(now, save);
      sync.append(syncTitle, syncState, syncNote, row);
      const paint = st => {
        const at = st.at ? new Date(st.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '';
        const text = { syncing: st.message || '保存しています…', pending: '保存待ち…', ok: `保存済み${at ? '（' + at + '）' : ''}${st.message ? '。' + st.message : ''}`, error: st.message || '保存できませんでした。', off: '準備中…' }[st.phase] || '';
        syncState.textContent = text;
        syncState.classList.toggle('is-error', st.phase === 'error');
        now.disabled = st.phase === 'syncing';
      };
      if (window.TCGSync) { paint(window.TCGSync.status()); stopPaint?.(); stopPaint = window.TCGSync.onStatus(paint); }
      const note = document.createElement('p'); note.className = 'account-note';
      note.textContent = 'グループの作成・参加とチャットは、このアカウントで使えます。';
      const out = document.createElement('button'); out.type = 'button'; out.className = 'account-secondary'; out.textContent = 'ログアウト';
      out.addEventListener('click', logout);
      const push = document.createElement('div');
      if (window.TCGPush) window.TCGPush.render(push);
      body.append(who, sync, push, note, out, msg);
    } else {
      const lead = document.createElement('p'); lead.className = 'account-note';
      lead.textContent = 'ログインすると、友達とグループを作ってチャットしたり、デッキを別の端末に引き継いだりできます。ログインしなくても、これまでどおり使えます。';
      const google = document.createElement('button'); google.type = 'button'; google.className = 'account-google';
      google.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true" width="20" height="20"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-2.9-.8-4.7s.3-3.3.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s1 7.4 2.6 10.7l7.8-6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.7-4.1-13.6-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z"/></svg><span>Googleでログイン</span>';
      google.addEventListener('click', loginGoogle);
      google.disabled = busy;
      body.append(lead, google, msg);
    }
    const links = document.createElement('p'); links.className = 'account-links';
    links.innerHTML = '<a href="privacy.html">プライバシーポリシー</a><a href="terms.html">利用規約</a>';
    body.append(links);
  }

  async function loginGoogle() {
    if (busy) return;
    busy = true; renderDialog('Googleのログイン画面へ移動しています…');
    try { await window.TCGCloud.signInWithGoogle(); }
    catch (e) { busy = false; renderDialog('ログインを始められませんでした。' + (e.message || ''), true); }
  }
  async function logout() {
    try { await window.TCGPush?.beforeSignOut(); await window.TCGCloud.signOut(); user = null; window.TCGSync?.setUser(null); announce(); renderHeader(); renderDialog('ログアウトしました。'); }
    catch (e) { renderDialog('ログアウトできませんでした。' + (e.message || ''), true); }
  }

  // Lets other parts (groups) know who is logged in; `ready` is true once the check is done.
  let announced;
  function announce() {
    const id = user ? user.id : null;
    if (announced === id) return;
    announced = id;
    document.dispatchEvent(new CustomEvent('tcg:auth', { detail: { user } }));
  }

  function open() {
    const dialog = $('account-dialog'); if (!dialog) return;
    renderDialog();
    if (!dialog.open) dialog.showModal();
  }

  async function init() {
    const btn = document.querySelector('.user-btn');
    if (btn) btn.addEventListener('click', open);
    $('account-close')?.addEventListener('click', () => $('account-dialog').close());
    $('account-dialog')?.addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    renderHeader();
    if (!window.TCGCloud || !window.TCGCloud.hasAuthHint()) { announce(); return; }
    // Returning from Google (or a saved login): restore the session.
    const params = new URLSearchParams(location.search);
    const authError = params.get('error_description');
    try {
      await window.TCGCloud.onAuthChange(u => { user = u; window.TCGSync?.setUser(u); announce(); renderHeader(); if ($('account-dialog')?.open) renderDialog(); });
      user = await window.TCGCloud.currentUser();
      window.TCGSync?.setUser(user);
      announce();
      renderHeader();
      if (params.has('code') || authError) {
        history.replaceState(null, '', location.pathname);
        if (authError) { open(); renderDialog('ログインできませんでした：' + authError, true); }
        else if (user) { open(); renderDialog('ログインしました。'); }
      }
    } catch (e) {
      announce();
      if (authError || params.has('code')) { open(); renderDialog('ログインできませんでした。' + (e.message || ''), true); }
    }
  }

  // Personal icon: one per account, used in every group. Stored as custom_avatar_url in the
  // account's metadata (Google login does not overwrite that key) and copied to each group.
  async function changeIcon(useGoogle) {
    if (!user || busy) return;
    const old = (user.user_metadata || {}).custom_avatar_url || '';
    try {
      let url = null;
      if (!useGoogle) {
        const blob = await window.TCGIcons.pick(); if (!blob) return;
        busy = true; renderDialog('アイコンをアップロードしています…');
        url = await window.TCGIcons.upload('users/' + user.id, blob);
      } else { busy = true; renderDialog('Googleの画像に戻しています…'); }
      const c = await window.TCGCloud.client();
      const { data, error } = await c.auth.updateUser({ data: { custom_avatar_url: url } });
      if (error) throw error;
      if (data && data.user) user = data.user;
      const m = user.user_metadata || {};
      const { error: e2 } = await c.rpc('set_my_avatar', { url: url || m.avatar_url || m.picture || null });
      if (e2) throw new Error(/does not exist|schema cache|PGRST202/i.test(e2.message + e2.code) ? 'グループへの反映は、データベースの初期設定のあとに行われます。' : e2.message);
      if (old && old !== url) window.TCGIcons.remove(old);
      busy = false; renderHeader(); renderDialog(useGoogle ? 'Googleの画像に戻しました。' : 'アイコンを変更しました。');
      window.TCGGroups?.reload?.();
    } catch (e) { busy = false; renderHeader(); renderDialog((e && e.message) || 'アイコンを変更できませんでした。', true); }
  }

  window.TCGAccount = { open, user: () => user, displayName, avatarUrl, ready: () => announced !== undefined };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
