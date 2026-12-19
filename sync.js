/* Cloud save: keeps decks / collection / wanted list in step with the logged-in account.
   - Runs only while logged in; this device's copy (localStorage) stays the working copy.
   - Before the first merge for an account on this device, the local data is backed up.
   - Changes are saved automatically a moment after each edit, and the cloud is read
     again when the page is opened or brought back to the front. */
(function () {
  'use strict';
  const STATE_KEY = 'tcg_sync_v1';
  const BACKUP_KEY = 'tcg_backup_v1';
  // When another account logs in on this device, the previous account's local copy is kept here
  // (with its sync state, so changes not yet uploaded are not lost) and restored when it logs in again.
  const ACCOUNT_COPY_PREFIX = 'tcg_account_copy_v1:';
  const KEYS = { decks: 'tcg_decks_v1', collection: 'tcg_collection', favorite: 'tcg_favorite' };
  const S = window.TCGSyncCore, D = window.TCGDeckCore;
  let user = null, running = null, again = false, timer = null;
  let status = { phase: 'off', message: '', at: null, verified: false };
  const listeners = new Set();

  function setStatus(next) {
    status = Object.assign({}, status, next);
    listeners.forEach(fn => { try { fn(status); } catch (e) { /* ignore */ } });
  }
  function readJson(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw == null ? fallback : JSON.parse(raw); } catch (e) { return fallback; }
  }
  function loadState(userId) {
    const s = readJson(STATE_KEY, null);
    return s && s.version === 1 && s.userId === userId ? s : S.emptyState(userId);
  }
  function saveState(s) { localStorage.setItem(STATE_KEY, JSON.stringify(s)); }
  // Unreadable decks (decks === null) are never touched; deck.js shows its own warning for that.
  function readLocal() {
    let decks = null;
    try { decks = D.read(localStorage); } catch (e) { decks = null; }
    return { decks, collection: readJson(KEYS.collection, {}) || {}, favorite: readJson(KEYS.favorite, {}) || {} };
  }
  function rawLocal() {
    const out = {};
    for (const [name, key] of Object.entries(KEYS)) { try { out[name] = localStorage.getItem(key); } catch (e) { out[name] = null; } }
    return out;
  }

  function emit(changed) { document.dispatchEvent(new CustomEvent('tcg:data-synced', { detail: changed })); }
  function writeRaw(data) {
    for (const [name, key] of Object.entries(KEYS)) {
      if (data && data[name] != null) localStorage.setItem(key, data[name]); else localStorage.removeItem(key);
    }
  }
  // The data on this device belongs to the account it was last synced with (state.userId).
  // Data made before any login (no state) is merged into the first account that logs in.
  // Logging in with a different account swaps the device copy instead of merging it.
  function switchAccount(uid) {
    const prev = readJson(STATE_KEY, null);
    const owner = prev && prev.version === 1 ? prev.userId : null;
    if (!owner || owner === uid) return;
    const keep = JSON.stringify({ savedAt: new Date().toISOString(), state: prev, data: rawLocal() });
    try { localStorage.setItem(ACCOUNT_COPY_PREFIX + owner, keep); }
    catch (e) { throw new Error('端末の保存容量が足りないため、アカウントを切り替えられません。前のアカウントでログインし直すと元に戻ります。'); }
    const mine = readJson(ACCOUNT_COPY_PREFIX + uid, null);
    if (mine && mine.state && mine.state.userId === uid) {
      writeRaw(mine.data);
      saveState(mine.state);
    } else {
      writeRaw({ decks: JSON.stringify({ schemaVersion: 1, decks: [] }), collection: '{}', favorite: '{}' });
      const fresh = S.emptyState(uid);
      fresh.merged = false;
      fresh.fromSwitch = true;   // nothing local to merge or back up: just load this account's cloud data
      saveState(fresh);
    }
    localStorage.removeItem(ACCOUNT_COPY_PREFIX + uid);
    emit({ decks: true, collection: true, favorite: true });
  }

  function backup() {
    const data = { createdAt: new Date().toISOString(), note: 'クラウド保存を始める前の、この端末のデータ', data: rawLocal() };
    localStorage.setItem(BACKUP_KEY, JSON.stringify(data));
  }
  // A file the user can keep: the current data on this device, plus the pre-cloud backup if any.
  function downloadBackup() {
    const file = { app: 'TCG Manager', exportedAt: new Date().toISOString(), current: rawLocal(), beforeCloud: readJson(BACKUP_KEY, null) };
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `tcg-manager-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function friendly(error) {
    const code = error && (error.code || ''), text = String((error && error.message) || error || '');
    if (code === '42P01' || code === 'PGRST205' || /does not exist|schema cache/i.test(text)) return 'クラウド側の保存場所がまだ用意されていません（初期設定待ち）。';
    if (/fetch|network|Failed to load/i.test(text)) return '通信できませんでした。電波のよい所で、もう一度お試しください。';
    return 'クラウドに保存できませんでした。' + text;
  }

  async function fetchCloud(sb) {
    const [decks, lists] = await Promise.all([
      sb.from('user_decks').select('deck_id,data,updated_at,deleted'),
      sb.from('user_lists').select('kind,data,times,updated_at')
    ]);
    if (decks.error) throw decks.error;
    if (lists.error) throw lists.error;
    return { decks: decks.data || [], lists: lists.data || [] };
  }

  async function runOnce() {
    const sb = await window.TCGCloud.client();
    const uid = user.id;
    switchAccount(uid);
    let state = loadState(uid);
    const firstTime = !state.merged;
    if (firstTime && !state.fromSwitch && !readJson(BACKUP_KEY, null)) backup();
    const before = rawLocal(), local = readLocal();
    state = S.scan(state, local, Date.now());
    saveState(state);
    setStatus({ phase: 'syncing', message: firstTime ? 'この端末のデータとクラウドを合わせています…' : '保存しています…' });

    const cloud = await fetchCloud(sb);
    if (!user || user.id !== uid) return;
    const result = S.merge(state, local, cloud, Date.now(), D.validate);

    // If the user edited something while we were reading the cloud, do not overwrite it: start over.
    // (No await between this check and writing the local copy.)
    const now = rawLocal(), changed = {};
    for (const name of Object.keys(KEYS)) if (now[name] !== before[name]) { again = true; return; }
    if (result.decks) { D.write(localStorage, result.decks); changed.decks = true; }
    for (const kind of S.LISTS) if (result[kind]) { localStorage.setItem(KEYS[kind], JSON.stringify(result[kind])); changed[kind] = true; }
    // Until the upload succeeds, remember those rows as still unsent so nothing is lost if it fails.
    saveState(S.markUnsent(result.state, result));
    if (Object.keys(changed).length) emit(changed);

    if (result.deckRows.length) {
      const { error } = await sb.from('user_decks').upsert(result.deckRows.map(r => Object.assign({ user_id: uid }, r)), { onConflict: 'user_id,deck_id' });
      if (error) throw error;
    }
    if (result.listRows.length) {
      const { error } = await sb.from('user_lists').upsert(result.listRows.map(r => Object.assign({ user_id: uid }, r)), { onConflict: 'user_id,kind' });
      if (error) throw error;
    }
    // Edits made during the upload are still picked up: the next round's scan sees them as new changes.
    saveState(result.state);

    let verified = status.verified;
    if (firstTime) verified = await verify(sb, result.state);
    const notes = [];
    if (result.removedDuplicates.length) notes.push(`重複していたデッキ ${result.removedDuplicates.length} 個をまとめました`);
    if (result.skipped.length) notes.push(`読み込めないデッキ ${result.skipped.length} 個はそのままにしました`);
    setStatus({ phase: verified === false ? 'error' : 'ok', at: result.state.lastSync, verified,
      message: verified === false ? 'クラウドの内容を確認できませんでした。データは端末に残っています。' : notes.join('。') });
  }

  // After the first merge: read the cloud back and confirm it matches this device.
  async function verify(sb, state) {
    const cloud = await fetchCloud(sb), local = readLocal();
    const rows = new Map(cloud.decks.filter(r => !r.deleted).map(r => [r.deck_id, r]));
    if (local.decks) for (const deck of local.decks) {
      const row = rows.get(deck.id);
      if (!row || S.hash(row.data) !== S.hash(deck)) return false;
    }
    for (const kind of S.LISTS) {
      const row = cloud.lists.find(r => r.kind === kind);
      if (S.hash(S.cleanList(local[kind])) !== S.hash(S.cleanList(row ? row.data : {}))) return false;
    }
    return true;
  }

  function sync() {
    if (!user || !window.TCGCloud) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await runOnce(); } while (again && user);
      } catch (e) {
        setStatus({ phase: 'error', message: friendly(e) });
      } finally { running = null; }
    })();
    return running;
  }
  function schedule() {
    if (!user) return;
    clearTimeout(timer);
    setStatus({ phase: 'pending', message: '' });
    timer = setTimeout(sync, 1500);
  }

  function setUser(next) {
    const changed = (next && next.id) !== (user && user.id);
    user = next || null;
    if (!user) { clearTimeout(timer); setStatus({ phase: 'off', message: '', at: null, verified: false }); return; }
    if (changed) { setStatus({ verified: false }); sync(); }
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
  window.addEventListener('online', () => sync());
  // Another tab of this site saved something: let that tab do the upload; just refresh the view.
  window.addEventListener('storage', e => {
    if (Object.values(KEYS).includes(e.key)) document.dispatchEvent(new CustomEvent('tcg:data-synced', { detail: { [Object.keys(KEYS).find(k => KEYS[k] === e.key)]: true } }));
  });

  window.TCGSync = {
    setUser, sync, schedule, downloadBackup,
    status: () => status,
    hasBackup: () => Boolean(readJson(BACKUP_KEY, null)),
    onStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };
})();
