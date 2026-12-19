/* Cloud access (Stage 2). Loads supabase-js on first use and returns one shared client.
   Nothing here runs at page load, so the local-only features are unaffected. */
(function () {
  'use strict';
  let clientPromise = null;

  function loadLibrary(src) {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('クラウド機能の読み込みに失敗しました。通信環境を確認してください。'));
      document.head.appendChild(script);
    });
  }

  function client() {
    const config = window.TCG_SUPABASE;
    if (!config || !config.url || !config.publishableKey) return Promise.reject(new Error('クラウドの接続設定がありません。'));
    if (!clientPromise) {
      clientPromise = loadLibrary(config.libraryUrl).then(() => window.supabase.createClient(config.url, config.publishableKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'tcg_auth_v1' }
      }));
      clientPromise.catch(() => { clientPromise = null; });
    }
    return clientPromise;
  }

  // Reachability check used during setup (does not need supabase-js); returns { ok, message }.
  async function ping() {
    const config = window.TCG_SUPABASE;
    try {
      const res = await fetch(`${config.url}/auth/v1/health`, { headers: { apikey: config.publishableKey } });
      return res.ok ? { ok: true, message: '接続できました。' } : { ok: false, message: `接続できません（${res.status}）` };
    } catch (e) {
      return { ok: false, message: '接続できません。通信環境を確認してください。' };
    }
  }

  // ---- Login ----
  // The page URL without query/hash, so Google sends the user back to the same page.
  function returnUrl() { return location.origin + location.pathname; }

  async function signInWithGoogle() {
    const sb = await client();
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: returnUrl() } });
    if (error) throw error;
  }
  async function signOut() {
    const sb = await client();
    const { error } = await sb.auth.signOut();
    if (error) throw error;
  }
  async function currentUser() {
    const sb = await client();
    const { data } = await sb.auth.getSession();
    return data.session ? data.session.user : null;
  }
  async function onAuthChange(callback) {
    const sb = await client();
    sb.auth.onAuthStateChange((_event, session) => callback(session ? session.user : null));
  }
  // True when this browser has a saved login or is coming back from Google.
  // Used to avoid loading supabase-js for people who never log in.
  function hasAuthHint() {
    try { if (localStorage.getItem('tcg_auth_v1')) return true; } catch (e) { /* storage blocked */ }
    const q = new URLSearchParams(location.search), h = location.hash;
    return q.has('code') || q.has('error_description') || /access_token|error_description/.test(h);
  }

  window.TCGCloud = { client, ping, signInWithGoogle, signOut, currentUser, onAuthChange, hasAuthHint };
})();
