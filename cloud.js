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
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'tcg_auth_v1' }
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

  window.TCGCloud = { client, ping };
})();
