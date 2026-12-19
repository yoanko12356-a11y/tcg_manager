/* Supabase connection settings (public values only).
   The publishable key is meant to be in the browser; data is protected by Row Level Security
   in the database. Never put the secret / service_role key or the database password here. */
window.TCG_SUPABASE = {
  url: 'https://tkiyguvgrintoszlocvt.supabase.co',
  publishableKey: 'sb_publishable_uFGAonOfnK_34DPpXPuppA_dq8FvE0s',
  // supabase-js is loaded only when a cloud feature is used, so the site works without it.
  libraryUrl: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js'
};
